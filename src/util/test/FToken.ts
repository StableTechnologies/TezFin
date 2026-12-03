import BigNumber from "bignumber.js";
import bigInt from "big-integer";
import { FToken } from "../src/FToken";
import { InterestRateModel } from "../src/contracts/InterestRateModel";
import { Network } from "../src/types";
import { describe, it } from "mocha";
import { expect } from "chai";

interface APYtest {
  args: InterestRateModelArgs;
  desc: string;
  expected: {
    borrowAPY: number | string;
    supplyAPY: number | string;
  };
}


function getBorrowRateApy(args: InterestRateModelArgs): bigInt.BigInteger {
    const _storage = getStorageInterestRateModelTest(args);
    const ftokenStorage: FToken.Storage = _storage[0];
    const interestRateModelStorage: InterestRateModel.Storage = _storage[1];

    return FToken.getBorrowRateApy(ftokenStorage, interestRateModelStorage, Network.Shadownet);
}
function getSupplyRateApy(args: InterestRateModelArgs): bigInt.BigInteger {
    const _storage = getStorageInterestRateModelTest(args);
    const ftokenStorage: FToken.Storage = _storage[0];
    const interestRateModelStorage: InterestRateModel.Storage = _storage[1];

    return FToken.getSupplyRateApy(ftokenStorage, interestRateModelStorage, Network.Shadownet);
}


