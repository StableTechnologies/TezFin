const { getNetworkProfile, checkNetworkExpectation, validateRpcUrl } = require('./network_profiles.js');

async function rpcJson(url, label, options = {}) {
    const response = await fetch(url, { ...options, signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error(`${label} returned HTTP ${response.status}`);
    return response.json();
}

function hexInteger(value, label) {
    if (typeof value !== 'string' || !/^0x[0-9a-f]+$/i.test(value)) throw new Error(`Invalid ${label}`);
    const number = Number(BigInt(value));
    if (!Number.isSafeInteger(number)) throw new Error(`Unsafe ${label}`);
    return number;
}

function michelsonBlock(header, expectedLevel) {
    const timestamp = Date.parse(header?.timestamp) / 1000;
    if (!Number.isSafeInteger(header?.level) || header.level < 0 || !Number.isSafeInteger(timestamp) ||
        typeof header.hash !== 'string' || !header.hash ||
        (expectedLevel !== undefined && header.level !== expectedLevel)) {
        throw new Error('Invalid Michelson block header/level/timestamp');
    }
    return { level: header.level, timestamp, hash: header.hash };
}

function evmBlock(block, expectedLevel) {
    const level = hexInteger(block?.number, 'EVM block number');
    const timestamp = hexInteger(block?.timestamp, 'EVM block timestamp');
    if (!/^0x[0-9a-f]{64}$/i.test(block?.hash || '') ||
        (expectedLevel !== undefined && level !== expectedLevel)) {
        throw new Error('Invalid EVM block hash/level');
    }
    return { level, timestamp, hash: block.hash };
}

async function evmRpc(evm, method, params) {
    const result = await rpcJson(evm, `EVM ${method} RPC`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    if (result?.error) {
        throw new Error(`EVM ${method} RPC error ${result.error.code}: ${result.error.message}`);
    }
    if (result?.result === undefined || result.result === null) throw new Error(`EVM ${method} RPC returned no result`);
    return result.result;
}

async function checkRpcPair(expectedProfile, configuration, { now = Date.now } = {}) {
    const expected = getNetworkProfile(expectedProfile);
    if (!expectedProfile.startsWith('etherlink-')) throw new Error('RPC pair checks require an Etherlink profile');
    const michelson = validateRpcUrl(configuration.tezosNode, 'Michelson RPC');
    const evm = validateRpcUrl(configuration.evmNode, 'EVM RPC');
    const getHeader = (block) => rpcJson(`${michelson}/chains/main/blocks/${block}/header`, 'Michelson header RPC');
    const evmCall = (method, params) => evmRpc(evm, method, params);
    const [chainId, evmChainId] = await Promise.all([
        rpcJson(`${michelson}/chains/main/chain_id`, 'Michelson chain-id RPC'),
        evmCall('eth_chainId', []),
    ]);
    checkNetworkExpectation(expectedProfile, configuration.networkProfile, chainId, michelson);
    if (hexInteger(evmChainId, 'EVM chain ID') !== expected.evmChainId) {
        throw new Error(`EVM RPC does not match ${expectedProfile} chain id ${expected.evmChainId}`);
    }
    const [rawMichelsonHead, rawEvmHead] = await Promise.all([
        getHeader('head'), evmCall('eth_getBlockByNumber', ['latest', false]),
    ]);
    const michelsonHead = michelsonBlock(rawMichelsonHead);
    const evmHead = evmBlock(rawEvmHead);
    const observedAt = Math.floor(now() / 1000);
    for (const [label, head] of [['Michelson', michelsonHead], ['EVM', evmHead]]) {
        const age = observedAt - head.timestamp;
        if (age > 120 || age < -30) {
            throw new Error(`${label} head is stale or in the future (age=${age}s; allowed -30..120s)`);
        }
    }
    if (Math.abs(michelsonHead.timestamp - evmHead.timestamp) > 60) {
        throw new Error('Michelson/EVM heads are more than 60 seconds apart; RPC pair is out of sync');
    }
    const level = Math.min(michelsonHead.level, evmHead.level);
    const [commonMichelson, commonEvm] = await Promise.all([
        level === michelsonHead.level ? michelsonHead : getHeader(level).then((header) => michelsonBlock(header, level)),
        level === evmHead.level ? evmHead : evmCall('eth_getBlockByNumber', [`0x${level.toString(16)}`, false])
            .then((block) => evmBlock(block, level)),
    ]);
    if (commonMichelson.timestamp !== commonEvm.timestamp) {
        throw new Error(`Michelson/EVM timestamps differ at common level ${level}`);
    }
    return {
        networkProfile: expectedProfile, checkedAt: new Date(observedAt * 1000).toISOString(),
        chainId, evmChainId: expected.evmChainId,
        michelsonHead, evmHead,
        commonBlock: { level, timestamp: commonMichelson.timestamp, michelsonHash: commonMichelson.hash, evmHash: commonEvm.hash },
        rpcHeadPolicySeconds: { maxAge: 120, maxFutureSkew: 30, maxPairSkew: 60 },
    };
}

module.exports = { checkRpcPair, evmRpc, rpcJson, michelsonBlock };
