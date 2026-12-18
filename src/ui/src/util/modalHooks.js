/* eslint-disable import/prefer-default-export */
import BigNumber from 'bignumber.js';
import { decimals } from 'tezoslendingplatformjs';

import { useState, useEffect } from 'react';
import { useSelector } from 'react-redux';

import { decimalify } from './index';
import { isRecoveryMode } from '../components/Constants';

const toBigNumberInput = (value) => {
    if (value === '' || value === null || value === undefined) {
        return '0';
    }
    if (typeof value === 'object' && typeof value.toString === 'function') {
        return value.toString();
    }
    return value;
};

const bn = (value) => new BigNumber(toBigNumberInput(value));

/**
 * This function is used to ensure a user enters a valid amount to supply.
 *
 * @param tokenValue amount to be supplied.
 * @param limit Max amount a user is able to supply in a transaction.
 */
export const useSupplyErrorText = (tokenValue, limit, tokenDetails) => {
    const [text, setText] = useState('Supply');
    const [errorText, setErrorText] = useState('');
    const [disabled, setDisabled] = useState(false);

    useEffect(() => {
        if (!tokenDetails.isListed || tokenDetails.mintPaused) {
            setErrorText('Supplying is temporarily disabled for this market.');
            setDisabled(true);
        } else if (bn(tokenValue).decimalPlaces() > decimals[tokenDetails.title]) {
            setErrorText(`Use at most ${decimals[tokenDetails.title]} decimal places.`);
            setDisabled(true);
        } else if (tokenDetails.supplyCap !== undefined
            && bn(tokenValue).shiftedBy(decimals[tokenDetails.title]).plus(bn(tokenDetails.suppliedUnderlying)).gt(bn(tokenDetails.supplyCap))) {
            setErrorText('The amount exceeds the remaining market supply cap.');
            setDisabled(true);
        } else if (bn(tokenValue).gt(bn(limit))) {
            setText('Insufficient Funds');
            setErrorText('');
            setDisabled(true);
        } else {
            setText('Supply');
            setErrorText('');
            setDisabled(false);
        }
        return () => {
            setText('Supply');
            setDisabled(false);
        };
    }, [tokenValue, limit, tokenDetails]);

    return { text, errorText, disabled };
};

/**
 * This function is used to ensure a user enters a valid amount to borrow.
 *
 * @param tokenValue amount to be borrowed.
 * @param limit Max amount a user is able to borrow in a transaction.
 * @param tokenDetails Underlying asset data.
 */
export const useBorrowErrorText = (tokenValue, borrowLimit, tokenDetails) => {
    const [text, setText] = useState('Borrow');
    const [errorText, setErrorText] = useState('');
    const [disabled, setDisabled] = useState(false);

    const limit = tokenDetails.valuationAvailable === false ? 0 : Number(bn(borrowLimit)
        .dividedBy(bn(tokenDetails.usdPrice))
        .toFixed(decimals[tokenDetails.title]));

    const { allMarkets } = useSelector((state) => state.market);

    // Same underlying cash the table shows and CToken checks (CT_INSUFFICIENT_CASH); fToken supply minus debt mixes units.
    const market = allMarkets.find((x) => x.assetType === tokenDetails.assetType);
    const availableBorrowAmount = market
        ? bn(market.available).shiftedBy(-decimals[market.title]).toNumber()
        : 0;

    useEffect(() => {
        if (!tokenDetails.isListed || tokenDetails.borrowPaused) {
            setText('Borrow');
            setErrorText('Borrowing is temporarily disabled for this market.');
            setDisabled(true);
        } else if (tokenDetails.valuationAvailable === false) {
            setText('Borrow');
            setErrorText('Borrowing requires fresh prices for all configured markets.');
            setDisabled(true);
        } else if ((Number(tokenValue) > 0) && (Number(tokenValue) > availableBorrowAmount)) {
            setErrorText('You cannot borrow more than the amount available on the market.');
            setDisabled(true);
        } else if (bn(tokenValue).gt(bn(limit))) {
            setText('Insufficient Collateral');
            setErrorText('You must supply assets as collateral to increase your borrow limit.');
            setDisabled(true);
        } else {
            setText('Borrow');
            setErrorText('');
            setDisabled(false);
        }
        return () => {
            setText('Borrow');
            setErrorText('');
            setDisabled(false);
        };
    }, [tokenValue,
        limit,
        availableBorrowAmount,
        tokenDetails.isListed,
        tokenDetails.borrowPaused,
        tokenDetails.valuationAvailable]);

    return { text, errorText, disabled };
};

/**
 * This function is used to ensure a user enters a valid amount to redeem.
 *
 * @param tokenValue amount to be redeemed.
 * @param limit Max amount a user is able to redeem in a transaction.
 * @param tokenDetails Underlying asset data.
 */
