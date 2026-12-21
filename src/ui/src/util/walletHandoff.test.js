/* eslint-env jest */
import { EventEmitter } from 'events';
import createWalletHandoff from './walletHandoff';

const dispatch = {
    transport: 'walletconnect',
    walletInfo: { type: 'mobile', name: 'Kukai Wallet', deeplink: 'kukai://' }
};
const sent = {
    topic: 'paired',
    request: { method: 'tezos_send', params: { account: 'account-a' } }
};

function setup(userAgent = 'iPhone') {
    const fallback = jest.fn();
    const handoff = createWalletHandoff(userAgent, fallback);
    const change = jest.fn();
    const unsubscribe = handoff.subscribe(change);
    const signer = new EventEmitter();
    const client = { session: { topic: 'paired' }, signClient: signer };
    let finish;
    const wallet = {
        client: { walletConnectTransport: { client } },
        sendOperations: jest.fn(() => new Promise((resolve) => { finish = resolve; }))
    };
    const send = () => handoff.send(wallet, 'account-a', [{ amount: '0' }]);
    const emit = (event = sent) => signer.emit('session_request_sent', event);
    const notify = handoff.options.eventHandlers?.OPERATION_REQUEST_SENT.handler;
    return {
        handoff, send, emit, notify, change, signer, unsubscribe, fallback, wallet, finish: () => finish('opHash')
    };
}

afterEach(() => jest.useRealTimers());

test('iPhone waits past transport dispatch for a matching WalletConnect request and sends once', async () => {
    const t = setup();
    expect(t.handoff.options.enableAppSwitching).toBe(false);
    const pending = t.send();
    t.notify(dispatch);
    t.emit({ ...sent, topic: 'unrelated' });
    t.emit({ ...sent, request: { method: 'tezos_sign' } });
    t.emit({ ...sent, request: { ...sent.request, params: { account: 'b' } } });
    expect(t.change).toHaveBeenLastCalledWith('preparing');
    t.emit();
    expect(t.change).toHaveBeenLastCalledWith('ready');
    expect(t.fallback).not.toHaveBeenCalled();
    await expect(t.send()).rejects.toThrow(/already/);
    expect(t.wallet.sendOperations).toHaveBeenCalledTimes(1);
    t.finish();
    await expect(pending).resolves.toBe('opHash');
    expect(t.change).toHaveBeenLastCalledWith(null);
    expect(t.signer.listenerCount('session_request_sent')).toBe(0);
});

test('accepts either order of the two events but never opens an arbitrary wallet link', async () => {
    const t = setup();
    const pending = t.send();
    t.emit();
    t.notify({ ...dispatch, walletInfo: { type: 'mobile', deeplink: 'other://' } });
    expect(t.fallback).toHaveBeenCalledTimes(1);
    expect(t.change).toHaveBeenLastCalledWith(null);
    t.notify(dispatch);
    expect(t.change).toHaveBeenLastCalledWith('ready');
    t.handoff.invalidate();
    t.emit();
    expect(t.change).toHaveBeenLastCalledWith('changed');
    t.finish();
    await pending;
});

test('missing approval offers recovery and a late event cannot reset or duplicate the request', async () => {
    jest.useFakeTimers();
    const t = setup();
    const pending = t.send();
    t.notify(dispatch);
    t.emit();
    jest.advanceTimersByTime(30000);
    t.notify(dispatch);
    t.emit();
    expect(t.change).toHaveBeenLastCalledWith('check');
    expect(t.wallet.sendOperations).toHaveBeenCalledTimes(1);
    t.finish();
    await pending;
    expect(t.change).toHaveBeenLastCalledWith(null);
});

test('restored session without a signer offers a manual check without sending again', async () => {
    jest.useFakeTimers();
    const t = setup();
    delete t.wallet.client.walletConnectTransport;
    const pending = t.send();
    t.notify(dispatch);
    jest.advanceTimersByTime(8000);
    expect(t.change).toHaveBeenLastCalledWith('check');
    expect(t.wallet.sendOperations).toHaveBeenCalledTimes(1);
    t.finish();
    await pending;
    jest.runOnlyPendingTimers();
    expect(t.change).toHaveBeenLastCalledWith(null);
});

test('rejection removes the previous listener and permits a new request', async () => {
    const t = setup();
    t.wallet.sendOperations.mockRejectedValueOnce(new Error('Declined'));
    await expect(t.send()).rejects.toThrow('Declined');
    expect(t.signer.listenerCount('session_request_sent')).toBe(0);
    const pending = t.send();
    t.notify(dispatch);
    t.unsubscribe();
    t.finish();
    await pending;
    expect(t.change).toHaveBeenLastCalledWith('preparing');
});

test.each(['Android', 'Macintosh'])('preserves the default %s flow', async (agent) => {
    const t = setup(agent);
    expect(t.handoff.options).toEqual({});
    const pending = t.send();
    t.finish();
    await expect(pending).resolves.toBe('opHash');
    expect(t.wallet.sendOperations).toHaveBeenCalledTimes(1);
});
