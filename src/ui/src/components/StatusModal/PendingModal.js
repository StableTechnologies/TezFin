// eslint-disable-next-line no-use-before-define
import React, { useEffect, useState } from 'react';

import IconButton from '@mui/material/IconButton';
import Button from '@mui/material/Button';

import StatusModal from './index';

import confirmGif from '../../assets/confirm.gif';
import CopyIcon from '../../assets/copyIcon.svg';

import useStyles from './style';
import { shorten, getExplorerLink, subscribeToHandoff } from '../../util';

const PendingModal = (props) => {
    const classes = useStyles();
    const { token, tokenText, response } = props;

    const transactionHash = response?.opHash;
    const [handoff, setHandoff] = useState(null);

    useEffect(() => {
        if (props.open && !response) { return subscribeToHandoff(setHandoff); }
        setHandoff(null);
        return undefined;
    }, [props.open, response]);

    if (handoff && !response) {
        const messages = {
            preparing: 'Keep this tab open while WalletConnect prepares the request.',
            ready: 'Open Kukai to review the request. Return here after you confirm.',
            check: 'No prompt? Check your wallet activity. If no request is pending or completed, reload this tab and reconnect Kukai before retrying.',
            changed: 'Your wallet connection changed. Check your original wallet for a pending request before retrying.'
        };
        const canOpen = handoff === 'ready' || handoff === 'check';
        return (
            <StatusModal
                {...props}
                gifSrc={confirmGif}
                title={canOpen ? 'Review in Kukai' : 'Waiting for Wallet'}
                tokenText={<span role="status">{messages[handoff]}</span>}
                button={canOpen && (
                    <Button component="a" href="kukai://" variant="contained" className={classes.openWallet}>
                        Open Kukai
                    </Button>
                )}
            />
        );
    }

    return (
        <StatusModal
            {...props}
            closBtn={response && true}
            title={response ? 'Transaction In-Progress' : 'Confirm Transaction'}
            gifSrc={confirmGif}
            tokenText={response
                ? <>
                    Operation hash: {' '}
                    <a
                        href={
                            `${getExplorerLink()}/${transactionHash}`
                        }
                        target="_blank"
                        rel="noopener"
                        className={classes.hashLink}
                    >
                        {shorten(6, 6, transactionHash)}
                    </a>
                    <IconButton aria-label="copy"
                        // eslint-disable-next-line no-undef
                        onClick={() => navigator.clipboard.writeText(transactionHash)}
                        className={classes.copyBtn}
                        disableRipple
                    >
                        <img src={CopyIcon} alt="copy-icon" />
                    </IconButton>
                </>
                : <>
                    {(tokenText === 'withdraw') && `To withdraw ${token}, please confirm the transaction in your wallet.`}
                    {(tokenText === 'supply') && `To supply ${token} token, please confirm the transaction in your wallet.`}
                    {(tokenText === 'borrow') && `To borrow ${token}, please confirm the transaction in your wallet.`}
                    {(tokenText === 'repay') && `To repay ${token} loan, please confirm the transaction in your wallet.`}
                    {(tokenText === 'collateral') && `To enable ꜰ${token} as collateral, please confirm the transaction in your wallet.`}
                    {(tokenText === 'disable') && `To disable ꜰ${token} as collateral, please confirm the transaction in your wallet.`}
                </>
            }
        />
    );
};

export default PendingModal;
