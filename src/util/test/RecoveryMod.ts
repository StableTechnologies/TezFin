import { expect } from 'chai';
import { afterEach, beforeEach, describe, it } from 'mocha';
import bigInt from 'big-integer';
import { Comptroller } from '../src/Comptroller';
import { AssetType, TokenStandard } from '../src/enum';
import { FToken } from '../src/FToken';
import { InterestRateModel } from '../src/contracts/InterestRateModel';
import { PriceFeed } from '../src/PriceFeed';
import { TezosLendingPlatform } from '../src/TezosLendingPlatform';
import { Network, ProtocolAddresses } from '../src/types';

const fXTZ = 'KT1-fXTZ';
const fUSDT = 'KT1-fUSDT';

function protocolAddresses(recoveryMode: boolean): ProtocolAddresses {
    return {
        fTokens: {
            [AssetType.XTZ]: fXTZ,
            [AssetType.USDT]: fUSDT,
        },
        fTokensReverse: {
            [fXTZ]: AssetType.XTZ,
            [fUSDT]: AssetType.USDT,
        },
        underlying: {
            [AssetType.XTZ]: {
                assetType: AssetType.XTZ,
                tokenStandard: TokenStandard.XTZ,
                decimals: 6,
            },
        },
        comptroller: 'KT1-guard',
        comptrollerDataSource: recoveryMode ? 'KT1-legacy' : undefined,
        interestRateModel: {},
        governance: 'KT1-governance',
        oracle: 'KT1-oracle',
        network: Network.Mainnet,
    };
}

function entrypoints(operations: any[]): string[] {
    return operations.map((operation) => operation.parameter.entrypoint);
}

describe('recovery operation groups', () => {
    it('accrues only the selected market before redeeming', () => {
        const operations = TezosLendingPlatform.RedeemOpGroup(
            { underlying: AssetType.XTZ, amount: 10, amountInUnderlying: false },
            AssetType.XTZ,
            protocolAddresses(true),
            'tz1-user',
        );

        expect(entrypoints(operations)).to.deep.equal(['accrueInterest', 'redeem']);
        expect(operations.map((operation) => operation.to)).to.deep.equal([fXTZ, fXTZ]);
    });

    it('keeps the legacy liquidity update before redeeming', () => {
        const operations = TezosLendingPlatform.RedeemOpGroup(
            { underlying: AssetType.XTZ, amount: 10, amountInUnderlying: false },
            AssetType.XTZ,
            protocolAddresses(false),
            'tz1-user',
        );

        expect(entrypoints(operations)).to.deep.equal(['updateAccountLiquidityWithView', 'redeem']);
        expect(operations[0].to).to.equal('KT1-guard');
    });

    it('accrues only the market being repaid in recovery mode', () => {
        const operations = TezosLendingPlatform.RepayBorrowOpGroup(
            { underlying: AssetType.XTZ, amount: 10 },
            protocolAddresses(true),
            'tz1-user',
        );

        expect(entrypoints(operations)).to.deep.equal(['accrueInterest', 'repayBorrow']);
        expect(operations.map((operation) => operation.to)).to.deep.equal([fXTZ, fXTZ]);
    });

    it('keeps all-market accrual for legacy repayments', () => {
        const operations = TezosLendingPlatform.RepayBorrowOpGroup(
            { underlying: AssetType.XTZ, amount: 10 },
            protocolAddresses(false),
            'tz1-user',
        );

        expect(entrypoints(operations)).to.deep.equal(['accrueInterest', 'accrueInterest', 'repayBorrow']);
        expect(operations.map((operation) => operation.to)).to.deep.equal([fXTZ, fUSDT, fXTZ]);
    });
});

describe('recovery balances', () => {
    it('flags an unreadable position instead of reporting a verified zero debt', async () => {
        const toolkit = require('../src/toolkit');
        const original = toolkit.getContract;
        try {
            toolkit.getContract = async () => { throw new Error('offline'); };
            const balance = await FToken.GetBalance('tz1-user', AssetType.XTZ, bigInt(1), fXTZ, 'https://rpc.example');
            expect(balance.readFailed).to.equal(true);
        } finally {
            toolkit.getContract = original;
        }
    });
});

