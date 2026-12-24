/* eslint-disable no-unused-expressions */
/* eslint-disable no-undef */
/* eslint-disable no-shadow */
/* eslint-disable no-use-before-define */
import React, { useEffect, useRef, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';

import Grid from '@mui/material/Grid';
import Popover from '@mui/material/Popover';
import Button from '@mui/material/Button';
import Alert from '@mui/material/Alert';

import AppBar from '@mui/material/AppBar';
import useScrollTrigger from '@mui/material/useScrollTrigger';
import tezHeader from '../../assets/tezHeader.svg';
import CopyIcon from '../../assets/copyIcon.svg';
import DisconnectIcon from '../../assets/disconnectIcon.svg';
import ExchangeIcon from '../../assets/exchangeIcon.svg';

import {
    shorten, getWallet, deactivateAccount, retireWallet
} from '../../util';
import { hasSavedWallet, takePickerRequest, watchWalletReset } from '../../util/walletStorage';
import { disconnectWalletAction } from '../../reduxContent/addWallet/actions';

import { useStyles } from './style';

const Nav = () => {
    const classes = useStyles();
    const dispatch = useDispatch();
    const trigger = useScrollTrigger({ disableHysteresis: true, threshold: 0 });
    const [openPopover, setPopover] = useState(null);
    const [walletError, setWalletError] = useState('');
    const [busy, setBusy] = useState('');
    const [failed, setFailed] = useState(false);
    const pending = useRef(false);
    const { address: tezAccount } = useSelector((state) => state.addWallet.account);

    const walletAction = async (action) => {
        if (pending.current) {
            return;
        }
        pending.current = true;
        setWalletError('');
        setPopover(null);
        const reset = action !== 'connect' || hasSavedWallet();
        if (reset) {
            setBusy(action === 'disconnect' ? 'Disconnecting…' : 'Resetting Connection…');
            dispatch(disconnectWalletAction());
            try {
                await deactivateAccount(action !== 'disconnect');
                window.location.reload();
            } catch (error) {
                setFailed(true);
            }
            return;
        }
        setBusy('Connecting…');
        try {
            await getWallet();
        } catch (error) {
            // Beacon handles user cancellations in its own dialog.
            if (error?.errorType !== 'ABORTED_ERROR') {
                setWalletError(error?.message || 'Could not connect to the wallet.');
            }
        } finally {
            pending.current = false;
            setBusy('');
        }
    };

    const open = Boolean(openPopover);
    const id = open ? 'connected-wallet-popover' : undefined;

    useEffect(() => {
        setPopover(null);
    }, [tezAccount]);

    useEffect(() => {
        if (takePickerRequest() && !hasSavedWallet()) {
            walletAction('connect');
        }
        return watchWalletReset(() => {
            retireWallet();
            dispatch(disconnectWalletAction());
            window.location.reload();
        });
    }, []);

    return (
        <AppBar position="sticky" elevation={trigger ? 4 : 0}>
            <Grid container justify="center" alignItems="center" className={classes.navCon}>
                <Grid item xs={6} lg={6} className={classes.tezHeaderCon}>
                    <img src={tezHeader} alt="tezHeader" className={classes.tezHeader} />
                </Grid>
                <Grid item xs={6} lg={6} className={classes.addWalletCon}>
                    <Button
                        className={`${classes.wallet} ${tezAccount ? classes.connectedWallet : classes.defaultWallet}`}
                        onClick={(e) => {
                            tezAccount ? setPopover(e.currentTarget) : walletAction('connect');
                        }}
                        disabled={Boolean(busy)}
                        disableRipple
                    >
                        {busy || (tezAccount && shorten(6, 6, tezAccount)) || 'Connect Wallet'}
                    </Button>
                    {failed && <span role="alert">Allow site storage and reload TezFin to finish disconnecting.</span>}
                    <Popover
                        id={id}
                        open={open}
                        anchorEl={openPopover}
                        onClose={() => setPopover(null)}
                        anchorOrigin={{
                            vertical: 'bottom',
                            horizontal: 'left'
                        }}
                        className={classes.root}
                    >
                        <Button
                            onClick={() => navigator.clipboard.writeText(tezAccount)}
                            className={`${classes.popoverBtn} ${classes.copyText}`}
                            disableRipple
                        >
                            {tezAccount && shorten(10, 8, tezAccount)}{' '}
                            <img src={CopyIcon} alt="copy icon" className={classes.popoverImg} />
                        </Button>
                        <Button
                            onClick={() => walletAction('change')}
                            className={classes.popoverBtn}
                            disableRipple
                        >
                            <img src={ExchangeIcon} alt="change icon" className={classes.popoverImg} /> Change Wallet
                        </Button>
                        <Button
                            onClick={() => walletAction('disconnect')}
                            className={classes.popoverBtn}
                            disableRipple
                        >
                            <img src={DisconnectIcon} alt="disconnect icon" className={classes.popoverImg} /> Disconnect
                            Wallet
                        </Button>
                    </Popover>
                </Grid>
            </Grid>
            {walletError && <Alert severity="error" onClose={() => setWalletError('')}>{walletError}</Alert>}
        </AppBar>
    );
};

export default Nav;
