import { TransferParams } from '@taquito/taquito';
import { validateAddress, validateContractAddress, ValidationResult } from '@taquito/utils';
import bigInt from 'big-integer';
import { getToolkit } from './toolkit';
import { UnderlyingAsset } from './types';
import { TokenStandard } from './enum';

export namespace ERC20Nac {
    export const gateway = 'KT18oDJJKXMKhfE1bSuAPGp92pYcwVDiqsPw';

    function evmAddress(address: string | undefined): string {
        if (!address || !/^0x[0-9a-fA-F]{40}$/.test(address) || /^0x0{40}$/.test(address)) {
            throw new Error('A nonzero ERC-20/NAC EVM address is required');
        }
        return address.slice(2).toLowerCase();
    }

    function helper(underlying: UnderlyingAsset): string {
        if (underlying.tokenStandard !== TokenStandard.ERC20 || !underlying.nacHelper ||
            validateContractAddress(underlying.nacHelper) !== ValidationResult.VALID) {
            throw new Error('An ERC-20 asset with its Michelson NAC helper is required');
        }
        evmAddress(underlying.address);
        return underlying.nacHelper;
    }

    async function view(server: string, contract: string, name: string, input: Parameters<
        ReturnType<typeof getToolkit>['rpc']['runScriptView']
    >[0]['input']) {
        const rpc = getToolkit(server).rpc;
        return (await rpc.runScriptView({
            contract, view: name, input, chain_id: await rpc.getChainId(), unlimited_gas: true,
        })).data;
    }

    export async function ResolveAlias(underlying: UnderlyingAsset, address: string, server: string): Promise<string> {
        if (validateAddress(address) !== ValidationResult.VALID) {
            throw new Error('NAC resolution requires a native Michelson address, not an EVM wallet');
        }
        const data = await view(server, helper(underlying), 'resolveAlias', { string: address });
        if (!('prim' in data) || data.prim !== 'Pair' || !data.args || data.args.length !== 2 ||
            !('string' in data.args[0]) || data.args[0].string !== address ||
            !('bytes' in data.args[1])) {
            throw new Error('Invalid NAC helper alias response');
        }
        return `0x${evmAddress(`0x${data.args[1].bytes}`)}`;
    }

    export async function GetBalance(underlying: UnderlyingAsset, address: string, server: string): Promise<bigInt.BigInteger> {
        const owner = await ResolveAlias(underlying, address, server);
        const data = await view(server, helper(underlying), 'balanceOf', {
            prim: 'Pair', args: [{ bytes: owner.slice(2) }, { string: underlying.address! }],
        });
        if (!('int' in data) || typeof data.int !== 'string' || !/^\d+$/.test(data.int)) {
            throw new Error('Invalid NAC ERC-20 balance response');
        }
        return bigInt(data.int);
    }

    export async function GetAllowance(
        underlying: UnderlyingAsset, owner: string, spender: string, server: string,
    ): Promise<bigInt.BigInteger> {
        helper(underlying);
        const data = await view(server, gateway, 'staticcall_evm', {
            prim: 'Pair', args: [
                { string: underlying.address! },
                { bytes: `dd62ed3e${evmAddress(owner).padStart(64, '0')}${evmAddress(spender).padStart(64, '0')}` },
            ],
        });
        if (!('bytes' in data) || typeof data.bytes !== 'string' || !/^[0-9a-fA-F]{64}$/.test(data.bytes)) {
            throw new Error('Invalid NAC ERC-20 allowance response');
        }
        return bigInt(data.bytes, 16);
    }

    export function RegisterAliasOperation(market: string, account: string): TransferParams {
        if (validateContractAddress(market) !== ValidationResult.VALID || validateAddress(account) !== ValidationResult.VALID) {
            throw new Error('Alias registration requires a Michelson market and native account');
        }
        return {
            to: market, amount: 0, mutez: true,
            parameter: { entrypoint: 'registerAlias', value: { string: account } },
        };
    }

    export function PermissionOperations(
        underlying: UnderlyingAsset, spender: string | undefined, amount: number | string, cancel: boolean,
    ): TransferParams[] {
        helper(underlying);
        const spenderWord = evmAddress(spender).padStart(64, '0');
        if ((typeof amount === 'number' && !Number.isSafeInteger(amount)) || !/^\d+$/.test(String(amount)) ||
            bigInt(String(amount)).gt(bigInt(2).pow(256).minus(1))) {
            throw new Error('ERC-20 amounts must be exact uint256 integers in base units');
        }
        return (cancel ? ['0'] : ['0', String(amount)]).map((value) => ({
            to: gateway, amount: 0, mutez: true,
            parameter: {
                entrypoint: 'call_evm',
                value: {
                    prim: 'Pair', args: [
                        { string: underlying.address! },
                        { prim: 'Pair', args: [
                            { string: 'approve(address,uint256)' },
                            { prim: 'Pair', args: [
                                { bytes: `${spenderWord}${bigInt(value).toString(16).padStart(64, '0')}` },
                                { prim: 'None' },
                            ] },
                        ] },
                    ],
                },
            },
        }));
    }
}
