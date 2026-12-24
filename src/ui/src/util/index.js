/* eslint-env browser */
import { TezosToolkit, OpKind } from '@taquito/taquito';
import { BeaconWallet } from '@taquito/beacon-wallet';
import { defaultEventCallbacks } from '@ecadlabs/beacon-dapp';
import BigNumber from 'bignumber.js';
import bigInt from 'big-integer';
import createWalletSession from './walletSession';
import {
    getNetworkConfig, getBeaconNetwork, assertConfiguredNetwork, isEtherlinkProfile
} from '../networkConfig';
import createWalletHandoff from './walletHandoff';
import { markWalletStorageStale, scheduleWalletReset } from './walletStorage';

const config = getNetworkConfig();

const Tezos = new TezosToolkit(config.infra.tezosNode);
const beaconNetwork = getBeaconNetwork(config);
const handoff = createWalletHandoff(navigator.userAgent, defaultEventCallbacks.OPERATION_REQUEST_SENT);
const projectId = process.env.REACT_APP_WALLETCONNECT_PROJECT_ID?.trim();
const wallet = new BeaconWallet({
    name: config.dappName,
    network: beaconNetwork,
    ...handoff.options,
    ...(projectId && { walletConnectOptions: { projectId } })
});
export const subscribeToHandoff = handoff.subscribe;
Tezos.setWalletProvider(wallet);
const walletSession = createWalletSession(wallet.client, beaconNetwork);
walletSession.subscribe(handoff.invalidate);
const preparedSessions = new WeakMap();
export const subscribeToWalletChanges = walletSession.subscribe;
export const captureWalletSession = walletSession.capture;
export const assertWalletSession = walletSession.assertCurrent;

// Taquito awaits parameter mapping and a head RPC read inside batch.send().
// Bind each batch to its own provider so the session is checked after those reads.
const createBatch = (operations, session) => {
    const provider = Object.create(wallet);
    provider.sendOperations = async (params) => {
        await assertConfiguredNetwork(config);
        await walletSession.assertCurrent(session);
        return handoff.send(wallet, session.address, params);
    };
    const toolkit = new TezosToolkit(config.infra.tezosNode);
    toolkit.setWalletProvider(provider);
    return toolkit.wallet.batch(operations.map((operation) => ({ ...operation, source: session.address })));
};

/**
 * This function is used to truncate a blockchain address for presentation by replacing the middle digits with an ellipsis.
 *
 * @param {number} first Number of characters to preserve at the front.
 * @param {number} last Number of characters to preserve at the end.
 * @param {string} str Address to format.
 * @returns
 */
export const shorten = (first, last, str) => `${str.substring(0, first)}...${str.substring(str.length - last)}`;

let disconnecting;
export const getWallet = async () => {
    if (isEtherlinkProfile(config.infra.network) && !walletSession.isClosed()) {
        await assertConfiguredNetwork(config);
    }
    // A disconnect can retire the client while the chain ID is being checked.
    if (walletSession.isClosed()) {
        throw new Error('Wallet disconnect is in progress.');
    }
    await wallet.requestPermissions();
    const { address } = await walletSession.capture();
    return { address };
};

export const retireWallet = walletSession.close;

// Give the SDK a chance to notify the peer, but an unreachable wallet must
// never keep this browser signed in. Local cleanup runs before the next boot.
const disconnectPeer = async () => {
    try {
        await wallet.disconnect();
    } finally {
        await wallet.client.removeAllAccounts();
    }
};

export const deactivateAccount = (openPicker = false) => {
    if (!disconnecting) {
        retireWallet();
        // Closing Safari while waiting for the peer must still sign this tab out.
        markWalletStorageStale();
        let timer;
        const timeout = new Promise((resolve) => { timer = setTimeout(resolve, 3000); });
        disconnecting = Promise.race([disconnectPeer().catch(() => undefined), timeout])
            .finally(() => clearTimeout(timer))
            .then(() => scheduleWalletReset(openPicker));
    }
    return disconnecting;
};

/**
 * This function checks if the user is already connected to a wallet.
 *
 * @returns address
 */
export const getActiveAccount = async () => {
    await assertConfiguredNetwork(config);
    return walletSession.getAddress();
};

/**
 * Estimates a batch of operations and returns the batch ready to send.
 *
 * @param operations List of TransferParams to estimate.
 *
 * @return batch operation ready to send.
 */
export const evaluateTransaction = async (operations, expectedAddress) => {
    try {
        const session = await walletSession.capture(expectedAddress);
        if (operations.some((operation) => operation.source !== undefined && operation.source !== session.address)) {
            throw new Error('Operation source does not match the connected Tezos wallet account. Rebuild the transaction for the current account.');
        }
        await assertConfiguredNetwork(config);
        // On previewnet estimation is unreliable — let the wallet estimate
        if (config.infra.network === 'tezosx-previewnet') {
            const batch = createBatch(operations.map((op) => ({ ...op, kind: OpKind.TRANSACTION })), session);
            preparedSessions.set(batch, session);
            return { opGroup: batch };
        }
        // estimate each operation to get gas/storage/fee limits
        const paramsWithKind = operations.map((op) => ({ ...op, source: session.address, kind: OpKind.TRANSACTION }));
        const estimates = await Tezos.estimate.batch(paramsWithKind);
        // apply estimates to operations
        const estimatedOps = operations.map((op, i) => ({
            ...op,
            kind: OpKind.TRANSACTION,
            gasLimit: estimates[i].gasLimit,
            storageLimit: estimates[i].storageLimit,
            fee: estimates[i].suggestedFeeMutez
        }));
        const batch = createBatch(estimatedOps, session);
        await walletSession.assertCurrent(session);
        preparedSessions.set(batch, session);
        return { opGroup: batch };
    } catch (error) {
        return { error };
    }
};

