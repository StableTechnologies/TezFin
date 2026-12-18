import * as config from '../config/config.json';

import { AssetType, Governance, ProtocolAddresses, TokenStandard, UnderlyingAsset } from 'tezoslendingplatformjs';
import { KeyStore, MultiAssetTokenHelper, Signer, TezosConseilClient, TezosConstants, TezosContractUtils, TezosNodeReader, TezosNodeWriter, TezosParameterFormat, Transaction, Tzip7ReferenceTokenHelper } from 'conseiljs';
import BigNumber from "bignumber.js"
import log from 'loglevel';
import { statOperation } from './util';
import { assertLegacyPostdeployNetwork } from './network';

export async function postDeploy(keystore: KeyStore, signer: Signer, protocolAddresses: ProtocolAddresses) {
    for (const asset of config.supportMarket)
        await supportMarket(asset.name as AssetType, asset.priceExp, keystore, signer, protocolAddresses);
    for (const asset of config.unpauseMarkets)
        await unpauseMarkets(asset as AssetType, keystore, signer, protocolAddresses);
}

export async function mintFakeTokens(keystore: KeyStore, signer: Signer, protocolAddresses: ProtocolAddresses, address: string){
    await assertLegacyPostdeployNetwork(config.tezosNode);
    let ops: Transaction[] = []
    for (const asset of config.tokenMint){
        const res = tokenMint(asset, keystore!, signer!, protocolAddresses!, address, config.mintAmounts[asset]);
        if(res!=undefined)
            ops.push(res)
    }
    const counter = await TezosNodeReader.getCounterForAccount(config.tezosNode, keystore.publicKeyHash);
    const opGroup = await TezosNodeWriter.prepareOperationGroup(config.tezosNode, keystore, counter, ops, true);
    const head = await TezosNodeReader.getBlockHead(config.tezosNode)
    const result = await TezosNodeWriter.sendOperation(config.tezosNode, opGroup, signer);
    const tokenMintOpId = result["operationGroupID"]
        .replace(/"/g, "")
        .replace(/\n/, "");
    console.log("confirming tx - "+tokenMintOpId)
    await TezosNodeReader.awaitOperationConfirmation(config.tezosNode, head.header.level - 1, tokenMintOpId, 6).then(res => { if (res['contents'][0]['metadata']['operation_result']['status'] === "applied") return res; else throw new Error("operation status not applied"); }).catch((error) => { console.log(error) });
    console.log("confirmed tx - " + tokenMintOpId)
}

export async function setOracle(keystore: KeyStore, signer: Signer, protocolAddresses: ProtocolAddresses, oracleAddress: string, timeDiff: number){
    log.info(`setting oracle ${oracleAddress}, timeDiff ${timeDiff}`);
    const head = await TezosNodeReader.getBlockHead(config.tezosNode)
    const supportMarketOpId = await sendGovernanceOperation(
        Governance.SetOracleOperation({ comptrollerAddress: protocolAddresses.comptroller, oracleAddress, timeDiff }, protocolAddresses.governance),
        keystore,
        signer,
    );
    const conseilResult = await TezosNodeReader.awaitOperationConfirmation(config.tezosNode, head.header.level - 1, supportMarketOpId, 6).then(res => { if (res['contents'][0]['metadata']['operation_result']['status'] === "applied") return res; else throw new Error("operation status not applied"); }).catch((error) => { console.log(error) });
}


export function tokenMint(asset: string, keystore: KeyStore, signer: Signer, protocolAddresses: ProtocolAddresses, address: string, mintAmount: number, gas: number = 200_000, freight: number = 20_000) {
    if(!Object.prototype.hasOwnProperty.call(protocolAddresses.underlying, asset)){
        return undefined
    }
    let payload = ""
    log.info(`minting ${mintAmount} ${asset} tokens to ${address}`);
    const amount = new BigNumber(10).pow(protocolAddresses.underlying[asset].decimals).multipliedBy(mintAmount).toFixed();
    if (protocolAddresses.underlying[asset].tokenStandard === TokenStandard.FA12) {
        payload = `(Pair "${address}" ${amount.toString()})`
    } else if (protocolAddresses.underlying[asset].tokenStandard === TokenStandard.FA2) {
        payload = `(Pair (Pair "${address}" ${amount.toString()}) (Pair {Elt "" 0x32} 0))`
    }
    return TezosNodeWriter.constructContractInvocationOperation(
        keystore.publicKeyHash, 0, protocolAddresses.underlying[asset].address!, 0, config.tx.fee,
        freight, gas,
        "mint",
        payload,
        TezosParameterFormat.Michelson,
    );
}

async function supportMarket(asset: AssetType, priceExp: number, keystore: KeyStore, signer: Signer, protocolAddresses: ProtocolAddresses) {
    if(!Object.prototype.hasOwnProperty.call(protocolAddresses.fTokens, asset)){
        return
    }
    assertExactTransferUnderlying(asset, protocolAddresses.underlying[asset]);
    log.info(`supportMarket ${asset}`);
    const supportMarket: Governance.SupportMarketPair = {
        comptrollerAddress: protocolAddresses.comptroller,
        fTokenAddress: protocolAddresses.fTokens[asset],
        name: asset,
        priceExp: Math.pow(10, priceExp),
    };
    log.info(`${JSON.stringify(supportMarket)}`);
    const head = await TezosNodeReader.getBlockHead(config.tezosNode)
    const supportMarketOpId = await sendGovernanceOperation(
        Governance.SupportMarketOperation(supportMarket, protocolAddresses.governance),
        keystore,
        signer,
    );
    const conseilResult = await TezosNodeReader.awaitOperationConfirmation(config.tezosNode, head.header.level - 1, supportMarketOpId, 6).then(res => { if (res['contents'][0]['metadata']['operation_result']['status'] === "applied") return res; else throw new Error("operation status not applied"); }).catch((error) => { console.log(error) });
}

type ApprovedTokenStandard = 'FA12' | 'FA12_PACKED' | 'FA2' | 'XTZ';

interface ExactTransferApproval {
    address?: string;
    tokenStandard: ApprovedTokenStandard;
    tokenId?: number;
    native?: boolean;
}

/** Fail closed unless the exact configured underlying was reviewed for exact transfers. */
export function assertExactTransferUnderlying(asset: AssetType, underlying: UnderlyingAsset | undefined): void {
    const approvals = config.exactTransferUnderlyings as Record<string, ExactTransferApproval>;
    const approval = approvals[asset];
    if (!approval) {
        throw new Error(`${asset} is not approved for exact-transfer cash accounting`);
    }
    if (!underlying || underlying.assetType !== asset) {
        throw new Error(`${asset} exact-transfer approval does not match the configured underlying asset`);
    }

    const actualStandard = TokenStandard[underlying.tokenStandard] as ApprovedTokenStandard;
    if (approval.tokenStandard !== actualStandard) {
        throw new Error(`${asset} exact-transfer approval token standard mismatch: expected ${approval.tokenStandard}, got ${actualStandard}`);
    }

    if (approval.tokenStandard === 'XTZ') {
        if (approval.native !== true || approval.address !== undefined || underlying.address !== undefined) {
            throw new Error(`${asset} exact-transfer approval must explicitly designate native XTZ`);
        }
        return;
    }

    if (approval.native === true || !approval.address || approval.address !== underlying.address) {
        throw new Error(`${asset} exact-transfer approval address mismatch`);
    }

    if (approval.tokenStandard === 'FA2') {
        if (approval.tokenId === undefined || approval.tokenId !== underlying.tokenId) {
            throw new Error(`${asset} exact-transfer approval token ID mismatch`);
        }
    } else if (approval.tokenId !== undefined || underlying.tokenId !== undefined) {
        throw new Error(`${asset} exact-transfer approval unexpectedly specifies a token ID`);
    }
}

async function unpauseMarkets(asset: AssetType, keystore: KeyStore, signer: Signer, protocolAddresses: ProtocolAddresses) {
    // New markets begin with mint, borrow, and redemption paused.  Explicitly
    // enable all three only after the market listing operation has completed.
    if(!Object.prototype.hasOwnProperty.call(protocolAddresses.fTokens, asset)){
        return
    }
    log.info(`setMintPaused: ${asset}`);
    const setMintPaused: Governance.TokenPausePair = {
        comptrollerAddress: protocolAddresses.comptroller,
        tokenState: {
            state: false,
            fTokenAddress: protocolAddresses.fTokens[asset]
        }
    };
    log.info(`${JSON.stringify(setMintPaused)}`);
    let head = await TezosNodeReader.getBlockHead(config.tezosNode)
    const setMintPausedOpId = await sendGovernanceOperation(
        Governance.SetMintPausedOperation(setMintPaused, protocolAddresses.governance),
        keystore,
        signer,
    );
    const conseilResult = await TezosNodeReader.awaitOperationConfirmation(config.tezosNode, head.header.level - 1, setMintPausedOpId, 6).then(res => { if (res['contents'][0]['metadata']['operation_result']['status'] === "applied") return res; else throw new Error("operation status not applied"); }).catch((error) => { console.log(error) });
    log.info(`setBorrowPaused: ${asset}`);
    const setBorrowPaused: Governance.TokenPausePair = {
        comptrollerAddress: protocolAddresses.comptroller,
        tokenState: {
            state: false,
            fTokenAddress: protocolAddresses.fTokens[asset]
        }
    };
    head = await TezosNodeReader.getBlockHead(config.tezosNode)
    const setBorrowPausedOpId = await sendGovernanceOperation(
        Governance.SetBorrowPausedOperation(setBorrowPaused, protocolAddresses.governance),
        keystore,
        signer,
    );
    await TezosNodeReader.awaitOperationConfirmation(config.tezosNode, head.header.level - 1, setBorrowPausedOpId, 6).then(res => { if (res['contents'][0]['metadata']['operation_result']['status'] === "applied") return res; else throw new Error("operation status not applied"); }).catch((error) => { console.log(error) });
    log.info(`setRedeemPaused: ${asset}`);
    const setRedeemPaused: Governance.TokenPausePair = {
        comptrollerAddress: protocolAddresses.comptroller,
        tokenState: {
            state: false,
            fTokenAddress: protocolAddresses.fTokens[asset]
        }
    };
    head = await TezosNodeReader.getBlockHead(config.tezosNode)
    const setRedeemPausedOpId = await sendGovernanceOperation(
        Governance.SetRedeemPausedOperation(setRedeemPaused, protocolAddresses.governance),
        keystore,
        signer,
    );
    await TezosNodeReader.awaitOperationConfirmation(config.tezosNode, head.header.level - 1, setRedeemPausedOpId, 6).then(res => { if (res['contents'][0]['metadata']['operation_result']['status'] === "applied") return res; else throw new Error("operation status not applied"); }).catch((error) => { console.log(error) });
}

async function sendGovernanceOperation(operation: any, keystore: KeyStore, signer: Signer): Promise<string> {
    await assertLegacyPostdeployNetwork(config.tezosNode);
    const nodeResult = await TezosNodeWriter.sendContractInvocationOperation(
        config.tezosNode,
        signer,
        keystore,
        operation.to,
        0,
        config.tx.fee,
        config.tx.freight,
        config.tx.gas,
        operation.parameter.entrypoint,
        JSON.stringify(operation.parameter.value),
        TezosParameterFormat.Micheline,
    );
    return TezosContractUtils.clearRPCOperationGroupHash(nodeResult.operationGroupID);
}

async function SetPrice(asset: AssetType, price: number, priceOracleAddress: string, server: string, signer: Signer, keystore: KeyStore, fee: number, gas: number = 200_000, freight: number = 20_000): Promise<string> {
    await assertLegacyPostdeployNetwork(server);
    const entrypoint = 'setPrice';
    const parameters = `{"prim": "Pair", "args": [{"string": "${asset}"}, {"int": "${price}"}]} `;
    const nodeResult = await TezosNodeWriter.sendContractInvocationOperation(server, signer, keystore, priceOracleAddress, 0, fee, freight, gas, entrypoint, parameters, TezosParameterFormat.Micheline);
    return TezosContractUtils.clearRPCOperationGroupHash(nodeResult.operationGroupID);
}
