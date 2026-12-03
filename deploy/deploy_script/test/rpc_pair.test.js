const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveNetworkConfig } = require('../network_profiles.js');
const { checkRpcPair } = require('../rpc_pair.js');

const NOW = 1700000000;
const configuration = () => resolveNetworkConfig({}, { TEZFIN_NETWORK_PROFILE: 'etherlink-shadownet' });

function rpcFixture(t, settings = {}) {
    const state = {
        chainId: 'NetXtLrzvQDobza', evmChainId: '0x1f34f',
        michelsonLevel: 100, evmLevel: 102,
        michelsonTimestamp: NOW - 12, evmTimestamp: NOW,
        commonTimestamp: NOW - 12,
        ...settings,
    };
    const calls = [];
    t.mock.method(global, 'fetch', async (url, options) => {
        assert.ok(options.signal, 'every RPC request must have a timeout');
        const body = options.body ? JSON.parse(options.body) : null;
        if (body) assert.ok(['eth_chainId', 'eth_getBlockByNumber'].includes(body.method), 'preflight must be read-only');
        calls.push({ url, body });
        if (state.httpError) return { ok: false, status: state.httpError };
        if (state.timeout) throw new DOMException('Simulated RPC timeout', 'TimeoutError');
        let value;
        if (url.endsWith('/chain_id')) value = state.chainId;
        else if (url.includes('/header')) {
            const latest = url.includes('/head/');
            value = {
                level: latest ? state.michelsonLevel : Math.min(state.michelsonLevel, state.evmLevel),
                timestamp: new Date((latest ? state.michelsonTimestamp : state.commonTimestamp) * 1000).toISOString(),
                hash: 'BTestHead',
            };
        } else if (body.method === 'eth_chainId') value = { result: state.evmChainId };
        else {
            const latest = body.params[0] === 'latest';
            value = state.evmError ? { error: { code: -32000, message: 'archive data unavailable' } } : {
                result: state.missingBlock ? null : {
                    number: `0x${(latest ? state.evmLevel : Math.min(state.michelsonLevel, state.evmLevel)).toString(16)}`,
                    timestamp: `0x${(latest ? state.evmTimestamp : state.commonTimestamp).toString(16)}`,
                    hash: `0x${'a'.repeat(64)}`,
                },
            };
        }
        return { ok: true, json: async () => value };
    });
    return { calls, state };
}

test('endpoint selection keeps both explicit overrides, strips trailing slashes and never carries an L1 RPC into L2', () => {
    const env = {
        TEZFIN_NETWORK_PROFILE: 'etherlink-shadownet',
        TEZFIN_MICHELSON_RPC: 'https://michelson.example.invalid/rpc/',
        TEZFIN_EVM_RPC: 'https://evm.example.invalid/rpc/',
    };
    const selected = resolveNetworkConfig({
        networkProfile: 'mainnet', tezosNode: 'https://l1.invalid', originator: { pkh: 'public-admin' },
    }, env);
    assert.equal(selected.tezosNode, 'https://michelson.example.invalid/rpc');
    assert.equal(selected.evmNode, 'https://evm.example.invalid/rpc');
    assert.equal(selected.chainId, 'NetXtLrzvQDobza');
    assert.equal(selected.evmChainId, 127823);
    assert.equal(selected.originator.pkh, 'public-admin');
    const repeated = resolveNetworkConfig(selected, {});
    assert.equal(repeated.tezosNode, selected.tezosNode);
    assert.equal(repeated.evmNode, selected.evmNode);
    const switched = resolveNetworkConfig(selected, { TEZFIN_NETWORK_PROFILE: 'etherlink-mainnet' });
    assert.equal(switched.tezosNode, 'https://michelson.etherlink.mainnet.octez.io');
    assert.equal(switched.evmNode, 'https://node.mainnet.etherlink.com');
    for (const value of ['', 'http://node.invalid', 'https://user:dummy@node.invalid', 'https://node.invalid?token=dummy', 'https://node.invalid#fragment', 'https://node.invalid?', 'https://bad host.invalid', 'https://node.invalid:bad']) {
        assert.throws(() => resolveNetworkConfig({}, { ...env, TEZFIN_EVM_RPC: value }), /HTTPS RPC URL/);
    }
    assert.throws(() => resolveNetworkConfig({ networkProfile: 'mainnet' }, { TEZFIN_EVM_RPC: env.TEZFIN_EVM_RPC }), /explicit Etherlink profile/);
});