/**
 * Sends a prepared batch to the blockchain.
 *
 * @param batch Taquito wallet batch operation.
 *
 * @return operation response
 */
export const confirmTransaction = async (batch) => {
    try {
        const session = preparedSessions.get(batch);
        preparedSessions.delete(batch);
        await walletSession.assertCurrent(session);
        const op = await batch.send();
        return { response: op };
    } catch (error) {
        return { error };
    }
};

/**
 * Waits for operation confirmation on-chain.
 *
 * @param op Taquito batch wallet operation.
 *
 * @return operation response
 */
export const verifyTransaction = async (op) => {
    try {
        const confirm = await op.confirmation(1);
        if (isEtherlinkProfile(config.infra.network)) {
            if (!confirm?.completed) { throw new Error('The operation has not been confirmed on-chain.'); }
            const results = await op.operationResults();
            if (!Array.isArray(results) || results.length === 0) { throw new Error('Operation receipt is unavailable.'); }
            results.forEach((content) => {
                const result = content.metadata?.operation_result;
                const internal = content.metadata?.internal_operation_results || [];
                if (result?.status !== 'applied' || internal.some((entry) => entry.result?.status !== 'applied')) {
                    throw new Error(`Operation did not apply: ${JSON.stringify(content.metadata)}`);
                }
            });
        }
        return { confirm };
    } catch (error) {
        return { error };
    }
};

/**
 * This function that takes a number/string and the number of decimals and returns the decimal version of that number.
 *
 * @returns decimal version
 */
export const decimalify = (val, decimals, formatDecimals = 4) => {
    if (!val) {
        return val;
    }

    return new BigNumber(val.toString())
        .div(new BigNumber(10).pow(new BigNumber(decimals.toString())))
        .toFixed(formatDecimals);
};

/**
 * This function that takes a decimal number/string and the number of decimals and returns the non decimal version of that number as string type.
 *
 * @returns decimal version
 */
export const undecimalify = (val, decimals) => {
    if (!val) {
        return val;
    }

    return new BigNumber(val.toString())
        .multipliedBy(new BigNumber(10).pow(new BigNumber(decimals.toString())))
        .toFixed(0);
};

/**
 * Format token data for display in the market table.
 */
export function formatTokenData(data) {
    const filtered = data.filter((i) => bigInt(i.balanceUnderlying).gt(0));
    return filtered;
}

/**
 * This function converts a number to string and truncates it to two decimals without rounding it.
 * @param num number to truncate.
 *
 * @return truncated value.
 */
export const truncateNum = (num) => num.toString().match(/^-?\d+(?:\.\d{0,2})?/);

/**
 * This function rounds a value to a specified number of decimals.
 * @param num number to truncate.
 * @param decimals decimal places to round.
 *
 * @return formatted value.
 */
export const roundValue = (num, decimals = 2) => BigNumber(num).toFixed(decimals);

/**
 * This function abbreviates a number and returns it as a string with it's suffix.
 * @param  num number to be abbreviated.
 * @param  formatDecimals number to decimal points.
 * @returns abbreviated number in string format.
 */
// eslint-disable-next-line default-param-last
export const nFormatter = (num, formatDecimals = 4) => {
    const suffix = [
        { value: 1, symbol: '' }, { value: 1e3, symbol: 'k' }, { value: 1e6, symbol: 'M' }, { value: 1e9, symbol: 'B' }
    ];
    let i;
    // eslint-disable-next-line no-plusplus
    for (i = suffix.length - 1; i > 0; i--) {
        if (num >= suffix[i].value) {
            break;
        }
    }

    let formattedNum = new BigNumber(num).dividedBy(suffix[i].value).toFixed();
    if (formattedNum % 1 !== 0) {
        formattedNum = +formattedNum.slice(0, formattedNum.toString().indexOf('.') + (formatDecimals + 1));
    }
    return (
        BigNumber(formattedNum)
            .toString()
            .match(/^-?\d+(?:\.\d{0,2})?/) + suffix[i].symbol
    );
};

export const getExplorerLink = () => {
    if (config.explorer) {
        return config.explorer;
    }
    switch (config.infra.network) {
    case 'mainnet':
        return 'https://tzkt.io';
    case 'shadownet':
        return 'https://shadownet.tzkt.io';
    case 'tezosx-previewnet':
        return 'https://previewnet.tezosx.tzkt.io';
    default:
        throw new Error(`No explorer configured for network: ${config.infra.network}`);
    }
};
