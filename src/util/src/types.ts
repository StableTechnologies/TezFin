import { AssetType, TokenStandard } from './enum';

import { FToken } from './FToken';
import { InterestRateModel } from './contracts/InterestRateModel';
import BigNumber from 'bignumber.js';

/*
 * @description
 *
 * @param
 */
export interface SupplyComposition {
    assets: { assetType: AssetType; usdValue: bigInt.BigInteger }[];
    collateral: bigInt.BigInteger;
    totalUsdValue: bigInt.BigInteger;
}

export enum Network {
    Mainnet = 'mainnet',
    Shadownet = 'shadownet',
    Previewnet = 'tezosx-previewnet',
    EtherlinkMainnet = 'etherlink-mainnet',
    EtherlinkShadownet = 'etherlink-shadownet',
}

export function isEtherlinkNetwork(network: string): boolean {
    return network === Network.EtherlinkMainnet || network === Network.EtherlinkShadownet;
}

/*
 * @description
 *
 * @param
 */
export interface BorrowComposition {
    assets: { assetType: AssetType; usdValue: bigInt.BigInteger }[];
    borrowLimit: bigInt.BigInteger;
    totalUsdValue: bigInt.BigInteger;
}

/*
 * @description
 *
 * @param
 */
export interface SupplyMarket {
    rate: bigInt.BigNumber;
    balance: bigInt.BigInteger;
    balanceUnderlying: BigNumber;
    balanceUsd: bigInt.BigInteger | null;
    collateral: boolean;
}

/*
 * @description
 *
 * @param
 */
export interface BorrowMarket {
    rate: bigInt.BigInteger;
    balanceUnderlying: bigInt.BigInteger;
    balanceUsd: bigInt.BigInteger | null;
    liquidityUnderlying: bigInt.BigInteger;
    liquidityUsd: bigInt.BigInteger | null;
    outstandingLoan: bigInt.BigInteger;
}

/*
 * @description Information to display for Supply, Withdraw, and Collateralize/Uncollateralize modals
 *
 * @param rate Current rate paid to suppliers. Undefined for Collateralize/Uncollateralize.
 * @param borrowLimit Current borrow limit
 * @param borrowLimitUsed Percentage of account's borrow limit currently used
 */
export interface SupplyMarketModal {
    rate?: bigInt.BigInteger;
    borrowLimitUsd: bigInt.BigInteger;
    borrowLimitUsed: number;
}

/*
 * @description Information to display for Borrow, RepayBorrow modals
 *
 * @param rate Current rate paid by borrowers
 * @param borrowBalance Current USD amount borrowed
 * @param borrowLimitUsed Percentage of account's borrow limit currently used
 */
export interface BorrowMarketModal {
    rate: bigInt.BigInteger;
    borrowBalanceUsd: bigInt.BigInteger;
    borrowLimitUsed: number;
    borrowBalance: bigInt.BigInteger;
    underlying: string;
    underlyingDecimals: number;
}

/*
 * @description Addresses of the protocol contracts
 *
 * @param fTokens List of fToken contract addresses, e.g. fTokens["XTZ"] == cXTZ contract address.
 * @param underlying Map of underlying assets' metadata.
 * @param comptroller Comptroller contract address
 * @param interestRateModel InterestRateModel contract addresses
 * @param governance Governance contract address
 */
export interface ProtocolAddresses {
    fTokens: { [underlying: string]: string };
    fTokensReverse: { [address: string]: AssetType };
    underlying: { [assetType: string]: UnderlyingAsset };
    comptroller: string;
    comptrollerDataSource?: string;
    interestRateModel: { [underlying: string]: string };
    governance: string;
    oracle: string;
    network: Network;
    chainId?: string;
}

/*
 * @description Represents an underlying asset.
 *
 * @param assetType
 * @param address Contract address. Null for XTZ.
 * @param tokenId FA2 token id. Null for XTZ, FA12.
 */
export interface UnderlyingAsset {
    assetType: AssetType;
    tokenStandard: TokenStandard;
    decimals: number;
    address?: string;
    balancesMapId?: number;
    tokenId?: number;
    nacHelper?: string;
    protectedMint?: boolean;
}

/*
 * @description Represents metadata about a fToken contract.
 *
 * @param name Name of the underlying asset, e.g. Tezos.
 * @param underlying Underlying asset identifier object
 * @param administrator Address of the fToken contract administrator, e.g. the governance contract.
 * @param price Price according to the protocol's price oracle.
 */
export interface UnderlyingAssetMetadata {
    name: string;
    underlying: UnderlyingAsset;
    administrator: string;
    price: bigInt.BigInteger | null;
}

/*
 * @description Represents the status of one side of a fToken's market (either supply or borrow)
 *
 * @param numParticipants The number of unique addresses in the market
 * @param totalAmount The total number of tokens in the market, fTokens for supply and underlying for borrow
 * @param rate Current interest rate
 * @param rateFn Function to dynamically calculate the interest rate by taking into account the amount to be
 *    borrowed or supplied by the user
 */
export interface MarketData {
    numParticipants: number;
    totalAmount: bigInt.BigInteger;
    rate: bigInt.BigInteger;
    rateFn: (additionalAmount: bigInt.BigInteger) => bigInt.BigInteger;
}

/*
 * Description
 *
 * @param address fToken contract address
 * @param asset Asset metadata
 * @param cash Amount of underlying fToken held by contract
 * @param supply Supply side data
 * @param borrow Borrow side data
 * @param dailyInterestPaid Amount of underlying paid in interest, daily
 * @param reserves
 * @param reserveFactor
 * @param collateralFactor The collateral factor required for this asset
 * @param exchangeRate The fToken/underlying exchange rate. This increases as supply rate accrues
 */
export interface Market {
    address: string;
    asset: UnderlyingAssetMetadata;
    cash: bigInt.BigInteger;
    cashUsd: bigInt.BigInteger | null;
    supply: MarketData;
    borrow: MarketData;
    available: BigNumber;
    dailyInterestPaid: bigInt.BigInteger;
    reserves: bigInt.BigInteger;
    currentPrice: bigInt.BigInteger | null;
    priceError?: string;
    supplyCap?: bigInt.BigInteger;
    reserveFactor: number;
    collateralFactor: number;
    isListed: boolean;
    mintPaused: boolean;
    borrowPaused: boolean;
    redeemPaused: boolean;
    exchangeRate: BigNumber;
    storage: FToken.Storage;
    rateModel: InterestRateModel.Storage;
    level: number;
}

export type MarketMap = { [assetType: string]: Market };

/*
 * @description
 *
 * @param address Account address
 * @param underlyingBalances Account's balances across underlying tokens
 * @param marketBalances Account balances across all markets
 * @param totalCollateralUsd Total USD value of collateral
 * @param totalLoanUsd Total USD value of loans
 * @param health Account LTV ratio, totalCollateralUsd / totalLoanUsd expressed as bps
 * @param rate Current net account rate across all markets, both supply and borrow, weighted by balance
 */
export interface Account {
    address: string;
    underlyingBalances: { [asset: string]: BigNumber };
    marketBalances: FToken.BalanceMap;
    totalSupplyingUsd: bigInt.BigInteger | null;
    totalCollateralUsd: bigInt.BigInteger | null;
    totalLoanUsd: bigInt.BigInteger | null;
    health: number;
    rate: number;
}