describe('oracle failures', () => {
    const toolkitModule = require('../src/toolkit');
    const originalGetToolkit = toolkitModule.getToolkit;
    const originalAssertProtocolNetwork = toolkitModule.assertProtocolNetwork;
    const originalGetContract = toolkitModule.getContract;
    const originalGetPrice = PriceFeed.GetPrice;
    const originalGetValidatedPrice = PriceFeed.GetValidatedPrice;
    const originalGetFTokenStorage = FToken.GetStorage;
    const originalGetInterestRateStorage = InterestRateModel.GetStorage;
    const oracleError = new Error('oracle unavailable');
    const scale = bigInt('1000000000000000000');

    function fTokenStorage(): FToken.Storage {
        return {
            accrualBlockNumber: 1,
            administrator: 'tz1-admin',
            supply: {
                totalSupply: bigInt(100),
                supplyRatePerBlock: bigInt(0),
            },
            borrow: {
                totalBorrows: bigInt(0),
                borrowIndex: scale,
                borrowRateMaxMantissa: scale,
                borrowRatePerBlock: bigInt(0),
            },
            comptrollerAddress: 'KT1-guard',
            expScale: scale,
            halfExpScale: scale.divide(2),
            initialExchangeRateMantissa: scale,
            protocolSeizeShareMantissa: bigInt(0),
            interestRateModel: 'KT1-rate-model',
            pendingAdministrator: undefined,
            reserveFactorMantissa: bigInt(0),
            reserveFactorMaxMantissa: scale,
            totalReserves: bigInt(0),
            currentCash: bigInt(100),
        };
    }

    const rateModel: InterestRateModel.Storage = {
        blockRate: bigInt(0),
        blockMultiplier: bigInt(0),
        jumpMultiplier: bigInt(0),
        kink: scale,
        scale,
    };
    const comptrollerStorage = {
        markets: {
            [AssetType.XTZ]: {
                assetType: AssetType.XTZ,
                borrowPaused: true,
                collateralFactor: 0,
                isListed: true,
                mintPaused: true,
                redeemPaused: false,
                price: bigInt(0),
                updateLevel: 1,
            },
        },
    } as Comptroller.Storage;

    beforeEach(() => {
        toolkitModule.assertProtocolNetwork = async () => {};
        toolkitModule.getToolkit = () => ({
            rpc: {
                getBlockHeader: async () => ({ level: 10 }),
            },
        });
        (PriceFeed as any).GetPrice = async () => {
            throw oracleError;
        };
        (PriceFeed as any).GetValidatedPrice = async () => {
            throw oracleError;
        };
        (FToken as any).GetStorage = async () => fTokenStorage();
        (InterestRateModel as any).GetStorage = async () => rateModel;
    });

    afterEach(() => {
        toolkitModule.assertProtocolNetwork = originalAssertProtocolNetwork;
        toolkitModule.getToolkit = originalGetToolkit;
        toolkitModule.getContract = originalGetContract;
        (PriceFeed as any).GetPrice = originalGetPrice;
        (PriceFeed as any).GetValidatedPrice = originalGetValidatedPrice;
        (FToken as any).GetStorage = originalGetFTokenStorage;
        (InterestRateModel as any).GetStorage = originalGetInterestRateStorage;
    });

    it('keeps repayment and withdrawal available in recovery mode when getPrice fails', async () => {
        const addresses = protocolAddresses(true);
        addresses.fTokens = { [AssetType.XTZ]: fXTZ };
        addresses.fTokensReverse = { [fXTZ]: AssetType.XTZ };
        addresses.interestRateModel = { [AssetType.XTZ]: 'KT1-rate-model' };

        const markets = await TezosLendingPlatform.GetMarkets(comptrollerStorage, addresses, 'https://rpc.example');
        const redeemOperations = TezosLendingPlatform.RedeemOpGroup(
            { underlying: AssetType.XTZ, amount: 10, amountInUnderlying: false },
            AssetType.XTZ,
            addresses,
            'tz1-user',
        );
        const repayOperations = TezosLendingPlatform.RepayBorrowOpGroup(
            { underlying: AssetType.XTZ, amount: 10 },
            addresses,
            'tz1-user',
        );

        expect(markets[AssetType.XTZ].currentPrice?.toString()).to.equal('0');
        expect(entrypoints(redeemOperations)).to.deep.equal(['accrueInterest', 'redeem']);
        expect(entrypoints(repayOperations)).to.deep.equal(['accrueInterest', 'repayBorrow']);
    });

    it('does not suppress getPrice failures outside recovery mode', async () => {
        const addresses = protocolAddresses(false);
        addresses.fTokens = { [AssetType.XTZ]: fXTZ };
        addresses.fTokensReverse = { [fXTZ]: AssetType.XTZ };
        addresses.interestRateModel = { [AssetType.XTZ]: 'KT1-rate-model' };
        let thrown: unknown;

        try {
            await TezosLendingPlatform.GetMarkets(comptrollerStorage, addresses, 'https://rpc.example');
        } catch (error) {
            thrown = error;
        }

        expect(thrown).to.equal(oracleError);
    });

    it('keeps Etherlink native market data but marks missing prices and USD liquidity as unavailable, not zero', async () => {
        const addresses = protocolAddresses(false);
        addresses.network = Network.EtherlinkShadownet;
        addresses.fTokens = { [AssetType.XTZ]: fXTZ };
        addresses.fTokensReverse = { [fXTZ]: AssetType.XTZ };
        addresses.interestRateModel = { [AssetType.XTZ]: 'KT1-rate-model' };
        const markets = await TezosLendingPlatform.GetMarkets(comptrollerStorage, addresses, 'https://rpc.example');
        expect(markets.XTZ.currentPrice).to.equal(null);
        expect(markets.XTZ.cashUsd).to.equal(null);
        expect(markets.XTZ.priceError).to.equal('oracle unavailable');
        expect(markets.XTZ.cash.toString()).to.equal('100');
        expect(markets.XTZ.available.toString()).to.equal('100');
    });

    it('values Etherlink markets only with the Comptroller-validated price, not a raw quote it would reject', async () => {
        const addresses = protocolAddresses(false);
        addresses.network = Network.EtherlinkShadownet;
        addresses.fTokens = { [AssetType.XTZ]: fXTZ };
        addresses.fTokensReverse = { [fXTZ]: AssetType.XTZ };
        addresses.interestRateModel = { [AssetType.XTZ]: 'KT1-rate-model' };
        (PriceFeed as any).GetPrice = async () => bigInt(400000);
        const calls: any[] = [];
        (PriceFeed as any).GetValidatedPrice = async (...args: any[]) => {
            calls.push(args);
            throw new Error('ASSET_PRICE_CHANGE_TOO_LARGE');
        };
        const markets = await TezosLendingPlatform.GetMarkets(comptrollerStorage, addresses, 'https://rpc.example');
        expect(markets.XTZ.currentPrice).to.equal(null);
        expect(markets.XTZ.priceError).to.equal('ASSET_PRICE_CHANGE_TOO_LARGE');
        expect(calls[0].slice(0, 5)).to.deep.equal([AssetType.XTZ, 'KT1-oracle', 'KT1-guard', fXTZ, comptrollerStorage.markets.XTZ]);
    });

    it('passes the Comptroller previous raw price and timestamp to getValidatedPrice', async () => {
        let request: any;
        toolkitModule.getContract = async () => ({ contractViews: { getValidatedPrice: (args: any) => {
            request = args;
            return { executeView: async () => ({ 0: '2026-12-02T00:00:00Z', 1: '227000' }) };
        } } });
        const price = await originalGetValidatedPrice(AssetType.XTZ, 'KT1-oracle', 'KT1-guard', fXTZ, {
            price: bigInt('226000000000000000'), priceExp: bigInt('1000000000000'), priceTimestamp: '2026-12-01T23:59:00.000Z',
        }, 'https://rpc.example');
        expect(price.toString()).to.equal('227000');
        expect(request).to.deep.equal({ comptroller: 'KT1-guard', cToken: fXTZ, requestedAsset: 'XTZ-USD',
            previousPrice: '226000', previousTimestamp: '2026-12-01T23:59:00.000Z' });
    });

    it('decodes packed Michelson FAILWITH strings from oracle view errors', () => {
        const raw = new Error('InterpretError(FailedWith { ty: 0x0368, with: 0x0100000016505954485f53544154494343414c4c5f4641494c4544 })');
        expect(TezosLendingPlatform.describeOracleError(raw)).to.equal('PYTH_STATICCALL_FAILED');
        expect(TezosLendingPlatform.describeOracleError(new Error('timeout'))).to.equal('timeout');
    });
});

