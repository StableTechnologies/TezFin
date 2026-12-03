import { rejects } from 'assert';
import { expect } from 'chai';
import { afterEach, beforeEach, describe, it } from 'mocha';
import { AssetType } from '../src/enum';
import { Network } from '../src/types';
import { mainnetAddresses } from '../src/const';
import { Comptroller } from '../src/Comptroller';
import { PriceFeed } from '../src/PriceFeed';
import { TezosLendingPlatform } from '../src/TezosLendingPlatform';
import { assertProtocolNetwork, getContract, getToolkit } from '../src/toolkit';

describe('explicit RPC and contract bindings', () => {
    it('rejects missing, relative and non-HTTP RPC URLs instead of constructing a client', () => {
        for (const server of [undefined, '', '/rpc', 'rpc.example', 'ftp://rpc.example', ' https://rpc.example', 'https://rpc.example/#head']) {
            expect(() => Reflect.apply(getToolkit, undefined, [server])).to.throw('explicit HTTP(S) Michelson RPC');
        }
    });

    it('keeps clients and endpoints isolated by RPC, including local development RPCs', () => {
        const first = getToolkit('http://localhost:8732');
        const second = getToolkit('https://rpc.example/other');
        expect(first).to.equal(getToolkit('http://localhost:8732'));
        expect(first).not.to.equal(second);
        expect(second.rpc.getRpcUrl()).to.equal('https://rpc.example/other');
    });

    it('rejects EVM addresses, missing contracts and invalid KT1 checksums before lookup', async () => {
        for (const address of ['', '0x2880aB155794e7179c9eE2e38200202908C17B43', 'KT18oDJJKXMKhfE1bSuAPGp92pYcwVDiqsPx']) {
            await rejects(getContract('https://contracts.example', address), /valid Michelson KT1/);
        }
    });

    it('rejects L1 storage, account and market reads on Etherlink before contract lookup', async () => {
        const rpc = 'https://wrong-chain.example';
        getToolkit(rpc).rpc.getChainId = async () => 'NetXtLrzvQDobza';
        await rejects(Comptroller.GetStorage(mainnetAddresses.comptroller, mainnetAddresses, rpc), /registry network mismatch/);
        await rejects(Reflect.apply(Comptroller.GetCollaterals, undefined, [
            'tz1burnburnburnburnburnburnburjAYjjX', undefined, mainnetAddresses, rpc,
        ]), /registry network mismatch/);
        await rejects(Reflect.apply(TezosLendingPlatform.GetMarkets, undefined, [
            undefined, mainnetAddresses, rpc,
        ]), /registry network mismatch/);
    });

    it('requires an explicit binding for new profiles and rejects conflicting or changed chains', async () => {
        const rpc = 'https://bound-registry.example';
        const client = getToolkit(rpc);
        client.rpc.getChainId = async () => 'NetXtLrzvQDobza';
        const addresses = { network: 'etherlink-shadownet', chainId: 'NetXtLrzvQDobza' };
        await assertProtocolNetwork(addresses, rpc);
        await rejects(assertProtocolNetwork({ network: 'etherlink-shadownet' }, rpc), /explicit chainId/);
        await rejects(assertProtocolNetwork({ network: 'mainnet', chainId: addresses.chainId }, rpc), /conflicts/);
        client.rpc.getChainId = async () => 'NetXohUVN5QWR4f';
        await rejects(assertProtocolNetwork(addresses, rpc), /registry network mismatch/);
    });

    it('preserves matching legacy Mainnet, Shadownet and Previewnet bindings', async () => {
        const rpc = 'https://legacy-registry.example';
        const client = getToolkit(rpc);
        for (const [network, chainId] of [
            [Network.Mainnet, 'NetXdQprcVkpaWU'],
            [Network.Shadownet, 'NetXsqzbfFenSTS'],
            [Network.Previewnet, 'NetX-preview-test'],
        ]) {
            client.rpc.getChainId = async () => chainId;
            await assertProtocolNetwork({ network }, rpc);
        }
    });

    it('keeps Tezos L1 Shadownet and Etherlink Shadownet registries apart in both directions', async () => {
        const rpc = 'https://shadownet-split.example';
        const client = getToolkit(rpc);
        client.rpc.getChainId = async () => 'NetXtLrzvQDobza';
        await rejects(assertProtocolNetwork({ network: Network.Shadownet }, rpc), /registry network mismatch/);
        client.rpc.getChainId = async () => 'NetXsqzbfFenSTS';
        await rejects(assertProtocolNetwork({ network: 'etherlink-shadownet', chainId: 'NetXtLrzvQDobza' }, rpc),
            /registry network mismatch/);
    });
});

describe('explicit oracle read network', () => {
    const toolkitModule = require('../src/toolkit');
    const originalGetContract = toolkitModule.getContract;
    const calls: string[] = [];

    beforeEach(() => {
        calls.length = 0;
        toolkitModule.getContract = async () => ({
            storage: async () => ({
                overrides: {
                    get: async (pair: string) => {
                        calls.push(`storage:${pair}`);
                        return { 1: '42' };
                    },
                },
            }),
            contractViews: {
                getPrice: (pair: string) => ({
                    executeView: async () => {
                        calls.push(`view:${pair}`);
                        return { 1: '43' };
                    },
                }),
            },
        });
    });

    afterEach(() => {
        toolkitModule.getContract = originalGetContract;
    });

    it('does not bypass validation because an RPC hostname contains previewnet', async () => {
        const price = await PriceFeed.GetPrice(AssetType.OXTZ, mainnetAddresses.oracle, 10, 'https://previewnet-proxy.example', Network.Mainnet);
        expect(price.toString()).to.equal('43');
        expect(calls).to.deep.equal(['view:XTZ-USD']);
    });

    it('preserves the Previewnet storage fallback on a custom RPC hostname', async () => {
        const price = await PriceFeed.GetPrice(AssetType.XTZ, mainnetAddresses.oracle, 10, 'https://custom-rpc.example', Network.Previewnet);
        expect(price.toString()).to.equal('42');
        expect(calls).to.deep.equal(['storage:XTZ-USD']);
    });
});
