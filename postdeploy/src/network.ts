import { getToolkit, isEtherlinkChainId } from 'tezoslendingplatformjs';

export async function assertLegacyPostdeployNetwork(
    server: string,
    profile = process.env.TEZFIN_NETWORK_PROFILE,
): Promise<void> {
    const message = 'Legacy postdeploy uses legacy markets, fake minting and price overrides; it cannot run on Etherlink. Use the Etherlink core pipeline.';
    if (profile?.startsWith('etherlink-')) {
        throw new Error(message);
    }
    const chainId = await getToolkit(server).rpc.getChainId();
    if (isEtherlinkChainId(chainId)) {
        throw new Error(message);
    }
}