export const useWithdrawErrorText = (tokenValue, limit, tokenDetails) => {
    const text = 'Withdraw';

    const { supplying, collateralized } = useSelector((state) => state.supplyComposition.supplyComposition);
    const { borrowing } = useSelector((state) => state.borrowComposition.borrowComposition);
    const { marketBalances } = useSelector((state) => state.addWallet.account);
    const addresses = useSelector((state) => state.nodes.protocolAddresses);
    const storage = useSelector((state) => state.market.markets[tokenDetails.assetType]?.storage);

    const tokenValueUsd = tokenValue
        ? bn(tokenValue).multipliedBy(bn(tokenDetails.usdPrice)).toNumber()
        : 0;
    let pendingSupplyingUsd = bn(supplying).minus(bn(tokenValueUsd)).toNumber();
    pendingSupplyingUsd = pendingSupplyingUsd > 0 ? pendingSupplyingUsd : 0;

    let pendingCollateralizedUsd = collateralized;
    if (tokenDetails.collateral) {
        pendingCollateralizedUsd = bn(collateralized).minus(bn(tokenValueUsd)).toNumber();
    }

    const pendingSupplyingUsdLimit = bn(pendingSupplyingUsd).multipliedBy(
        bn(tokenDetails.collateralFactor)
    ).toNumber();
    const pendingCollateralizedUsdLimit = bn(pendingCollateralizedUsd).multipliedBy(
        bn(tokenDetails.collateralFactor)
    ).toNumber();

    const block = (message) => ({ text, errorText: message, disabled: true });
    if (!tokenDetails.isListed || tokenDetails.redeemPaused) {
        return block('Withdrawals are temporarily disabled for this market.');
    }
    if (isRecoveryMode()) {
        // The Guard checks debt across all markets, even when the USD price is unavailable.
        const assets = Object.keys(addresses?.fTokens || {});
        if (!assets.length || assets.some((asset) => marketBalances?.[asset]?.loanBalanceUnderlying == null
            || marketBalances[asset].readFailed)
            || storage?.currentCash == null || storage.comptrollerAddress !== addresses.comptroller) {
            return block('Could not verify all markets. Refresh before withdrawing.');
        }
        if (assets.some((asset) => bn(marketBalances[asset].loanBalanceUnderlying).gt(0))) {
            return block('Repay all loans across all markets before withdrawing.');
        }
        const precision = decimals[tokenDetails.title];
        const cash = bn(storage.currentCash);
        if (bn(tokenDetails.balanceUnderlying).lt(1)) {
            return block('This balance is below the smallest transferable unit.');
        }
        if (cash.lte(0)) {
            return block('This pool has no funds available to withdraw right now.');
        }
        if (bn(tokenValue).shiftedBy(precision).gt(cash)) {
            return block(`Only ${decimalify(cash, precision, precision)} ${tokenDetails.title} is available in the pool. Enter a smaller amount.`);
        }
    } else if (tokenDetails.valuationAvailable === false) {
        if (tokenDetails.accountHasDebt !== false) {
            return block('Prices are unavailable. Only accounts with verified zero debt can withdraw without a liquidity update.');
        }
    } else if (borrowing > pendingSupplyingUsdLimit || (tokenDetails.collateral && borrowing > pendingCollateralizedUsdLimit)) {
        return block('You must repay your borrowed amounts before you can withdraw your funds.');
    }
    if (bn(tokenValue).gt(bn(limit))) {
        return block('You cannot withdraw an amount greater than the amount you supply.');
    }
    return { text, errorText: '', disabled: false };
};

/**
 * This function is used to ensure a user enters a valid amount to repay.
 *
 * @param tokenValue amount to be repaid.
 * @param limit Max amount a user is able to repay in a transaction.
 */
export const useRepayErrorText = (tokenValue, limit, tokenDetails) => {
    const [text, setText] = useState('Repay');
    const [errorText, setErrorText] = useState('');
    const [disabled, setDisabled] = useState(false);

    useEffect(() => {
        if (isRecoveryMode() && bn(tokenValue).gt(bn(limit))) {
            setErrorText('Enter an amount no greater than the outstanding loan.');
            setDisabled(true);
        } else if (bn(tokenValue).multipliedBy(bn(10).pow(bn(decimals[tokenDetails.title].toString()))).gt(bn(tokenDetails.walletBalance))) {
            setErrorText('Insufficient funds for repayment.');
            setDisabled(true);
        } else {
            setText('Repay');
            setErrorText('');
            setDisabled(false);
        }
    }, [tokenValue, limit, tokenDetails]);

    return { text, errorText, disabled };
};

/**
 * This function is used to ensure a user is allowed to disable a token.
 *
 * @param tokenDetails Underlying asset data.
 */
export const useDisableTokenErrorText = (tokenDetails) => {
    const text = 'Disable Token';
    const [errorText, setErrorText] = useState('');
    const [disabled, setDisabled] = useState(false);

    const { collateralized } = useSelector((state) => state.supplyComposition.supplyComposition);
    const { borrowing } = useSelector((state) => state.borrowComposition.borrowComposition);
    const { borrowedMarkets } = useSelector((state) => state.market);

    const tokenValueUsd = (tokenDetails.balanceUnderlying > 0)
        && bn(
            decimalify(tokenDetails.balanceUnderlying, decimals[tokenDetails.title], decimals[tokenDetails.title])
        ).multipliedBy(bn(tokenDetails.usdPrice)).toNumber();

    const pendingCollateralizedUsd = bn(collateralized).minus(bn(tokenValueUsd)).toNumber();
    const pendingCollateralizedUsdLimit = bn(pendingCollateralizedUsd).multipliedBy(
        bn(tokenDetails.collateralFactor)
    ).toNumber();

    let isBorrowed;
    useEffect(() => {
        borrowedMarkets.map((x) => {
            if (x.assetType === tokenDetails.assetType) {
                isBorrowed = true;
                setDisabled(true);
            }
            return isBorrowed;
        });
    }, [tokenDetails]);

    useEffect(() => {
        if (isBorrowed) {
            setErrorText('You cannot disable collateral on the same asset you borrowed. Please repay your balance first.');
            setDisabled(true);
        } else if (borrowing > pendingCollateralizedUsdLimit) {
            setErrorText('You cannot disable collateral if it causes your borrowed amount to go beyond the collateral ratio. Please repay some of your borrowed amount first.');
            setDisabled(true);
        } else {
            setErrorText('');
            setDisabled(false);
        }
        return () => {
            setErrorText('');
            setDisabled(false);
        };
    }, [tokenDetails]);

    return { text, errorText, disabled };
};