describe('APY test ', () => {
    const tests: APYtest[] = [
      {
            desc: 'Test case with 1k lent, 1 borrowed',
            args: {
                reserveFactorMantissa: '1000000000000000',
                currentCash: '1000000000000000000000',
                totalBorrows: '1000000000000000000',
                totalReserves: '0',
                expScale: '1000000000000000000',
                interestRateModel: {
                    blockRate: '760514107',
                    blockMultiplier: '334400000000',
                    scale: '1000000000000000000'
                }
            },
            expected: {
                borrowAPY: '576964802915498300',
                supplyAPY: '574163404595900'
            }
      },
      {
            desc: 'Test case with 1k lent, 10 borrowed',
            args: {
                reserveFactorMantissa: '1000000000000000',
                currentCash: '1000000000000000000000',
                totalBorrows: '10000000000000000000',
                totalReserves: '0',
                expScale: '1000000000000000000',
                interestRateModel: {
                    blockRate: '760514107',
                    blockMultiplier: '334400000000',
                    scale: '1000000000000000000'
                }
            },
            expected: {
                borrowAPY: '2162927201434940100',
                supplyAPY: '21168477722586900'
            }
        },
      {
            desc: 'Test case with 1k lent, 100 borrowed',
            args: {
                reserveFactorMantissa: '1000000000000000',
                currentCash: '1000000000000000000000',
                totalBorrows: '100000000000000000000',
                totalReserves: '0',
                expScale: '1000000000000000000',
                interestRateModel: {
                    blockRate: '760514107',
                    blockMultiplier: '334400000000',
                    scale: '1000000000000000000'
                }
            },
            expected: {
                borrowAPY: '17791146837968538800',
                supplyAPY: '1498503451979147800'
            }
        },
      {
            desc: 'Test case with 1k lent, 1k borrowed',
            args: {
                reserveFactorMantissa: '1000000000000000',
                currentCash: '1000000000000000000000',
                totalBorrows: '1000000000000000000000',
                totalReserves: '0',
                expScale: '1000000000000000000',
                interestRateModel: {
                    blockRate: '760514107',
                    blockMultiplier: '334400000000',
                    scale: '1000000000000000000'
                }
            },
            expected: {
                borrowAPY: '141508527240383986100',
                supplyAPY: '55378312434946460300'
            }
        }

    ];

    tests.forEach((test: APYtest) => {
        it(`-------------------------------------------------------------
          ${test.desc}
      -----------Formula ----------
      AYPborrow = (((Rate / Mantissa * (Blocks Per Day = 7.5) + 1) ^ 365)) - 1
      AYPborrow% = AYPborrow * 100
      -----------Formula ----------

      The APYBorrow% calculated: ${getBorrowRateApy(test.args)}
      should equal expected: ${test.expected.borrowAPY}`, () => {
            const res = getBorrowRateApy(test.args);
            const _expected = test.expected.borrowAPY;
            expect(res.toString()).to.equal(_expected);
        });
    });

    tests.forEach((test: APYtest) => {
        it(`-------------------------------------------------------------
          ${test.desc}
      -----------Formula ----------
      APYsupply = (((Rate / Mantissa * (Blocks Per Day = 7.5) + 1) ^ 365)) - 1
      AYPsupply% = AYPborrow * 100
      -----------Formula ----------

      The APYsupply rate calculated: ${getSupplyRateApy(test.args)}
      should equal expected: ${test.expected.supplyAPY}`, () => {
            const res = getSupplyRateApy(test.args);
            const _expected = test.expected.supplyAPY;
            expect(res.toString()).to.equal(_expected);
        });
    });

    it('should have the same borrow APY after a change in block time from 10s to 8s', () => {
        const params8s = {
            reserveFactorMantissa: '1000000000000000',
            currentCash: '1000000000000000000000',
            totalBorrows: '100000000000000000000',
            totalReserves: '0',
            expScale: '1000000000000000000',
            interestRateModel: {
                blockRate: '760514107',
                blockMultiplier: '334400000000',
                scale: '1000000000000000000',
            },
        };
        const params10s = {
            reserveFactorMantissa: '1000000000000000',
            currentCash: '1000000000000000000000',
            totalBorrows: '100000000000000000000',
            totalReserves: '0',
            expScale: '1000000000000000000',
            interestRateModel: {
                blockRate: '950642634',
                blockMultiplier: '418000000000',
                scale: '1000000000000000000',
            },
        };

        const scale = bigInt(params8s.interestRateModel.scale);
        // Compute both APYs manually to keep the test independent of network block time
        const BLOCKS_PER_DAY_8s = Math.round(24 * 60 * 7.5);  // 8s block time → 7.5 blocks/min
        const BLOCKS_PER_DAY_10s = 6 * 60 * 24;               // 10s block time → 6 blocks/min

        const borrowAPY8s = bigInt(
            new BigNumber(getBorrowRate(params8s).toString())
                .multipliedBy(BLOCKS_PER_DAY_8s)
                .div(scale.toString())
                .plus(1)
                .pow(365)
                .minus(1)
                .multipliedBy(scale.toString())
                .toFixed(0)
        ).multiply(100);

        const borrowAPY10s = bigInt(
            new BigNumber(getBorrowRate(params10s).toString())
                .multipliedBy(BLOCKS_PER_DAY_10s)
                .div(scale.toString())
                .plus(1)
                .pow(365)
                .minus(1)
                .multipliedBy(scale.toString())
                .toFixed(0)
        ).multiply(100);

        const apy8sInPercents = new BigNumber(borrowAPY8s.toString()).div(scale.toString()).toFixed(8);
        const apy10sInPercents = new BigNumber(borrowAPY10s.toString()).div(scale.toString()).toFixed(8);

        // percentage equality of APY up to 8 decimal places (0.00000001%)
        expect(apy8sInPercents).to.equal(apy10sInPercents);
    });

    it('should have the same supply APY after a change in block time from 10s to 8s', () => {
        const params8s = {
            reserveFactorMantissa: '1000000000000000',
            currentCash: '1000000000000000000000',
            totalBorrows: '100000000000000000000',
            totalReserves: '0',
            expScale: '1000000000000000000',
            interestRateModel: {
                blockRate: '760514107',
                blockMultiplier: '334400000000',
                scale: '1000000000000000000',
            },
        };
        const params10s = {
            reserveFactorMantissa: '1000000000000000',
            currentCash: '1000000000000000000000',
            totalBorrows: '100000000000000000000',
            totalReserves: '0',
            expScale: '1000000000000000000',
            interestRateModel: {
                blockRate: '950642634',
                blockMultiplier: '418000000000',
                scale: '1000000000000000000',
            },
        };

        const scale = bigInt(params8s.interestRateModel.scale);
        // Compute both APYs manually to keep the test independent of network block time
        const BLOCKS_PER_DAY_8s = Math.round(24 * 60 * 7.5);  // 8s block time → 7.5 blocks/min
        const BLOCKS_PER_DAY_10s = 6 * 60 * 24;               // 10s block time → 6 blocks/min

        const supplyAPY8s = bigInt(
            new BigNumber(getSupplyRate(params8s).toString())
                .multipliedBy(BLOCKS_PER_DAY_8s)
                .div(scale.toString())
                .plus(1)
                .pow(365)
                .minus(1)
                .multipliedBy(scale.toString())
                .toFixed(0)
        ).multiply(100);

        const supplyAPY10s = bigInt(
            new BigNumber(getSupplyRate(params10s).toString())
                .multipliedBy(BLOCKS_PER_DAY_10s)
                .div(scale.toString())
                .plus(1)
                .pow(365)
                .minus(1)
                .multipliedBy(scale.toString())
                .toFixed(0)
        ).multiply(100);

        const apy8sInPercents = new BigNumber(supplyAPY8s.toString()).div(scale.toString()).toFixed(8);
        const apy10sInPercents = new BigNumber(supplyAPY10s.toString()).div(scale.toString()).toFixed(8);

        // percentage equality of APY up to 8 decimal places (0.00000001%)
        expect(apy8sInPercents).to.equal(apy10sInPercents);
    });
});

