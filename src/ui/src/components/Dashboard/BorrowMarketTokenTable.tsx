/* eslint-disable no-nested-ternary */
/* eslint-disable import/extensions */
/* eslint-disable import/no-unresolved */
// eslint-disable-next-line no-use-before-define
import React, { useState } from 'react';
import { useSelector } from 'react-redux';

import { AssetType, decimals } from 'tezoslendingplatformjs';
import BigNumber from 'bignumber.js';

import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import { Button, Typography } from '@mui/material';

import {
    decimalify, getExplorerLink, nFormatter, roundValue
} from '../../util';

import AllMarketModal from '../AllMarketModal';
import TableSkeleton from '../Skeleton';

import { useStyles } from './style';
import { getAddresses, isRecoveryMode, isDeploymentConfigured } from '../Constants';

const BorrowMarketTokenTable = (props) => {
    const classes = useStyles();
    const { tableData } = props;
    const { address } = useSelector((state: any) => state.addWallet.account);
    const recoveryMode = isRecoveryMode();

    const [tokenDetails, setTokenDetails] = useState();
    const [openMktModal, setMktModal] = useState(false);

    const closeModal = () => {
        setMktModal(false);
    };

    const handleClickDetails = (asset: AssetType) => {
        const addresses = getAddresses();
        if (!addresses) {
            throw new Error('L2 market contract addresses are not configured.');
        }
        const fTokenAddress = addresses.fTokens[asset];
        const tzktUrl = `${getExplorerLink()}/${fTokenAddress}/operations`;
        window.open(tzktUrl, '_blank');
    };

    const handleClickMktModal = (item) => {
        setTokenDetails(item);
        setMktModal(true);
    };

    const formatBorrowRate = (borrowRate) => {
        if (borrowRate <= 0) {
            return '0';
        }
        return new BigNumber(borrowRate).gt(new BigNumber(10000000000000000))
            ? roundValue(decimalify(borrowRate, 18))
            : '<0.01';
    };

    return (
        <TableContainer className={`${classes.root} ${classes.tableCon}`}>
            {tokenDetails && (
                <AllMarketModal open={openMktModal} close={closeModal} tokenDetails={tokenDetails} tab="two" />
            )}
            <Table>
                <TableHead>
                    <TableRow>
                        <TableCell className={classes.stickyCellLeft}>
                            Token
                        </TableCell>
                        <TableCell align="center"> Available </TableCell>
                        <TableCell align="center"> Borrow APY </TableCell>
                        <TableCell align="center" className={`${classes.stickyCellRight} ${classes.borrowCellHeader}`}> </TableCell>
                        <TableCell align="center" className={classes.fifthCell}> </TableCell>
                    </TableRow>
                </TableHead>
                <TableBody>
                    {!isDeploymentConfigured() && (
                        <TableRow><TableCell colSpan={5}>Market data is not available until L2 contracts are configured.</TableCell></TableRow>
                    )}
                    {tableData?.map((data) => (
                        <React.Fragment key={data.title}>
                            {(address && data.walletBalance) || (!address && data.marketSize) ? (
                                <TableRow key={data.title}>
                                    <TableCell className={`${classes.firstCell} ${classes.stickyCellLeft} ${classes.stickyCellHover}`}>
                                        <div className={classes.token}>
                                            <img
                                                src={data.logo}
                                                alt={`${data.title}-Icon`}
                                                className={classes.img}
                                            />

                                            <div className={classes.tokenTitle}>
                                                <Typography className={classes.tokenName}> {data.name} </Typography>
                                                <Typography className={classes.faintFont}>
                                                    {' '}
                                                    {data.title}{' '}
                                                </Typography>
                                            </div>
                                        </div>
                                    </TableCell>
                                    <TableCell align="center">
                                        {recoveryMode ? (
                                            <span className={classes.faintFont}>Unavailable</span>
                                        ) : <><span className={classes.clearFont}>
                                            {data.marketSize > 0
                                                ? decimalify(
                                                    data.available.toString(),
                                                    decimals[data.title],
                                                    decimals[data.title]
                                                ) < 0.01
                                                    ? '>0.00'
                                                    : nFormatter(
                                                        decimalify(
                                                            data.available.toString(),
                                                            decimals[data.title],
                                                            decimals[data.title]
                                                        )
                                                    )
                                                : '0'}{' '}
                                            {data.title}
                                        </span>{' '}
                                        <br />
                                        <span className={classes.faintFont}>
                                            {data.priceAvailable === false ? 'Unavailable' : <>{'$'}{data.marketSize > 0
                                                ? nFormatter(
                                                    decimalify(
                                                        (
                                                            data.available
                                                              * data.usdPrice
                                                        ).toString(),
                                                        decimals[data.title],
                                                        decimals[data.title]
                                                    )
                                                )
                                                : '0.00'}</>}
                                        </span></>}
                                    </TableCell>
                                    <TableCell align="center" className={classes.clearFont}>
                                        <span>
                                            {formatBorrowRate(data.borrowRate)}
                                            %
                                        </span>
                                    </TableCell>
                                    <TableCell className={`${classes.stickyCellRight} ${classes.borrowCell} ${classes.stickyCellHover}`}>
                                        <Button
                                            variant="contained"
                                            size="medium"
                                            className={classes.borrowButton}
                                            onClick={() => handleClickMktModal(data)}
                                            disabled={!data.isListed || data.borrowPaused || data.valuationAvailable === false}
                                            title={
                                                !data.isListed || data.borrowPaused || data.valuationAvailable === false
                                                    ? 'Borrowing is temporarily disabled for this market.'
                                                    : undefined
                                            }
                                            sx={{ textTransform: 'capitalize' }}
                                        >
                                            Borrow
                                        </Button>
                                    </TableCell>
                                    <TableCell className={classes.fifthCell}>
                                        <Button
                                            variant="contained"
                                            size="medium"
                                            className={classes.detailsButton}
                                            onClick={() => handleClickDetails(data.assetType)}
                                            sx={{ textTransform: 'capitalize' }}
                                        >
                                            Details
                                        </Button>
                                    </TableCell>
                                </TableRow>
                            ) : (
                                <TableSkeleton index={data.title} cell={4} />
                            )}
                        </React.Fragment>
                    ))}
                </TableBody>
            </Table>
        </TableContainer>
    );
};

export default BorrowMarketTokenTable;
