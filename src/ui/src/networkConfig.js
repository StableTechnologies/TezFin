const etherlinkProfiles = {
    'etherlink-mainnet': {
        dappName: 'TezFin',
        label: 'Etherlink Mainnet',
        infra: {
            network: 'etherlink-mainnet',
            chainId: 'NetXohUVN5QWR4f',
            evmChainId: 42793,
            tezosNode: 'https://michelson.etherlink.mainnet.octez.io',
            evmNode: 'https://node.mainnet.etherlink.com'
        },
        explorer: 'https://etherlink.tzkt.io',
        evmExplorer: 'https://explorer.etherlink.com'
    },
    'etherlink-shadownet': {
        dappName: 'TezFin',
        label: 'Etherlink Shadownet',
        infra: {
            network: 'etherlink-shadownet',
            chainId: 'NetXtLrzvQDobza',
            evmChainId: 127823,
            tezosNode: 'https://michelson.etherlink.shadownet.octez.io',
            evmNode: 'https://node.shadownet.etherlink.com'
        },
        explorer: 'https://shadownet.etherlink.tzkt.io',
        evmExplorer: 'https://shadownet.explorer.etherlink.com'
    }
};

export const isEtherlinkProfile = (name = process.env.REACT_APP_ENV || 'mainnet') => Object.prototype.hasOwnProperty.call(etherlinkProfiles, name);

export const getNetworkConfig = (name = process.env.REACT_APP_ENV || 'mainnet') => {
    if (isEtherlinkProfile(name)) {
        return etherlinkProfiles[name];
    }
    if (!['mainnet', 'shadownet', 'tezosx-previewnet'].includes(name)) {
        throw new Error(`Unknown frontend network profile: ${name}`);
    }
    // eslint-disable-next-line import/no-dynamic-require, global-require
    return require(`./library/${name}-network-config.json`);
};

export const getBeaconNetwork = (config) => {
    if (isEtherlinkProfile(config.infra.network)) {
        return { type: 'custom', name: config.label, rpcUrl: config.infra.tezosNode };
    }
    if (config.infra.network === 'tezosx-previewnet') {
        return { type: 'custom', name: 'TezosX Previewnet', rpcUrl: config.infra.tezosNode };
    }
    return { type: config.infra.network };
};

export const assertConfiguredNetwork = async (config) => {
    if (!isEtherlinkProfile(config.infra.network)) {
        return;
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    try {
        const response = await fetch(`${config.infra.tezosNode}/chains/main/chain_id`, {
            signal: controller.signal
        });
        if (!response.ok) {
            throw new Error(`Unable to verify ${config.label}: Michelson RPC returned HTTP ${response.status}`);
        }
        const actual = await response.json();
        if (actual !== config.infra.chainId) {
            throw new Error(`Wrong Michelson network: expected ${config.label} (${config.infra.chainId}), received ${String(actual)}.`);
        }
    } finally {
        clearTimeout(timeout);
    }
};
