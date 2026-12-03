import { rejects } from 'assert';
import { expect } from 'chai';
import { afterEach, beforeEach, describe, it } from 'mocha';
import bigInt from 'big-integer';
import { ERC20Nac } from '../src/ERC20Nac';
import { etherlinkShadownetAddresses as addresses } from '../src/const';
import { TezosLendingPlatform } from '../src/TezosLendingPlatform';
import { FToken } from '../src/FToken';
import { AssetType } from '../src/enum';
import { getToolkit } from '../src/toolkit';

type ViewRequest = Parameters<ReturnType<typeof getToolkit>['rpc']['runScriptView']>[0];
const account = 'tz1XTWbfhyWK9xmPAa6TyQUSv437JFgZDzgA';
const ownerAlias = '0xc970483df6dd05fa43df1a95cbf9a757de61c12a';
const marketAlias = `0x${'12'.repeat(20)}`;
const underlying = addresses.underlying.USDT;
const server = 'https://nac-test.example';
const toolkitModule = require('../src/toolkit');
const originalGetToolkit = toolkitModule.getToolkit;
const client = originalGetToolkit(server);
const originalGetChainId = client.rpc.getChainId;

describe('Etherlink browser NAC operations', () => {
    let calls: ViewRequest[];
    let failed: boolean;
    let allowanceBytes: string;

    beforeEach(() => {
        client.rpc.getChainId = async () => addresses.chainId;
        calls = [];
        failed = false;
        allowanceBytes = bigInt('9007199254740993').toString(16).padStart(64, '0');
        toolkitModule.getToolkit = () => ({ rpc: {
            getChainId: async () => addresses.chainId,
            runScriptView: async (request: ViewRequest) => {
                calls.push(request);
                if (failed) throw new Error('RPC unavailable');
                if (request.view === 'resolveAlias') {
                    return { data: { prim: 'Pair', args: [request.input, { bytes: ownerAlias.slice(2) }] } };
                }
                if (request.view === 'balanceOf') return { data: { int: '12345678' } };
                return { data: { bytes: allowanceBytes } };
            },
        } });
    });

    afterEach(() => {
        toolkitModule.getToolkit = originalGetToolkit;
        client.rpc.getChainId = originalGetChainId;
    });

    it('reads USDt from the native user alias, without unsupported source/payer fields', async () => {
        expect((await ERC20Nac.GetBalance(underlying, account, server)).toString()).to.equal('12345678');
        expect(calls.map((request) => request.view)).to.deep.equal(['resolveAlias', 'balanceOf']);
        expect(calls[1].input).to.deep.equal({
            prim: 'Pair', args: [{ bytes: ownerAlias.slice(2) }, { string: underlying.address }],
        });
        for (const request of calls) {
            expect(request).not.to.have.property('source');
            expect(request).not.to.have.property('payer');
        }
        await rejects(ERC20Nac.ResolveAlias(underlying, ownerAlias, server), /native Michelson address/);
    });

    it('reads the exact distinct owner/market allowance and rejects malformed ABI or RPC failures', async () => {
        expect((await ERC20Nac.GetAllowance(underlying, ownerAlias, marketAlias, server)).toString()).to.equal('9007199254740993');
        expect(calls[0].input).to.deep.equal({
            prim: 'Pair', args: [{ string: underlying.address }, {
                bytes: `dd62ed3e${ownerAlias.slice(2).padStart(64, '0')}${marketAlias.slice(2).padStart(64, '0')}`,
            }],
        });
        allowanceBytes = '00';
        await rejects(ERC20Nac.GetAllowance(underlying, ownerAlias, marketAlias, server), /Invalid NAC ERC-20 allowance/);
        failed = true;
        await rejects(ERC20Nac.GetBalance(underlying, account, server), /RPC unavailable/);
    });

    it('registers the native owner and approves only the market alias around mint, never a FA2 operator or unlimited allowance', () => {
        const ops = TezosLendingPlatform.MintOpGroup(
            { underlying: AssetType.USDT, amount: 1500000, minShares: '1498500' }, addresses, account, marketAlias,
        );
        expect(ops.map((op) => op.parameter?.entrypoint)).to.deep.equal([
            'registerAlias', 'accrueInterest', 'accrueInterest', 'call_evm', 'call_evm', 'mint', 'call_evm',
        ]);
        expect(ops[0]).to.deep.include({ to: addresses.fTokens.USDT, amount: 0 });
        const encoded = JSON.stringify(ops[4].parameter);
        expect(encoded).to.contain('approve(address,uint256)');
        expect(encoded).to.contain(`${marketAlias.slice(2).padStart(64, '0')}${bigInt(1500000).toString(16).padStart(64, '0')}`);
        expect(ops[4].to).to.equal(ERC20Nac.gateway);
        expect(ops[5].to).to.equal(addresses.fTokens.USDT);
        expect(ops[5].amount).to.equal(0);
        expect(ops[5].parameter?.value).to.deep.equal({
            prim: 'Pair', args: [{ int: '1500000' }, { int: '1498500' }],
        });
        expect(JSON.stringify(ops[6].parameter)).to.contain(`${marketAlias.slice(2).padStart(64, '0')}${'0'.repeat(64)}`);
        expect(() => TezosLendingPlatform.MintOpGroup(
            { underlying: AssetType.USDT, amount: 1 }, addresses, account,
        )).to.throw('nonzero ERC-20/NAC EVM address');
        expect(() => TezosLendingPlatform.MintOpGroup(
            { underlying: AssetType.USDT, amount: 1 }, addresses, account, marketAlias,
        )).to.throw('positive exact minimum share');
    });

    it('preserves uint256 precision and rejects fractional, negative, unsafe and overflowing approvals', () => {
        const exact = '9007199254740993';
        expect(JSON.stringify(ERC20Nac.PermissionOperations(underlying, marketAlias, exact, false)))
            .to.contain(bigInt(exact).toString(16).padStart(64, '0'));
        for (const invalid of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, bigInt(2).pow(256).toString()]) {
            expect(() => ERC20Nac.PermissionOperations(underlying, marketAlias, invalid, false)).to.throw('exact uint256');
        }
    });

    it('sends protected native deposits without NAC permissions and preserves the old XTZ ABI', () => {
        const legacyAddresses = {
            ...addresses,
            underlying: { ...addresses.underlying, XTZ: { ...addresses.underlying.XTZ, protectedMint: false } },
        };
        const deposit = { underlying: AssetType.XTZ, amount: 100, minShares: '99' };
        const ops = TezosLendingPlatform.MintOpGroup(deposit, addresses, account);
        expect(ops.map((op) => op.parameter?.entrypoint)).to.deep.equal(['accrueInterest', 'accrueInterest', 'mint']);
        expect(ops[2]).to.deep.include({
            to: addresses.fTokens.XTZ, amount: 100,
            parameter: { entrypoint: 'mint', value: { prim: 'Pair', args: [{ int: '100' }, { int: '99' }] } },
        });
        expect(TezosLendingPlatform.MintOpGroup(deposit, legacyAddresses, account)[2].parameter?.value).to.deep.equal({ int: '100' });
        expect(() => TezosLendingPlatform.MintOpGroup(
            { ...deposit, minShares: undefined }, addresses, account,
        )).to.throw('positive exact minimum share');
    });

    it('omits the oracle-dependent liquidity update only for explicitly debt-free Etherlink withdrawals', () => {
        const redeem = { underlying: AssetType.USDT, amount: 1, amountInUnderlying: true };
        expect(TezosLendingPlatform.RedeemOpGroup(redeem, [], addresses, account, true)
            .map((op) => op.parameter?.entrypoint)).to.deep.equal(['registerAlias', 'accrueInterest', 'redeemUnderlying']);
        expect(TezosLendingPlatform.RedeemOpGroup(redeem, [], addresses, account)
            .map((op) => op.parameter?.entrypoint)).to.deep.equal(['registerAlias', 'updateAccountLiquidityWithView', 'redeemUnderlying']);
        const [register] = TezosLendingPlatform.RedeemOpGroup(redeem, [], addresses, account, true);
        expect(register.to).to.equal(addresses.fTokens.USDT);
        expect(register.parameter?.value).to.deep.equal({ string: account });
        expect(TezosLendingPlatform.RedeemOpGroup({ ...redeem, underlying: AssetType.XTZ }, [], addresses, account, true)
            .map((op) => op.parameter?.entrypoint)).to.deep.equal(['accrueInterest', 'redeemUnderlying']);
    });

    it('does not classify a rounded-down nonzero principal as debt-free or swallow a read failure', async () => {
        const original = FToken.GetBalance;
        let principal = bigInt(1);
        try {
            FToken.GetBalance = async () => ({
                assetType: AssetType.USDT, supplyBalanceUnderlying: bigInt(0),
                loanBalanceUnderlying: bigInt(0), loanPrincipal: principal, loanInterestIndex: bigInt(2),
            });
            expect(await TezosLendingPlatform.IsDebtFree(account, addresses, server)).to.equal(false);
            principal = bigInt(0);
            expect(await TezosLendingPlatform.IsDebtFree(account, addresses, server)).to.equal(true);
            FToken.GetBalance = async () => { throw new Error('debt read failed'); };
            await rejects(TezosLendingPlatform.IsDebtFree(account, addresses, server), /debt read failed/);
        } finally {
            FToken.GetBalance = original;
        }
    });

    it('reads supply and debt from unannotated CERC20 ledger and borrows pairs', async () => {
        const originalGetContract = toolkitModule.getContract;
        try {
            toolkitModule.getContract = async () => ({ storage: async () => ({
                ledger: { get: async () => ({ 0: {}, 1: '23000000' }) },
                borrows: { get: async () => ({ 0: '1000000000000000000', 1: '5' }) },
            }) });
            const balance = await FToken.GetBalance(account, AssetType.USDT, bigInt('1000000000000000000'),
                addresses.fTokens.USDT, server, true);
            expect(balance.supplyBalanceUnderlying.toString()).to.equal('23000000');
            expect(balance.loanPrincipal.toString()).to.equal('5');
            expect(balance.loanInterestIndex.toString()).to.equal('1000000000000000000');
        } finally {
            toolkitModule.getContract = originalGetContract;
        }
    });
});
