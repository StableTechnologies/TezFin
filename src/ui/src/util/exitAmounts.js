import BigNumber from 'bignumber.js';

// Amounts and pool cash are integer base units. Never round a claim up.
const deposit = (token) => new BigNumber(token.balanceUnderlying.toString()).integerValue(BigNumber.ROUND_DOWN);
export const limitedByCash = (token) => deposit(token).gt(token.poolCash);
export const withdrawalLimit = (token) => BigNumber.minimum(deposit(token), token.poolCash);

export const withdrawalRequest = (amount, token) => {
    const units = new BigNumber(amount);
    if (!units.isInteger() || !units.gt(0) || !units.lte(withdrawalLimit(token))) return null;
    // A full exit burns all shares. A liquidity-limited exit must only request the displayed amount.
    if (units.eq(deposit(token)) && token.shares && new BigNumber(token.shares).gt(0)) {
        return { amount: token.shares, amountInUnderlying: false };
    }
    return { amount: units.toFixed(0), amountInUnderlying: true };
};

// Allow for interest while the wallet is open. The pool takes only the debt
// at inclusion. XTZ excess is refunded and token allowances are cleared.
export const repaymentLimit = (token) => {
    const due = new BigNumber(token.outstandingLoan?.toString() || 0);
    const rate = new BigNumber(token.maxBlockRate || 0).shiftedBy(-18);
    const extra = due.plus(1).times(rate).times(120).integerValue(BigNumber.ROUND_CEIL);
    if (!due.gt(0) || !extra.gt(0) || extra.gt(due.times('0.0001').plus(1))) return due;
    return BigNumber.maximum(due, BigNumber.minimum(due.plus(extra), token.walletBalance || 0));
};

export const repaymentError = (text, token, precision) => {
    if (!text) return '';
    const amount = new BigNumber(text).shiftedBy(precision);
    if (!amount.isInteger() || !amount.gt(0)) return 'Enter a valid amount.';
    if (!amount.lte(token.outstandingLoan?.toString()) && !amount.eq(repaymentLimit(token))) {
        return 'This exceeds your outstanding loan.';
    }
    if (!amount.lte(token.walletBalance)) return 'Insufficient funds for repayment.';
    return '';
};
