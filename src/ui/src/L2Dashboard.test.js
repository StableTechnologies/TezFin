import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { createStore, applyMiddleware } from 'redux';
import thunk from 'redux-thunk';
import BigNumber from 'bignumber.js';
import bigInt from 'big-integer';
import { createTheme, ThemeProvider } from '@mui/material/styles';
import { Comptroller, TezosLendingPlatform } from 'tezoslendingplatformjs';
import rootReducer from './reduxContent';
import { getActiveAccount, getWallet, subscribeToWalletChanges } from './util';

jest.mock('./util', () => ({
    getActiveAccount: jest.fn(async () => undefined),
    subscribeToWalletChanges: jest.fn(() => () => {}),
    getWallet: jest.fn(),
    deactivateAccount: jest.fn(),
    formatTokenData: (data) => (data || []).filter((token) => Number(token.balanceUnderlying || 0) > 0),
    decimalify: (value, decimals = 6) => new (require('bignumber.js'))(value || 0).shiftedBy(-decimals).toFixed(),
    undecimalify: (value, decimals = 6) => new (require('bignumber.js'))(value || 0).shiftedBy(decimals).toFixed(0),
    nFormatter: (value) => String(value),
    roundValue: (value) => String(value)
}));
jest.mock('./components/Footer', () => () => null);

const originalEnvironment = process.env.REACT_APP_ENV;
process.env.REACT_APP_ENV = 'etherlink-shadownet';
const App = require('./App').default;
const { getAddresses, tokens } = require('./components/Constants');
const theme = createTheme();
let store;

const marketsFixture = (paused, unavailable) => {
    const addresses = getAddresses();
    const zero = bigInt(0);
    const scale = bigInt('1000000000000000000');
    return Object.fromEntries(['XTZ', 'USDT'].map((asset) => [asset, {
        address: addresses.fTokens[asset],
        asset: { underlying: addresses.underlying[asset] },
        currentPrice: unavailable && asset === 'XTZ' ? null : bigInt(asset === 'XTZ' ? 3000000 : 1000000),
        priceError: unavailable && asset === 'XTZ' ? 'PYTH_PRICE_NOT_FOUND' : undefined,
        supply: { totalAmount: zero, rate: zero },
        borrow: { totalAmount: zero, rate: zero, rateFn: () => zero },
        available: new BigNumber(0),
        cash: zero,
        cashUsd: unavailable && asset === 'XTZ' ? null : zero,
        collateralFactor: asset === 'XTZ' ? '400000000000000000' : '0',
        supplyCap: bigInt(100000000),
        isListed: true,
        mintPaused: paused,
        borrowPaused: paused || asset === 'XTZ',
        redeemPaused: paused,
        storage: {
            expScale: scale, initialExchangeRateMantissa: scale, currentCash: zero,
            totalReserves: zero, supply: { totalSupply: zero }, borrow: { totalBorrows: zero }
        }
    }]));
};

beforeEach(() => {
    store = createStore(rootReducer, applyMiddleware(thunk));
    getActiveAccount.mockResolvedValue(undefined);
    subscribeToWalletChanges.mockReturnValue(() => {});
    jest.spyOn(Comptroller, 'GetStorage').mockResolvedValue({});
    jest.spyOn(TezosLendingPlatform, 'GetMarkets').mockResolvedValue(marketsFixture(true, true));
    jest.spyOn(TezosLendingPlatform, 'GetAccount').mockResolvedValue({});
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => {
    if (originalEnvironment === undefined) delete process.env.REACT_APP_ENV;
    else process.env.REACT_APP_ENV = originalEnvironment;
});

const renderDashboard = () => {
    window.history.replaceState({}, '', '/dashboard');
    render(
        <Provider store={store}>
            <ThemeProvider theme={theme}>
                <App />
            </ThemeProvider>
        </Provider>
    );
};

test('configured L2 preserves the dashboard, uses only its two markets and respects on-chain pauses', async () => {
    renderDashboard();
    expect(screen.getByText('Supply Composition')).toBeInTheDocument();
    expect(screen.getAllByText('Borrow Limit').length).toBeGreaterThan(0);
    for (const title of ['Supplying', 'Borrowing', 'Assets to Supply', 'Assets to Borrow']) {
        expect(screen.getAllByText(title).length).toBeGreaterThan(0);
    }
    expect(screen.getAllByRole('table')).toHaveLength(4);
    expect(screen.getByRole('button', { name: 'Connect Wallet' })).toBeInTheDocument();
    const supply = await screen.findAllByRole('button', { name: 'Supply' });
    const borrow = screen.getAllByRole('button', { name: 'Borrow' });
    expect(supply).toHaveLength(2);
    expect(borrow).toHaveLength(2);
    [...supply, ...borrow].forEach((button) => expect(button).toBeDisabled());
    expect(screen.getAllByText('Unavailable').length).toBeGreaterThan(0);
    expect(screen.queryByText(/price unavailable/i)).not.toBeInTheDocument();
    expect(screen.queryByText('PYTH_PRICE_NOT_FOUND')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Refresh balances' })).not.toBeInTheDocument();
    expect(screen.queryByText('USD Tez')).not.toBeInTheDocument();
    expect(screen.queryByText(/NaN|Infinity/)).not.toBeInTheDocument();
    expect(screen.queryByText(/no Tezos L1 addresses are used/)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Network: Etherlink/)).not.toBeInTheDocument();
    await waitFor(() => expect(getActiveAccount).toHaveBeenCalled());
    expect(tokens.map((token) => token.assetType)).toEqual(['XTZ', 'USDT']);
    expect(Comptroller.GetStorage).toHaveBeenCalledWith(getAddresses().comptroller, getAddresses(), expect.any(String));
    expect(TezosLendingPlatform.GetAccount).not.toHaveBeenCalled();
    getWallet.mockRejectedValueOnce(new Error('Wrong Michelson network'));
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }));
    expect(await screen.findByText('Wrong Michelson network')).toBeInTheDocument();
});