interface InterestRateModelTest {
  args: InterestRateModelArgs;
  desc: string;
  expected: {
    borrowRate: number | string;
    supplyRate: number | string;
  };
}

interface InterestRateModelArgs {
  reserveFactorMantissa: number | string;
  annualPeriod?: number | string;
  currentCash: number | string;
  totalBorrows: number | string;
  totalReserves: number | string;
  expScale: number | string;
  interestRateModel: {
    blockRate: number | string;
    blockMultiplier: number | string;
    scale: number | string;
    jumpMultiplier?: number | string;
    kink?: number | string;
  };
}

function getStorageInterestRateModelTest(
    args: InterestRateModelArgs 
): [FToken.Storage, InterestRateModel.Storage] {
    const fTokenStorage: FToken.Storage = {
        accrualBlockNumber: 0,
        administrator: '',
        supply: {
            totalSupply: bigInt(0),
            supplyRatePerBlock: bigInt(0)
        },
        borrow: {
            totalBorrows: bigInt(args.totalBorrows),
            borrowIndex: bigInt(0),
            borrowRateMaxMantissa: bigInt(800000000000),
            borrowRatePerBlock: bigInt(0)
        },
        comptrollerAddress: '',
        expScale: bigInt(args.expScale),
        halfExpScale: bigInt(0),
        initialExchangeRateMantissa: bigInt(0),
        protocolSeizeShareMantissa: bigInt(0),
        interestRateModel: '',
        pendingAdministrator: '',
        reserveFactorMantissa: bigInt(args.reserveFactorMantissa),
        reserveFactorMaxMantissa: bigInt(0),
        totalReserves: bigInt(args.totalReserves),
        currentCash: bigInt(args.currentCash)
    };

    const interestRateModelStorage: InterestRateModel.Storage = {
        blockRate: bigInt(args.interestRateModel.blockRate),
        blockMultiplier: bigInt(args.interestRateModel.blockMultiplier),
        jumpMultiplier: bigInt(args.interestRateModel.jumpMultiplier ?? '0'),
        kink: bigInt(args.interestRateModel.kink ?? args.expScale),
        scale: bigInt(args.interestRateModel.scale)
    };

    return [fTokenStorage, interestRateModelStorage];
}

function getBorrowRate(args: InterestRateModelArgs): bigInt.BigInteger {
    const _storage = getStorageInterestRateModelTest(args);
    const ftokenStorage: FToken.Storage = _storage[0];
    const interestRateModelStorage: InterestRateModel.Storage = _storage[1];

    return FToken.getBorrowRate(ftokenStorage, interestRateModelStorage);
}
function getSupplyRate(args: InterestRateModelArgs): bigInt.BigInteger {
    const _storage = getStorageInterestRateModelTest(args);
    const ftokenStorage: FToken.Storage = _storage[0];
    const interestRateModelStorage: InterestRateModel.Storage = _storage[1];

    return FToken.getSupplyRate(ftokenStorage, interestRateModelStorage);
}

