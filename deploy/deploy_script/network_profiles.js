const path = require('node:path');
const profiles = require('../network_profiles.json');

const MAINNET_CHAIN_IDS = new Set(
    Object.values(profiles).filter((profile) => profile.isMainnet).map((profile) => profile.chainId),
);

function getNetworkProfile(name) {
    if (!Object.hasOwn(profiles, name)) {
        throw new Error(`Unknown network profile "${name}"; expected one of: ${Object.keys(profiles).join(', ')}`);
    }
    return profiles[name];
}

function resolveNetworkConfig(baseConfig, env = process.env) {
    const name = env.TEZFIN_NETWORK_PROFILE || baseConfig.networkProfile;
    if (name === undefined || name === null) return { ...baseConfig };
    const profile = getNetworkProfile(name);
    return name.startsWith('etherlink-')
        ? { ...baseConfig, ...profile }
        : { ...baseConfig, networkProfile: name };
}

function resolveManifestPath(networkProfile, env = process.env) {
    const profile = getNetworkProfile(networkProfile ?? 'previewnet');
    return env.DEPLOY_MANIFEST
        ? path.resolve(env.DEPLOY_MANIFEST)
        : path.join(__dirname, '../../TezFinBuild/deploy_result', profile.manifestFile);
}

function isActuallyMainnet(networkProfile, chainId) {
    const profile = networkProfile == null ? undefined : getNetworkProfile(networkProfile);
    return profile?.isMainnet === true || MAINNET_CHAIN_IDS.has(chainId);
}

function checkNetworkExpectation(expectedProfile, declaredProfile, chainId, tezosNode) {
    const expected = getNetworkProfile(expectedProfile);
    if (declaredProfile && declaredProfile !== expectedProfile) {
        throw new Error(
            `This script is for "${expectedProfile}", but the deployment configuration declares ` +
            `networkProfile "${declaredProfile}". Refusing to continue.`,
        );
    }
    if (expected.chainId && chainId !== expected.chainId) {
        throw new Error(
            `Expected ${expectedProfile} chain id ${expected.chainId}, but the connected RPC ` +
            `(${tezosNode}) reports ${chainId}. ` +
            (expectedProfile === 'mainnet' && !MAINNET_CHAIN_IDS.has(chainId)
                ? 'This is not a known mainnet chain id. ' : '') +
            'Refusing to continue.',
        );
    }
    if (expectedProfile === 'previewnet' && MAINNET_CHAIN_IDS.has(chainId)) {
        throw new Error(
            `The connected RPC (${tezosNode}) reports chain ${chainId}, which is a known ` +
            `mainnet chain id. Refusing to run the Previewnet deploy script against mainnet.`,
        );
    }
}

module.exports = {
    getNetworkProfile, resolveNetworkConfig, resolveManifestPath,
    checkNetworkExpectation, isActuallyMainnet, MAINNET_CHAIN_IDS,
};
