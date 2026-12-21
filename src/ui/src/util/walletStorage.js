/* eslint-env browser */
import { StorageKey } from '@ecadlabs/beacon-types';

const STORAGE_REVISION_KEY = 'tezfin:wallet-storage-revision';
const STORAGE_REVISION = '1';
const RESET_KEY = 'tezfin:wallet-reset';
const PICKER_KEY = 'tezfin:open-wallet-picker';
const WALLET_DATABASES = ['beacon', 'WALLET_CONNECT_V2_INDEXED_DB'];
const deleteWalletDatabase = (name) => new Promise((resolve, reject) => {
    const request = window.indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Close other TezFin tabs before refreshing your connection.'));
});
let preparation;

// Clear SDK storage on the next page, before Beacon opens any databases.
// Unloading also retires the singleton and releases this page's database handles.
export function markWalletStorageStale() {
    window.localStorage.removeItem(STORAGE_REVISION_KEY);
}

export function scheduleWalletReset(openPicker = false) {
    const token = String(Date.now());
    markWalletStorageStale();
    window.localStorage.setItem(RESET_KEY, token);
    if (openPicker) {
        window.sessionStorage.setItem(PICKER_KEY, token);
    } else {
        window.sessionStorage.removeItem(PICKER_KEY);
    }
}

export function takePickerRequest() {
    const token = window.sessionStorage.getItem(PICKER_KEY);
    window.sessionStorage.removeItem(PICKER_KEY);
    return Boolean(token && token === window.localStorage.getItem(RESET_KEY));
}

const pairingKeys = [
    StorageKey.ACTIVE_ACCOUNT,
    StorageKey.LAST_SELECTED_WALLET,
    StorageKey.ACCOUNTS,
    StorageKey.TRANSPORT_WALLETCONNECT_PEERS_DAPP,
    StorageKey.TRANSPORT_POSTMESSAGE_PEERS_DAPP,
    StorageKey.TRANSPORT_P2P_PEERS_DAPP,
    StorageKey.WC_2_CLIENT_SESSION,
    StorageKey.WC_2_CORE_PAIRING
];

export function hasSavedWallet() {
    return pairingKeys.some((key) => {
        const value = window.localStorage.getItem(key);
        return value && !/^(null|undefined|\[\]|\{\}|"")$/.test(value);
    });
}

export function watchWalletReset(onReset) {
    const initial = window.localStorage.getItem(RESET_KEY);
    const check = () => {
        if (window.localStorage.getItem(RESET_KEY) !== initial) {
            onReset();
        }
    };
    const storage = (event) => {
        if (event.key === RESET_KEY) {
            check();
        }
    };
    window.addEventListener('storage', storage);
    window.addEventListener('pageshow', check);
    return () => {
        window.removeEventListener('storage', storage);
        window.removeEventListener('pageshow', check);
    };
}

/** Complete the wallet storage transition before loading any wallet provider. */
export function prepareWalletStorage() {
    if (preparation) {
        return preparation;
    }
    const prepare = async () => {
        const storage = window.localStorage;
        if (storage.getItem(STORAGE_REVISION_KEY) === STORAGE_REVISION) {
            return;
        }
        if (!navigator.locks) {
            throw new Error('Please open TezFin in an updated browser to reconnect.');
        }
        // Keep the database and localStorage transition serialized across tabs.
        await navigator.locks.request('tezfin-wallet-storage', async () => {
            if (storage.getItem(STORAGE_REVISION_KEY) === STORAGE_REVISION) {
                return;
            }
            for (let index = 0; index < WALLET_DATABASES.length; index += 1) {
                // Finish each SDK database before clearing state or recording completion.
                // eslint-disable-next-line no-await-in-loop
                await deleteWalletDatabase(WALLET_DATABASES[index]);
            }
            const keys = new Set([...Object.values(StorageKey), 'WALLETCONNECT_DEEPLINK_CHOICE']);
            for (let index = 0; index < storage.length; index += 1) {
                const key = storage.key(index);
                if (key?.startsWith('wc@2:')) {
                    keys.add(key);
                }
            }
            keys.forEach((key) => storage.removeItem(key));
            storage.setItem(STORAGE_REVISION_KEY, STORAGE_REVISION);
        });
    };
    preparation = prepare().catch((error) => {
        preparation = undefined;
        throw error;
    });
    return preparation;
}
