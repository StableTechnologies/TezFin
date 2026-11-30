/* eslint-disable no-unused-expressions */
/* eslint-disable no-undef */
/* eslint-disable no-shadow */
/* eslint-disable no-use-before-define */
import React, { useEffect, useState } from 'react';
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

import { shorten, getWallet, deactivateAccount } from '../../util';
import { disconnectWalletAction } from '../../reduxContent/addWallet/actions';

import { useStyles } from './style';

const Nav = () => {
    const classes = useStyles();
    const dispatch = useDispatch();
    const trigger = useScrollTrigger({ disableHysteresis: true, threshold: 0 });
    const [tezAccount, setTezAccount] = useState('');
    const [openPopover, setPopover] = useState(null);
    const [walletError, setWalletError] = useState('');

    const { address } = useSelector((state) => state.addWallet.account);

    const addWallet = async () => {
        setWalletError('');
        try {
            await getWallet();
        } catch (error) {
            setWalletError(error.message);
        }
    };

    const disconnectWallet = async () => {
        setPopover(null);
        await deactivateAccount();
        dispatch(disconnectWalletAction());
    };

    const open = Boolean(openPopover);
    const id = open ? 'connected-wallet-popover' : undefined;

    useEffect(() => {
        setTezAccount(address);
        setPopover(null);
    }, [address]);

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
                            tezAccount ? setPopover(e.currentTarget) : addWallet();
                        }}
                        disableRipple
                    >
                        {(tezAccount && shorten(6, 6, tezAccount)) || 'Connect Wallet'}
                    </Button>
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
                            onClick={() => {
                                addWallet();
                                setPopover(null);
                            }}
                            className={classes.popoverBtn}
                            disableRipple
                        >
                            <img src={ExchangeIcon} alt="change icon" className={classes.popoverImg} /> Change Wallet
                        </Button>
                        <Button
                            onClick={() => {
                                disconnectWallet();
                                setPopover(null);
                            }}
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