test('RPC health compares the common height when EVM is ahead and reports both heads without signing', async (t) => {
    const fixture = rpcFixture(t);
    const report = await checkRpcPair('etherlink-shadownet', configuration(), { now: () => NOW * 1000 });
    assert.equal(report.chainId, 'NetXtLrzvQDobza');
    assert.equal(report.evmChainId, 127823);
    assert.equal(report.commonBlock.level, 100);
    assert.equal(report.commonBlock.timestamp, NOW - 12);
    assert.ok(fixture.calls.some((item) => item.body?.params[0] === '0x64'));
});

test('RPC health reads the common Michelson block when Michelson is ahead', async (t) => {
    const fixture = rpcFixture(t, { michelsonLevel: 102, evmLevel: 100, michelsonTimestamp: NOW, evmTimestamp: NOW - 12 });
    const report = await checkRpcPair('etherlink-shadownet', configuration(), { now: () => NOW * 1000 });
    assert.equal(report.commonBlock.level, 100);
    assert.ok(fixture.calls.some((item) => item.url.includes('/blocks/100/header')));
});

test('wrong chain IDs, stale/future heads and excessive interface lag fail explicitly', async (t) => {
    const fixture = rpcFixture(t);
    const verify = () => checkRpcPair('etherlink-shadownet', configuration(), { now: () => NOW * 1000 });
    fixture.state.evmChainId = '0xa729';
    await assert.rejects(verify(), /EVM RPC does not match/);
    fixture.state.evmChainId = '0x1f34f';
    fixture.state.chainId = 'NetXohUVN5QWR4f';
    await assert.rejects(verify(), /Expected etherlink-shadownet/);
    fixture.state.chainId = 'NetXtLrzvQDobza';
    fixture.state.michelsonTimestamp = NOW - 121;
    await assert.rejects(verify(), /Michelson head is stale/);
    fixture.state.michelsonTimestamp = NOW - 12;
    fixture.state.evmTimestamp = NOW + 31;
    await assert.rejects(verify(), /EVM head is stale or in the future/);
    fixture.state.evmTimestamp = NOW - 73;
    await assert.rejects(verify(), /more than 60 seconds apart/);
});

test('same IDs do not conceal differing common-block state or missing archival data', async (t) => {
    const fixture = rpcFixture(t, { commonTimestamp: NOW - 13 });
    const verify = () => checkRpcPair('etherlink-shadownet', configuration(), { now: () => NOW * 1000 });
    await assert.rejects(verify(), /timestamps differ at common level 100/);
    fixture.state.commonTimestamp = NOW - 12;
    fixture.state.evmError = true;
    await assert.rejects(verify(), /RPC error -32000: archive data unavailable/);
    fixture.state.evmError = false;
    fixture.state.missingBlock = true;
    await assert.rejects(verify(), /RPC returned no result/);
});

test('HTTP errors and request timeouts do not turn into a successful health result', async (t) => {
    const fixture = rpcFixture(t, { httpError: 503 });
    const verify = () => checkRpcPair('etherlink-shadownet', configuration(), { now: () => NOW * 1000 });
    await assert.rejects(verify(), /HTTP 503/);
    fixture.state.httpError = null;
    fixture.state.timeout = true;
    await assert.rejects(verify(), /Simulated RPC timeout/);
});