describe('GetBorrowRate/GetSupplyRate', () => {
    const tests: InterestRateModelTest[] = [
      {
            desc: 'Test case with 1k lent, 1 borrowed',
            args: {
                reserveFactorMantissa: '1000000000000000',
                currentCash: '1000000000000000000000',
                totalBorrows: '1000000000000000000',
                totalReserves: '0',
                annualPeriod: '1051920',
                expScale: '1000000000000000000',
                interestRateModel: {
                    blockRate: '950642634',
                    blockMultiplier: '46581489086',
                    scale: '1000000000000000000'
                }
            },
            expected: {
                borrowRate: '997177588',
                supplyRate: '995185'
            }
      },
      {
            desc: 'Test case with 1k lent, 10 borrowed',
            args: {
                reserveFactorMantissa: '1000000000000000',
                currentCash: '1000000000000000000000',
                totalBorrows: '10000000000000000000',
                totalReserves: '0',
                annualPeriod: '1051920',
                expScale: '1000000000000000000',
                interestRateModel: {
                    blockRate: '950642634',
                    blockMultiplier: '46581489086',
                    scale: '1000000000000000000'
                }
            },
            expected: {
                borrowRate: '1411845496',
                supplyRate: '13964689'
            }
        },
      {
            desc: 'Test case with 1k lent, 100 borrowed',
            args: {
                reserveFactorMantissa: '1000000000000000',
                currentCash: '1000000000000000000000',
                totalBorrows: '100000000000000000000',
                totalReserves: '0',
                annualPeriod: '1051920',
                expScale: '1000000000000000000',
                interestRateModel: {
                    blockRate: '950642634',
                    blockMultiplier: '46581489086',
                    scale: '1000000000000000000'
                }
            },
            expected: {
                borrowRate: '5185323459',
                supplyRate: '470921648'
            }
        },
      {
            desc: 'Test case with 1k lent, 1k borrowed',
            args: {
                reserveFactorMantissa: '1000000000000000',
                currentCash: '1000000000000000000000',
                totalBorrows: '1000000000000000000000',
                totalReserves: '0',
                annualPeriod: '1051920',
                expScale: '1000000000000000000',
                interestRateModel: {
                    blockRate: '950642634',
                    blockMultiplier: '46581489086',
                    scale: '1000000000000000000'
                }
            },
            expected: {
                borrowRate: '24241387177',
                supplyRate: '12108572894'
            }
        }

    ];

    tests.forEach((test: InterestRateModelTest) => {
        it(`-------------------------------------------------------------

          ${test.desc}

        
	  The borrowRate calculated: ${getBorrowRate(test.args)}
	  should equal expected: ${test.expected.borrowRate}`, () => {
            const res = getBorrowRate(test.args);
            const _expected = test.expected.borrowRate;
            expect(res.toString()).to.equal(_expected);
        });
    });

    tests.forEach((test: InterestRateModelTest) => {
        it(`-------------------------------------------------------------

          ${test.desc}

	  The supplyRate calculated: ${getSupplyRate(test.args)}
	  should equal expected: ${test.expected.supplyRate}`, () => {
            const res = getSupplyRate(test.args);
            const _expected = test.expected.supplyRate;
            expect(res.toString()).to.equal(_expected);
        });
    });
});

interface ExchangeRateTest {
  args: ExchangeRateArgs;
  desc: string;
  expected: number | string;
}

interface ExchangeRateArgs {
  totalSupply: number | string;
  totalBorrows: number | string;
  initialExchangeRateMantissa: number | string;
  totalReserves: number | string;
  currentCash: number | string;
  expScale: number | string;
}

function getStorage(args: ExchangeRateArgs): FToken.Storage {
    return {
        accrualBlockNumber: 0,
        administrator: '',
        balancesMapId: 0,
        supply: {
            totalSupply: bigInt(args.totalSupply),
            supplyRatePerBlock: bigInt(0)
        },
        borrow: {
            totalBorrows: bigInt(args.totalBorrows),
            borrowIndex: bigInt(0),
            borrowRateMaxMantissa: bigInt(0),
            borrowRatePerBlock: bigInt(0)
        },
        comptrollerAddress: '',
        expScale: bigInt(args.expScale),
        halfExpScale: bigInt(0),
        initialExchangeRateMantissa: bigInt(args.initialExchangeRateMantissa),
        interestRateModel: '',
        pendingAdministrator: '',
        reserveFactorMantissa: bigInt(0),
        reserveFactorMaxMantissa: bigInt(0),
        totalReserves: bigInt(args.totalReserves),
        currentCash: bigInt(args.currentCash)
    };
}

function getExchangeRate(args: ExchangeRateArgs): BigNumber {
    const _storage: FToken.Storage = getStorage(args);
    return FToken.getExchangeRate(_storage);
}

