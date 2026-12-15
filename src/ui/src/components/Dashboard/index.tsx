/* eslint-disable import/extensions */
/* eslint-disable import/no-unresolved */
// eslint-disable-next-line no-use-before-define
import React, { useEffect } from 'react';
import { useDispatch, useSelector } from 'react-redux';

import Grid from '@mui/material/Grid';
import { Typography } from '@mui/material';

import BorrowedTokenTable from './BorrowedTokenTable';
import SuppliedTokenTable from './SuppliedTokenTable';
import BorrowMarketTokenTable from './BorrowMarketTokenTable';
import SupplyMarketTokenTable from './SupplyMarketTokenTable';

import { allMarketAction } from '../../reduxContent/market/actions';
import { isRecoveryMode } from '../Constants';

import { useStyles } from './style';

const Dashboard = () => {
    const classes: any = useStyles();
    const dispatch = useDispatch();

    const { account } = useSelector((state: any) => state.addWallet);
    const { markets } = useSelector((state: any) => state.market);
    const { suppliedMarkets, borrowedMarkets, allMarkets } = useSelector((state: any) => state.market);

    useEffect(() => {
        if (!markets) {
            return;
        }
        dispatch(allMarketAction(account, markets));
    }, [dispatch, account, markets]);

    return (
        <Grid container className={classes.dashboard}>
            {isRecoveryMode() && (
                <Grid item xs={12}>
                    <Typography variant="body2" sx={{ mt: 2, lineHeight: 1.6 }}>
                        <strong>Repayments and Withdrawals Only</strong><br />
                        Repay all loans before withdrawing. If a pool has limited funds, enter a smaller amount.
                        Each pool can process one withdrawal per block. If another withdrawal goes first, refresh and try again.
                    </Typography>
                </Grid>
            )}
            <Grid item xs={12} md={6} className={classes.supplyTablePadding}>
                <Typography className={classes.tableTitle}> Supplying </Typography>
                <SuppliedTokenTable tableData={suppliedMarkets} />
            </Grid>
            <Grid item xs={12} md={6} sx={{ margin: { xs: 0 } }} className={classes.borrowTablePadding}>
                <Typography className={classes.tableTitle}> Borrowing </Typography>
                <BorrowedTokenTable tableData={borrowedMarkets} />
            </Grid>
            <Grid item xs={12} md={6} className={classes.supplyTablePadding}>
                <Typography noWrap={false} className={classes.tableTitle}> Assets to Supply </Typography>
                <SupplyMarketTokenTable tableData={allMarkets} />
            </Grid>
            <Grid item xs={12} md={6} sx={{ margin: { xs: 0 } }} className={classes.borrowTablePadding}>
                <Typography noWrap={false} className={classes.tableTitle}>Assets to Borrow</Typography>
                <BorrowMarketTokenTable tableData={allMarkets} />
            </Grid>
        </Grid>
    );
};

export default Dashboard;
