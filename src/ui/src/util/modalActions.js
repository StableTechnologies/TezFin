import {
    ERC20Nac, FToken, TokenStandard, TezosLendingPlatform, isEtherlinkNetwork
} from 'tezoslendingplatformjs';

import { evaluateTransaction } from './index';
import { getNetworkConfig } from '../networkConfig';

const server = getNetworkConfig().infra.tezosNode;

const getSpenderAlias = (asset, addresses) => {
    const token = addresses.underlying[asset];
    return token.tokenStandard === TokenStandard.ERC20
        ? ERC20Nac.ResolveAlias(token, addresses.fTokens[asset], server)
        : undefined;
};

/**
 * This function is used to supply tokens to the market.
 * @param  tokenDetails underlying asset.
 * @param  amount amount to be supplied.
 * @param  close close Modal.
 * @param  setTokenText set text for confirmation modal.
 * @param  handleOpenInitialize open initial operation modal.
 * @param  protocolAddresses Addresses of the protocol contracts
 * @param  publicKeyHash address of the connected account.
 */
export const supplyTokenAction = async (tokenDetails, amount, close, setTokenText, handleOpenInitialize, protocolAddresses, publicKeyHash) => {
    const underlying = tokenDetails.assetType.toLowerCase();
    const mintPair = { underlying, amount };
    close();
    setTokenText('supply');
    handleOpenInitialize();
    try {
        const spenderAlias = await getSpenderAlias(tokenDetails.assetType, protocolAddresses);
        const token = protocolAddresses.underlying[tokenDetails.assetType];
        if (FToken.RequiresProtectedMint(token)) {
            const marketAddress = protocolAddresses.fTokens[tokenDetails.assetType];
            const storage = await FToken.GetStorage(marketAddress, token, server, token.tokenStandard);
            mintPair.minShares = FToken.ProtectedMintMinimum(amount, storage);
        }
        const mint = TezosLendingPlatform.MintOpGroup(
            mintPair,
            protocolAddresses,
            publicKeyHash,
            spenderAlias
        );
        return evaluateTransaction(mint, publicKeyHash);
    } catch (error) {
        return { error };
    }
};

/**
 * This function is used for redeeming tokens for the underlying asset..
 * @param  tokenDetails underlying asset.
 * @param  amount amount to be redeemed.
 * @param  close close Modal.
 * @param  setTokenText set text for confirmation modal.
 * @param  handleOpenInitialize open initial operation modal.
 * @param  protocolAddresses Addresses of the protocol contracts
 * @param  publicKeyHash address of the connected account.
 */
export const withdrawTokenAction = async (tokenDetails, amount, amountInUnderlying, close, setTokenText, handleOpenInitialize, protocolAddresses, publicKeyHash) => {
    const underlying = tokenDetails.assetType.toUpperCase();
    const redeemPair = { underlying, amount, amountInUnderlying };
    close();
    setTokenText('withdraw');
    handleOpenInitialize();
    const collaterals = redeemPair.underlying;
    try {
        const debtFree = isEtherlinkNetwork(protocolAddresses.network)
            && await TezosLendingPlatform.IsDebtFree(publicKeyHash, protocolAddresses, server);
        const withdraw = TezosLendingPlatform.RedeemOpGroup(
            redeemPair,
            collaterals,
            protocolAddresses,
            publicKeyHash,
            debtFree
        );
        return evaluateTransaction(withdraw, publicKeyHash);
    } catch (error) {
        return { error };
    }
};

/**
 * This function is used for borrowing tokens for the underlying asset..
 **@param  tokenDetails underlying asset.
 * @param  amount amount to be borrowed.
 * @param  close close Modal.
 * @param  setTokenText set text for confirmation modal.
 * @param  handleOpenInitialize open initial operation modal.
 * @param  protocolAddresses Addresses of the protocol contracts
 * @param  publicKeyHash address of the connected account.
 */
export const borrowTokenAction = async (tokenDetails, amount, close, setTokenText, handleOpenInitialize, protocolAddresses, publicKeyHash) => {
    const underlying = tokenDetails.assetType.toUpperCase();
    const borrowPair = { underlying, amount };
    close();
    setTokenText('borrow');
    handleOpenInitialize();
    const collaterals = Object.keys(protocolAddresses.fTokens);
    const borrow = TezosLendingPlatform.BorrowOpGroup(
        borrowPair,
        collaterals,
        protocolAddresses,
        publicKeyHash
    );
    return evaluateTransaction(borrow, publicKeyHash);
};

/**
 * This function is used for repaying tokens for the underlying asset.
 * @param  tokenDetails underlying asset.
 * @param  amount amount to be repaid.
 * @param  close close Modal.
 * @param  setTokenText set text for confirmation modal.
 * @param  handleOpenInitialize open initial operation modal.
 * @param  protocolAddresses Addresses of the protocol contracts
 * @param  publicKeyHash address of the connected account.
 */
export const repayBorrowTokenAction = async (tokenDetails, amount, close, setTokenText, handleOpenInitialize, protocolAddresses, publicKeyHash) => {
    const underlying = tokenDetails.assetType.toUpperCase();
    const repayBorrowPair = { underlying, amount };
    close();
    setTokenText('repay');
    handleOpenInitialize();
    try {
        const spenderAlias = await getSpenderAlias(tokenDetails.assetType, protocolAddresses);
        const repayBorrow = TezosLendingPlatform.RepayBorrowOpGroup(
            repayBorrowPair,
            protocolAddresses,
            publicKeyHash,
            spenderAlias
        );
        return evaluateTransaction(repayBorrow, publicKeyHash);
    } catch (error) {
        return { error };
    }
};

/**
 * This function is used for collateralizing tokens for the underlying asset.
 *
 * @param asset Underlying asset.
 * @param protocolAddresses Addresses of the protocol contracts.
 * @param publicKeyHash Address of the connected account.
 */
export const collateralizeTokenAction = (asset, protocolAddresses, publicKeyHash) => {
    const enterMarketsPair = { fTokens: [protocolAddresses.fTokens[asset]] };
    const collaterals = [asset];
    const collateralizeToken = TezosLendingPlatform.EnterMarketsOpGroup(
        enterMarketsPair,
        collaterals,
        protocolAddresses,
        publicKeyHash
    );
    return evaluateTransaction(collateralizeToken, publicKeyHash);
};

/**
 * This function is used for disabling collateralize tokens for the underlying asset.
 *
 * @param asset Underlying asset.
 * @param protocolAddresses Addresses of the protocol contracts.
 * @param publicKeyHash Address of the connected account.
 */
export const disableCollateralizeTokenAction = (asset, protocolAddresses, publicKeyHash) => {
    const exitMarketsPair = { address: protocolAddresses.fTokens[asset] };
    const collaterals = [asset];
    const disableCollateralizeToken = TezosLendingPlatform.ExitMarketOpGroup(
        exitMarketsPair,
        collaterals,
        protocolAddresses,
        publicKeyHash
    );

    return evaluateTransaction(disableCollateralizeToken, publicKeyHash);
};
