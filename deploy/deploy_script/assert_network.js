const { config } = require('./util.js');
const { checkNetworkExpectation, getNetworkProfile, MAINNET_CHAIN_IDS } = require('./network_profiles.js');
const { checkRpcPair } = require('./rpc_pair.js');

async function assertNetwork(expectedProfile, configuration = config) {
    const expected = getNetworkProfile(expectedProfile);
    if (expected.evmChainId) {
        const report = await checkRpcPair(expectedProfile, configuration);
        console.log(`[INFO] RPC pair check passed: profile=${expectedProfile}, Michelson=${report.chainId}, EVM=${report.evmChainId}, commonLevel=${report.commonBlock.level}`);
        return report;
    }
    const response = await fetch(`${configuration.tezosNode.replace(/\/$/, '')}/chains/main/chain_id`, {
        signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) throw new Error(`Michelson chain-id RPC returned HTTP ${response.status}`);
    const chainId = await response.json();
    checkNetworkExpectation(expectedProfile, configuration.networkProfile, chainId, configuration.tezosNode);
    console.log(`[INFO] Network check passed: profile=${expectedProfile}, chainId=${chainId}, node=${configuration.tezosNode}`);
}

if (require.main === module) {
    const expectedProfile = process.argv[2];
    assertNetwork(expectedProfile).then((report) => {
        if (report) console.log(JSON.stringify(report, null, 2));
    }).catch((error) => {
        console.error(`[ERROR] Network guard failed: ${error.message}`);
        process.exitCode = 1;
    });
}

module.exports = { assertNetwork, checkNetworkExpectation, MAINNET_CHAIN_IDS };
