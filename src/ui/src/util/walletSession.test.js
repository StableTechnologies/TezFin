import createWalletSession from './walletSession';

const ADDRESS_A = 'tz1XTWbfhyWK9xmPAa6TyQUSv437JFgZDzgA';
const ADDRESS_B = 'tz1MCGdC9qYbSjtWEbup9i17WkohvzwCm2HV';
const account = (address = ADDRESS_A, type = 'mainnet') => ({
    address, accountIdentifier: `${address}-${type}`, senderId: 'wallet-a',
    origin: { type: 'p2p', id: 'peer-a' }, network: { type }
});
let active;
let emit;
let session;
let client;
beforeEach(() => {
    active = account();
    client = {
        getActiveAccount: jest.fn(async () => active),
        subscribeToEvent: jest.fn(async (event, callback) => { emit = callback; })
    };
    session = createWalletSession(client, { type: 'mainnet' });
});

test('restores a matching saved account and accepts its unchanged session', async () => {
    expect(await session.getAddress()).toBe(ADDRESS_A);
    await expect(session.assertCurrent(await session.capture(ADDRESS_A))).resolves.toBeUndefined();
});

test.each(['shadownet', 'custom'])('rejects a saved %s account in the mainnet app', async (type) => {
    active = account(ADDRESS_A, type);
    expect(await session.getAddress()).toBeUndefined();
    await expect(session.capture()).rejects.toThrow('network changed');
});

test('rejects a transaction composed for another displayed address', async () => {
    await expect(session.capture(ADDRESS_B)).rejects.toThrow('account or network changed');
});

test('invalidates preparation after switching away and back to the same account', async () => {
    const prepared = await session.capture();
    active = account(ADDRESS_B); emit();
    active = account(); emit();
    await expect(session.assertCurrent(prepared)).rejects.toThrow('account or network changed');
});

test('rejects a replaced peer even if the address stays the same', async () => {
    const prepared = await session.capture();
    active = { ...active, senderId: 'wallet-b' };
    await expect(session.assertCurrent(prepared)).rejects.toThrow('account or network changed');
});

test('invalidates disconnected and explicitly cleared sessions', async () => {
    const prepared = await session.capture();
    active = undefined; emit();
    expect(await session.getAddress()).toBeUndefined();
    await expect(session.assertCurrent(prepared)).rejects.toThrow();
    active = account();
    session.invalidate();
    await expect(session.assertCurrent(prepared)).rejects.toThrow();
});

test('requires the configured RPC for a custom network', async () => {
    session = createWalletSession(client, { type: 'custom', rpcUrl: 'https://preview.example/' });
    active = { ...account(), network: { type: 'custom', rpcUrl: 'https://other.example' } };
    await expect(session.capture()).rejects.toThrow();
    active.network.rpcUrl = 'https://preview.example';
    await expect(session.capture()).resolves.toHaveProperty('address', ADDRESS_A);
});

test.each([
    '0x3766C7B66689b33395264DcAbfe4436E690D5A41',
    'KT1QScMEtDpXSuj7z2if1EMSqaXaXPnWCxqv',
    'tz1XTWbfhyWK9xmPAa6TyQUSv437JFgZDzgB',
    ''
])('does not restore or capture %s as the connected Tezos user', async (address) => {
    active = account(address);
    await expect(session.getAddress()).rejects.toThrow('valid implicit tz address');
    await expect(session.capture()).rejects.toThrow('valid implicit tz address');
});

test('a custom network without its RPC cannot establish an identity', async () => {
    session = createWalletSession(client, { type: 'custom' });
    active.network = { type: 'custom' };
    await expect(session.capture()).rejects.toThrow('account or network changed');
});

test('notifies mounted subscribers and removes them on cleanup', () => {
    const notify = jest.fn(); const stop = session.subscribe(notify);
    emit(); expect(notify).toHaveBeenCalledTimes(1);
    stop(); emit(); expect(notify).toHaveBeenCalledTimes(1);
});

test('rejects a session that changes while reading storage', async () => {
    client.getActiveAccount.mockImplementation(async () => { emit(); return active; });
    await expect(session.capture()).rejects.toThrow();
});

test('closing a session discards a slow account read and ignores late wallet events', async () => {
    let finish;
    const started = new Promise((resolve) => {
        client.getActiveAccount.mockImplementationOnce(() => new Promise((done) => {
            finish = done;
            resolve();
        }));
    });
    const reading = session.getAddress();
    await started;
    session.close();
    finish(active);
    emit();
    await expect(reading).resolves.toBeUndefined();
    await expect(session.getAddress()).resolves.toBeUndefined();
    await expect(session.capture()).rejects.toThrow();
    expect(client.getActiveAccount).toHaveBeenCalledTimes(1);
});
