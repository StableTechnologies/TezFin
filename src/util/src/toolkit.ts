import { TezosToolkit, ContractAbstraction, ContractProvider } from '@taquito/taquito';
import { validateContractAddress, ValidationResult } from '@taquito/utils';

const toolkits: Map<string, TezosToolkit> = new Map();
const contracts: Map<string, ContractAbstraction<ContractProvider>> = new Map();
const legacyChainIds: Record<string, string> = {
    mainnet: 'NetXdQprcVkpaWU',
    // Tezos L1 Shadownet; NetXtLrzvQDobza is the separate Etherlink Shadownet Michelson runtime.
    shadownet: 'NetXsqzbfFenSTS',
};
const etherlinkChainIds = new Set(['NetXohUVN5QWR4f', 'NetXtLrzvQDobza']);

export function isEtherlinkChainId(chainId: string): boolean {
    return etherlinkChainIds.has(chainId);
}

export async function assertProtocolNetwork(
    addresses: { network: string; chainId?: string },
    server: string,
): Promise<void> {
    if (addresses.chainId && legacyChainIds[addresses.network] &&
        addresses.chainId !== legacyChainIds[addresses.network]) {
        throw new Error(`Contract registry chainId conflicts with its ${addresses.network} network`);
    }
    const expected = addresses.chainId ?? legacyChainIds[addresses.network];
    const actual = await getToolkit(server).rpc.getChainId();
    if (expected ? actual !== expected : isEtherlinkChainId(actual) || actual === legacyChainIds.mainnet) {
        throw new Error(
            `Contract registry network mismatch: ${addresses.network} expects ${expected ?? 'an explicit chainId'}, RPC reports ${actual}`,
        );
    }
}

/**
 * Get or create a cached TezosToolkit for a given RPC URL.
 */
export function getToolkit(server: string): TezosToolkit {
    let url: URL;
    try {
        url = new URL(server);
    } catch {
        throw new Error('An explicit HTTP(S) Michelson RPC URL is required');
    }
    if (typeof server !== 'string' || /[\s\\]/.test(server) ||
        !['http:', 'https:'].includes(url.protocol) || !url.hostname || url.hash) {
        throw new Error('An explicit HTTP(S) Michelson RPC URL is required');
    }
    if (!toolkits.has(server)) {
        toolkits.set(server, new TezosToolkit(server));
    }
    return toolkits.get(server)!;
}

/**
 * Get or create a cached contract instance.
 */
export async function getContract(server: string, address: string): Promise<ContractAbstraction<ContractProvider>> {
    const tezos = getToolkit(server);
    if (typeof address !== 'string' || validateContractAddress(address) !== ValidationResult.VALID) {
        throw new Error('A valid Michelson KT1 contract address is required');
    }
    const key = `${server}|${address}`;
    if (!contracts.has(key)) {
        contracts.set(key, await tezos.contract.at(address));
    }
    return contracts.get(key)!;
}
