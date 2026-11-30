import { getNetworkConfig, getBeaconNetwork, assertConfiguredNetwork } from './networkConfig';

const registry = require('../../../deploy/network_profiles.json');
const originalFetch = global.fetch;
const originalEnvironment = process.env.REACT_APP_ENV;

jest.mock('tezoslendingplatformjs', () => ({
    AssetType: {}, mainnetAddresses: { underlying: {} }, testnetAddresses: { underlying: {} },
    previewnetAddresses: { underlying: {} }
}));

afterEach(() => {
    global.fetch = originalFetch;
    if (originalEnvironment === undefined) delete process.env.REACT_APP_ENV;
    else process.env.REACT_APP_ENV = originalEnvironment;
});

test.each(['etherlink-mainnet', 'etherlink-shadownet'])('%s uses the public deployment network and a custom Michelson wallet, not L1 settings', (profile) => {
    const config = getNetworkConfig(profile);
    const expected = registry[profile];
    expect(config.infra).toMatchObject({
        chainId: expected.chainId, evmChainId: expected.evmChainId,
        tezosNode: expected.tezosNode, evmNode: expected.evmNode
    });
    expect(getBeaconNetwork(config)).toEqual({ type: 'custom', name: config.label, rpcUrl: expected.tezosNode });
    expect(config.explorer).toBe(expected.michelsonExplorer);
    expect(config.evmExplorer).toBe(expected.evmExplorer);
});

test.each(['etherlink-mainnet', 'etherlink-shadownet'])('%s keeps deployment explicitly unconfigured without loading L1 market addresses', (profile) => {
    process.env.REACT_APP_ENV = profile;
    jest.isolateModules(() => {
        const { getAddresses, tokens, isDeploymentConfigured } = require('./components/Constants');
        expect(getAddresses()).toBeNull();
        expect(tokens).toEqual([]);
        expect(isDeploymentConfigured()).toBe(false);
    });
});

test('unknown profile names fail explicitly rather than selecting Tezos mainnet', () => {
    expect(() => getNetworkConfig('etherlink-typo')).toThrow('Unknown frontend network profile');
});

test('network preflight rejects the wrong chain and HTTP failure, then accepts the configured chain', async () => {
    const config = getNetworkConfig('etherlink-shadownet');
    global.fetch = jest.fn()
        .mockResolvedValueOnce({ ok: true, json: async () => 'NetXdQprcVkpaWU' })
        .mockResolvedValueOnce({ ok: false, status: 503 })
        .mockResolvedValueOnce({ ok: true, json: async () => config.infra.chainId });
    await expect(assertConfiguredNetwork(config)).rejects.toThrow('Wrong Michelson network');
    await expect(assertConfiguredNetwork(config)).rejects.toThrow('HTTP 503');
    await expect(assertConfiguredNetwork(config)).resolves.toBeUndefined();
    expect(global.fetch).toHaveBeenLastCalledWith(`${config.infra.tezosNode}/chains/main/chain_id`, expect.objectContaining({ signal: expect.anything() }));
});

test('legacy network permissions and preflight behavior remain unchanged', async () => {
    global.fetch = jest.fn();
    for (const profile of ['mainnet', 'shadownet']) {
        const config = getNetworkConfig(profile);
        expect(getBeaconNetwork(config)).toEqual({ type: profile });
        await assertConfiguredNetwork(config);
    }
    expect(global.fetch).not.toHaveBeenCalled();
});

test('a network request that never responds is aborted after 20 seconds', async () => {
    jest.useFakeTimers();
    try {
        global.fetch = jest.fn((url, { signal }) => new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => reject(new DOMException('RPC request timed out', 'AbortError')));
        }));
        const check = assertConfiguredNetwork(getNetworkConfig('etherlink-shadownet'));
        const rejected = expect(check).rejects.toThrow('RPC request timed out');
        jest.advanceTimersByTime(20000);
        await rejected;
        expect(jest.getTimerCount()).toBe(0);
    } finally {
        jest.useRealTimers();
    }
});