describe('Guard and legacy market storage', () => {
    const legacyMarket = {
        name: AssetType.XTZ,
        borrowPaused: false,
        collateralFactor: { toString: () => '500000000000000000' },
        isListed: true,
        mintPaused: false,
        price: { toString: () => '1000000000000000000' },
        updateLevel: { toString: () => '1' },
    };
    const guardMarket = {
        isListed: true,
        redeemPaused: false,
    };

    it('disables mint and borrow when Guard storage has no pause fields', async () => {
        const guardStorage = { markets: { get: async () => guardMarket } };
        const legacyStorage = { markets: { get: async () => legacyMarket } };
        const addresses = protocolAddresses(true);
        addresses.fTokens = { [AssetType.XTZ]: fXTZ };

        const markets = await Comptroller.GetMarkets(guardStorage, legacyStorage, addresses);

        expect(markets[AssetType.XTZ].mintPaused).to.equal(true);
        expect(markets[AssetType.XTZ].borrowPaused).to.equal(true);
        expect(markets[AssetType.XTZ].redeemPaused).to.equal(false);
    });

    it('preserves legacy pause values outside recovery mode', async () => {
        const storage = { markets: { get: async () => legacyMarket } };
        const addresses = protocolAddresses(false);
        addresses.fTokens = { [AssetType.XTZ]: fXTZ };

        const markets = await Comptroller.GetMarkets(storage, storage, addresses);

        expect(markets[AssetType.XTZ].mintPaused).to.equal(false);
        expect(markets[AssetType.XTZ].borrowPaused).to.equal(false);
    });
});
