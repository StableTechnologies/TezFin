const { config } = require('./util.js');
const { checkNetworkExpectation, getNetworkProfile, MAINNET_CHAIN_IDS } = require('./network_profiles.js');

async function assertNetwork(expectedProfile, configuration = config) {
    const expected = getNetworkProfile(expectedProfile);
    const response = await fetch(`${configuration.tezosNode.replace(/\/$/, '')}/chains/main/chain_id`, {
        signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) throw new Error(`Michelson chain-id RPC returned HTTP ${response.status}`);
    const chainId = await response.json();
    checkNetworkExpectation(expectedProfile, configuration.networkProfile, chainId, configuration.tezosNode);
    if (expected.evmChainId) {
        const evmResponse = await fetch(configuration.evmNode, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
            signal: AbortSignal.timeout(20000),
        });
        if (!evmResponse.ok) throw new Error(`EVM chain-id RPC returned HTTP ${evmResponse.status}`);
        const evm = await evmResponse.json();
        if (evm.error || !/^0x[0-9a-f]+$/i.test(evm.result || '') ||
            BigInt(evm.result) !== BigInt(expected.evmChainId)) {
            throw new Error(`EVM RPC does not match ${expectedProfile} chain id ${expected.evmChainId}`);
        }
    }
    console.log(`[INFO] Network check passed: profile=${expectedProfile}, chainId=${chainId}, node=${configuration.tezosNode}`);
}

if (require.main === module) {
    const expectedProfile = process.argv[2];
    assertNetwork(expectedProfile).catch((error) => {
        console.error(`[ERROR] Network guard failed: ${error.message}`);
        process.exitCode = 1;
    });
}

module.exports = { assertNetwork, checkNetworkExpectation, MAINNET_CHAIN_IDS };
