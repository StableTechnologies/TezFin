// Beacon's transport can return before WalletConnect finishes checking a session.
// Leave Safari in the foreground. Only the user can switch apps for an operation.
export default function createWalletHandoff(userAgent, defaultSent) {
    const manual = /iPhone|iPod/i.test(userAgent);
    const listeners = new Set();
    let active;
    let state = null;

    const update = (next) => {
        state = next;
        listeners.forEach((listener) => listener(next));
    };

    const ready = (request) => {
        clearTimeout(request.timer);
        update('ready');
        request.timer = setTimeout(() => {
            if (active === request && !request.invalid) {
                update('check');
            }
        }, 30000);
    };

    // Only replace Beacon's early Open button for a recognized Kukai request.
    // Transport dispatch alone does not establish wallet receipt.
    const dispatched = (event) => {
        if (!active || event.transport !== 'walletconnect'
            || event.walletInfo?.type !== 'mobile' || event.walletInfo.deeplink !== 'kukai://') {
            return defaultSent(event);
        }
        const request = active;
        if (request.invalid || request.kukai) {
            return undefined;
        }
        request.kukai = true;
        if (request.sent) {
            ready(request);
        } else {
            update('preparing');
            // If the session was restored lazily, the optional send event may be
            // unavailable. Offer a manual check without claiming delivery.
            request.timer = setTimeout(() => {
                if (active === request && !request.invalid && !request.sent) {
                    update('check');
                }
            }, 8000);
        }
        return undefined;
    };

    return {
        options: manual ? {
            enableAppSwitching: false,
            eventHandlers: { OPERATION_REQUEST_SENT: { handler: dispatched } }
        } : {},
        subscribe(listener) {
            listeners.add(listener);
            listener(state);
            return () => listeners.delete(listener);
        },
        invalidate() {
            if (active) {
                active.invalid = true;
                clearTimeout(active.timer);
                update('changed');
            }
        },
        async send(wallet, address, params) {
            if (!manual) { return wallet.sendOperations(params); }
            if (active) { throw new Error('An operation is already awaiting wallet approval.'); }

            // Beacon 4.9 exposes the signing client through its transport. This
            // observer never publishes a request or changes the session.
            const transport = wallet.client.walletConnectTransport?.client;
            const signer = transport?.signClient;
            const topic = transport?.session?.topic;
            const request = {};
            const sent = (event) => {
                if (active !== request || request.invalid || request.sent || !topic || event.topic !== topic
                    || event.request?.method !== 'tezos_send' || event.request.params?.account !== address) {
                    return;
                }
                request.sent = true;
                if (request.kukai) { ready(request); }
            };
            active = request;
            try {
                if (topic) { signer?.on?.('session_request_sent', sent); }
                return await wallet.sendOperations(params);
            } finally {
                clearTimeout(request.timer);
                if (topic) { signer?.off?.('session_request_sent', sent); }
                active = null;
                update(null);
            }
        }
    };
}