describe('protected USDt mint quote', () => {
    it('rounds the minimum up so share rounding cannot exceed 10 bps', () => {
        const storage = getStorage({
            totalSupply: 100, currentCash: 190, totalBorrows: 15, totalReserves: 5,
            initialExchangeRateMantissa: '1000000000000000000', expScale: '1000000000000000000',
        });
        expect(FToken.ProtectedMintMinimum('2001', storage)).to.equal('1000');
        expect(FToken.ProtectedMintMinimum('1', storage)).to.equal('1');
        expect(() => FToken.ProtectedMintMinimum('1.5', storage)).to.throw(/exact base-unit amount/);
    });
});

describe('getExchangeRate(storage)', () => {
    const tests: ExchangeRateTest[] = [
        {
            desc: 'Test case from issue #132',
            args: {
                totalSupply: '100',
                currentCash: 100,
                totalBorrows: 0,
                totalReserves: 0,
                initialExchangeRateMantissa: 1,
                expScale: 1
            },
            expected: 1.0
        },
        {
            desc: 'Test case from issue #132',
            args: {
                totalSupply: 100,
                currentCash: 50,
                totalBorrows: 50,
                totalReserves: 0,
                initialExchangeRateMantissa: 1,
                expScale: 1
            },
            expected: 1.0
        },
        {
            desc: 'Test case from issue #132 scaled expScale/initialExchangeRateMantissa by 1000 for 3 decimal places',
            args: {
                totalSupply: 1000,
                currentCash: 500,
                totalBorrows: 510,
                totalReserves: 1,
                initialExchangeRateMantissa: 1000,
                expScale: 1000
            },
            expected: 1.009
        },
        {
            desc: 'Test case from issue #132 scaled by 1000',
            args: {
                totalSupply: 6000,
                currentCash: 964,
                totalBorrows: 5100,
                totalReserves: 10,
                initialExchangeRateMantissa: 1000,
                expScale: 1000
            },
            expected: 1.009
        },
        {
            desc: 'Testing property when the numerator is zero',
            args: {
                totalSupply: 1000,
                currentCash: 100,
                totalBorrows: 0,
                totalReserves: 100,
                initialExchangeRateMantissa: 234,
                expScale: 100
            },
            expected: 0
        },
        {
            desc: 'Testing property division by zero and retuning initialExhangeRate when totla supply is 0',
            args: {
                totalSupply: 0,
                currentCash: 1,
                totalBorrows: 1,
                totalReserves: 0,
                initialExchangeRateMantissa: 234,
                expScale: 100
            },
            expected: 2.34
        },
        {
            desc: 'Test case, data from BTC FToken storage ',
            args: {
                totalSupply: 4396775725,
                currentCash: 4398793844,
                totalBorrows: 1057953,
                totalReserves: 0,
                initialExchangeRateMantissa: '1000000000000000000',
                expScale: '1000000000000000000'
            },
            expected: '1.000699619947069281'
        },
        {
            desc: 'Test case, data from ETH FToken storage ',
            args: {
                totalSupply: '106113817386805698284',
                currentCash: '98981987064168614410',
                totalBorrows: '7716971958727265793',
                totalReserves: 0,
                initialExchangeRateMantissa: '1000000000000000000',
                expScale: '1000000000000000000'
            },
            expected: '1.005514283158405524'
        },
        {
            desc: 'Test case, data from USD FToken storage ',
            args: {
                totalSupply: '21769247144',
                currentCash: '1347030412',
                totalBorrows: '22601098095',
                totalReserves: 0,
                initialExchangeRateMantissa: '1000000000000000000',
                expScale: '1000000000000000000'
            },
            expected: '1.100089881316843761'
        }
    ];

    tests.forEach((test: ExchangeRateTest) => {
        it(`-------------------------------------------------------------

          ${test.desc}


	  The Exchange Rate calculated: ${getExchangeRate(test.args)}

	  -----------Formula ----------

		  ((${test.args.currentCash})underlyingBalance + (${
    test.args.totalBorrows
})totalBorrows - (${test.args.totalReserves})totalReserves) / (${
    test.args.totalSupply
})totalSupply 

	  -----------Formula ----------
      
	should equal expected: ${test.expected}`, () => {
            const res = getExchangeRate(test.args);
            const _expected = new BigNumber(test.expected.toString());
            expect(res.eq(_expected)).to.equal(true);
        });
    });
});
