import BigNumber from 'bignumber.js';
import { Comptroller, FToken, TezosLendingPlatform } from 'tezoslendingplatformjs';
import {
    GET_ALL_MARKET_DATA, GET_BORROWED_MARKET_DATA, GET_MARKET_DATA, GET_SUPPLIED_MARKET_DATA, GET_MARKET_ERROR
} from './types';
import { formatTokenData } from '../../util';
import { getAddresses, tokens } from '../../components/Constants';

/**
 * This function is used to get the market data .
 *
 * @param comptroller Comptroller storage.
 * @param protocolAddresses Addresses of the protocol contracts
 * @param server server address
 */
export const marketAction = (comptroller, protocolAddresses, server) => async (dispatch) => {
    if (comptroller) {
        try {
            const currentComptroller = await Comptroller.GetStorage(protocolAddresses.comptroller, protocolAddresses, server);
            const markets = await TezosLendingPlatform.GetMarkets(currentComptroller, protocolAddresses, server);
            dispatch({ type: GET_MARKET_DATA, payload: markets });
        } catch (error) {
            dispatch({ type: GET_MARKET_ERROR, payload: error.message || String(error) });
        }
    }
};

/**
 * This function is used to get the global market details.
 *
 * @param account
 * @param markets
 * @returns market details
 */
export const allMarketAction = (account, markets) => (dispatch) => {
    const marketTokens = [...tokens];
    const walletBalance = account.underlyingBalances || [];
    const suppliedMarket = TezosLendingPlatform.getSuppliedMarkets(account, markets);
    const borrowedMarket = TezosLendingPlatform.getBorrowedMarkets(account, markets);
    const valuationAvailable = Object.values(markets).every((market) => market.currentPrice !== null);
    // A failed balance read carries a zero placeholder. Never use it to prove zero debt.
    const assets = Object.keys(getAddresses()?.fTokens || {});
    const balances = assets.map((asset) => account.marketBalances?.[asset]);
    const accountHasDebt = balances.length && balances.every((balance) => balance?.loanPrincipal != null && !balance.readFailed)
        ? balances.some((balance) => balance.loanPrincipal.greater(0))
        : undefined;

    const formattedTokens = marketTokens.map((token) => {
        if (Object.keys(markets).length > 0 && Object.prototype.hasOwnProperty.call(markets, token.assetType)) {
            const market = markets[token.assetType];
            const tokenWalletBalance = Object.keys(walletBalance).length > 0
                && Object.prototype.hasOwnProperty.call(walletBalance, token.assetType)
                ? walletBalance[token.assetType].toString()
                : '';

            return {
                ...token,
                supply: { ...suppliedMarket[token.assetType] },
                borrow: { ...borrowedMarket[token.assetType] },
                usdPrice: market.currentPrice === null ? null : new BigNumber(market.currentPrice.toString())
                    .div(new BigNumber(10).pow(new BigNumber(6)))
                    .toFixed(4),
                marketSize: market.supply.totalAmount.toString(),
                priceAvailable: market.currentPrice !== null,
                valuationAvailable,
                accountHasDebt,
                supplyCap: market.supplyCap?.toString(),
                suppliedUnderlying: FToken.applyExchangeRate(market.supply.totalAmount, market.storage).toFixed(0),
                totalBorrowed: market.borrow.totalAmount.toString(),
                available: market.available,
                supplyRate: market.supply.rate.toString(),
                borrowRate: market.borrow.rate.toString(),
                borrowRateFn: market.borrow.rateFn,
                walletBalance: tokenWalletBalance,
                collateralFactor: new BigNumber(market.collateralFactor.toString())
                    .div(new BigNumber(10).pow(new BigNumber(18)))
                    .toFixed(),
                isListed: market.isListed,
                mintPaused: market.mintPaused,
                borrowPaused: market.borrowPaused,
                redeemPaused: market.redeemPaused
            };
        }
        return { ...token };
    });
    dispatch({ type: GET_ALL_MARKET_DATA, payload: formattedTokens });
    // eslint-disable-next-line no-use-before-define
    dispatch(suppliedMarketAction(formattedTokens));
    // eslint-disable-next-line no-use-before-define
    dispatch(borrowedMarketAction(formattedTokens));
};

/**
 * This function is used to get the supplied market data in which an account has supplied.
 *
 * @param markets
 * @returns suppliedMarket
 */
export const suppliedMarketAction = (markets) => (dispatch) => {
    const suppliedTokens = markets.map(
        ({
            assetType,
            banner,
            title,
            name,
            logo,
            fLogo,
            usdPrice,
            address,
            walletBalance,
            collateralFactor,
            isListed,
            mintPaused,
            borrowPaused,
            redeemPaused,
            priceAvailable,
            valuationAvailable,
            accountHasDebt,
            supplyCap,
            suppliedUnderlying,
            supply
        }) => ({
            assetType,
            banner,
            title,
            name,
            logo,
            fLogo,
            usdPrice,
            address,
            walletBalance,
            collateralFactor,
            isListed,
            mintPaused,
            borrowPaused,
            redeemPaused,
            priceAvailable,
            valuationAvailable,
            accountHasDebt,
            supplyCap,
            suppliedUnderlying,
            ...supply
        })
    );

    dispatch({
        type: GET_SUPPLIED_MARKET_DATA,
        payload: formatTokenData(suppliedTokens)
    });
};

/**
 * This function is used to get the borrowed market data in which an account has borrowed funds.
 *
 * @param markets
 * @returns borrowedMarket
 */
export const borrowedMarketAction = (markets) => (dispatch) => {
    // eslint-disable-next-line object-curly-newline
    const borrowedTokens = markets.map(
        ({
            assetType,
            banner,
            title,
            name,
            logo,
            address,
            usdPrice,
            walletBalance,
            collateralFactor,
            isListed,
            mintPaused,
            borrowPaused,
            redeemPaused,
            priceAvailable,
            valuationAvailable,
            accountHasDebt,
            borrow
        }) => ({
            assetType,
            banner,
            title,
            name,
            logo,
            usdPrice,
            address,
            walletBalance,
            collateralFactor,
            isListed,
            mintPaused,
            borrowPaused,
            redeemPaused,
            priceAvailable,
            valuationAvailable,
            accountHasDebt,
            ...borrow
        })
    );

    dispatch({
        type: GET_BORROWED_MARKET_DATA,
        payload: formatTokenData(borrowedTokens)
    });
};