test('unpriced markets retain native supply but block borrowing', async () => {
    TezosLendingPlatform.GetMarkets.mockResolvedValue(marketsFixture(false, true));
    renderDashboard();
    const supply = await screen.findAllByRole('button', { name: 'Supply' });
    supply.forEach((button) => expect(button).toBeEnabled());
    screen.getAllByRole('button', { name: 'Borrow' }).forEach((button) => expect(button).toBeDisabled());
});

test('supply modal opens when unpriced compositions are null after a position exists', async () => {
    TezosLendingPlatform.GetMarkets.mockResolvedValue(marketsFixture(false, true));
    renderDashboard();
    const [supply] = await screen.findAllByRole('button', { name: 'Supply' });
    store.dispatch({
        type: 'GET_SUPPLY_COMPOSITION_DATA',
        payload: {
            assets: [], supplying: null, collateralized: null, totalCollateral: null
        }
    });
    store.dispatch({
        type: 'GET_BORROW_COMPOSITION_DATA',
        payload: {
            assets: [], borrowing: null, borrowLimit: null, borrowUtilization: null
        }
    });
    fireEvent.click(supply);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.queryByText(/NaN|Infinity/)).not.toBeInTheDocument();
});

test('withdraw validation tolerates the empty initial amount and limit under BigNumber DEBUG', () => {
    const { useWithdrawErrorText } = jest.requireActual('./util/modalHooks');
    const Probe = () => {
        const { errorText } = useWithdrawErrorText('', '', {
            isListed: true, redeemPaused: false, valuationAvailable: false, accountHasDebt: false, usdPrice: null, collateralFactor: '0'
        });
        return <span>{`ok:${errorText}`}</span>;
    };
    const previous = BigNumber.DEBUG;
    BigNumber.DEBUG = true;
    try {
        render(<Provider store={store}><Probe /></Provider>);
        expect(screen.getByText('ok:')).toBeInTheDocument();
    } finally {
        BigNumber.DEBUG = previous;
    }
});

test.each([
    ['missing balance', undefined, true],
    ['failed balance read', { loanPrincipal: bigInt(0), readFailed: true }, true],
    ['outstanding debt', { loanPrincipal: bigInt(1) }, true],
    ['verified zero debt', { loanPrincipal: bigInt(0) }, false]
])('unpriced withdrawals check every configured market for %s', (_, otherBalance, blocked) => {
    const { allMarketAction } = jest.requireActual('./reduxContent/market/actions');
    const { useWithdrawErrorText } = jest.requireActual('./util/modalHooks');
    jest.spyOn(TezosLendingPlatform, 'getSuppliedMarkets').mockReturnValue({});
    jest.spyOn(TezosLendingPlatform, 'getBorrowedMarkets').mockReturnValue({});
    const dispatch = jest.fn();
    allMarketAction({ marketBalances: { XTZ: { loanPrincipal: bigInt(0) }, USDT: otherBalance } }, marketsFixture(false, true))(dispatch);
    const details = dispatch.mock.calls[0][0].payload.find((token) => token.assetType === 'XTZ');
    const Probe = ({ paused }) => {
        const { errorText, disabled } = useWithdrawErrorText('1', '2', { ...details, redeemPaused: paused });
        return <button type="button" disabled={disabled}>{errorText || 'Withdraw'}</button>;
    };
    const { rerender } = render(<Provider store={store}><Probe paused={false} /></Provider>);
    expect(screen.getByRole('button').disabled).toBe(blocked);
    expect(screen.getByRole('button')).toHaveTextContent(blocked ? /verified zero debt/ : /Withdraw/);
    rerender(<Provider store={store}><Probe paused /></Provider>);
    expect(screen.getByRole('button')).toBeDisabled();
    expect(screen.getByRole('button')).toHaveTextContent(/temporarily disabled/);
});

test('borrow validation uses market cash, not fToken supply minus underlying debt', () => {
    const { useBorrowErrorText } = jest.requireActual('./util/modalHooks');
    store.dispatch({
        type: 'GET_ALL_MARKET_DATA',
        payload: [{
            assetType: 'USDT', title: 'USDt', marketSize: '100000000', totalBorrowed: '50000000', available: new BigNumber('10000000')
        }]
    });
    const details = {
        assetType: 'USDT', title: 'USDt', isListed: true, borrowPaused: false, valuationAvailable: true, usdPrice: '1'
    };
    const Probe = ({ value }) => {
        const { errorText, disabled } = useBorrowErrorText(value, 1000, details);
        return <span>{`${value}:${disabled}:${errorText}`}</span>;
    };
    render(<Provider store={store}><Probe value="20" /><Probe value="5" /></Provider>);
    expect(screen.getByText('20:true:You cannot borrow more than the amount available on the market.')).toBeInTheDocument();
    expect(screen.getByText('5:false:')).toBeInTheDocument();
});
