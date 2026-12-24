import { render, screen, fireEvent } from '@testing-library/react';
import { Provider } from 'react-redux';
import { createStore } from 'redux';
import { createTheme, ThemeProvider } from '@mui/material/styles';
import { mainnetAddresses } from 'tezoslendingplatformjs';
import BorrowModal from './components/BorrowModal';
import SupplyModal from './components/SupplyModal';
import { repayBorrowTokenAction, withdrawTokenAction } from './util/modalActions';

jest.mock('./util/modalActions', () => ({
    repayBorrowTokenAction: jest.fn(),
    withdrawTokenAction: jest.fn()
}));
jest.mock('@ecadlabs/beacon-dapp', () => ({ defaultEventCallbacks: { OPERATION_REQUEST_SENT: jest.fn() } }));
jest.mock('@taquito/beacon-wallet', () => ({
    BeaconWallet: class { constructor() { this.client = { subscribeToEvent: jest.fn() }; } }
}));
jest.mock('@taquito/taquito', () => ({ TezosToolkit: class { setWalletProvider() {} } }));

const theme = createTheme();
const originalEnvironment = process.env.REACT_APP_ENV;
const input = (value) => fireEvent.input(screen.getByRole('textbox'), { target: { value } });
const max = () => fireEvent.click(screen.getByRole('button', { name: /Use Max/i }));

function openExit(Modal, { cash = '4000000', debt = '0', missing = false, readFailed = false, details = {} } = {}) {
    const token = {
        assetType: 'XTZ', title: 'XTZ', banner: 'XTZ', rate: 0, walletBalance: '4000000',
        balance: '1500000', balanceUnderlying: '2000000', outstandingLoan: '2000000',
        usdPrice: '0.0000', isListed: true, mintPaused: true, borrowPaused: true,
        redeemPaused: false, collateralFactor: '0.7', marketSize: '9000000',
        totalBorrowed: '3000000', ...details
    };
    const marketBalances = {};
    Object.keys(mainnetAddresses.fTokens).forEach((asset) => {
        marketBalances[asset] = { loanBalanceUnderlying: asset === 'STXTZ' ? debt : '0' };
    });
    marketBalances.STXTZ.readFailed = readFailed;
    if (missing) delete marketBalances.STXTZ;
    const storage = { currentCash: cash, comptrollerAddress: mainnetAddresses.comptroller };
    const state = {
        addWallet: { account: { address: 'mock', marketBalances, underlyingBalances: { XTZ: '4000000' } } },
        market: { allMarkets: [token], markets: { XTZ: { storage } } },
        nodes: { protocolAddresses: mainnetAddresses, comptroller: {}, tezosNode: { server: 'mock' } },
        borrowComposition: { borrowComposition: { borrowing: 0, borrowLimit: 0 } },
        supplyComposition: { supplyComposition: { totalCollateral: 0, collateralized: 0, supplying: 0 } }
    };
    render(
        <Provider store={createStore(() => state)}>
            <ThemeProvider theme={theme}>
                <Modal open close={() => {}} tab="two" tokenDetails={token} />
            </ThemeProvider>
        </Provider>
    );
}

beforeEach(() => {
    process.env.REACT_APP_ENV = 'mainnet';
    // Stop at the action boundary. No wallet or network requests.
    repayBorrowTokenAction.mockImplementation(() => new Promise(() => {}));
    withdrawTokenAction.mockImplementation(() => new Promise(() => {}));
});
afterEach(() => { process.env.REACT_APP_ENV = originalEnvironment; });

describe.each([
    ['Repay', BorrowModal, repayBorrowTokenAction, '2000000'],
    ['Withdraw', SupplyModal, withdrawTokenAction, '1500000']
])('%s', (name, Modal, action, fullAmount) => {
    test.each(['Max', 'partial', 'partial then Max'])('%s', (mode) => {
        openExit(Modal);
        if (mode.startsWith('partial')) input('0.5');
        if (mode.endsWith('Max')) max();
        const button = screen.getByRole('button', { name });
        expect(button).toBeEnabled();
        fireEvent.click(button);
        expect(action).toHaveBeenCalledTimes(1);
        expect(action.mock.calls[0][1]).toBe(mode === 'partial' ? '500000' : fullAmount);
        if (name === 'Withdraw') expect(action.mock.calls[0][2]).toBe(mode === 'partial');
    });
    test('prevents blank, cleared and over-precision amounts', () => {
        openExit(Modal);
        for (const value of ['0', '0.0000009', '', '1.2.3']) {
            input(value);
            expect(screen.getByRole('button', { name })).toBeDisabled();
        }
        expect(action).not.toHaveBeenCalled();
    });
});

test.each([
    [{ debt: '1' }, /repay all loans/i],
    [{ missing: true }, /verify all markets/i],
    [{ readFailed: true }, /verify all markets/i],
    [{ cash: '0' }, /no funds available/i],
    [{ details: { balanceUnderlying: '0.99' } }, /smallest transferable unit/i],
    [{ details: { redeemPaused: true } }, /temporarily disabled/i]
])('guards withdrawals with %j', (options, warning) => {
    openExit(SupplyModal, options);
    max();
    expect(screen.getByRole('button', { name: 'Withdraw' })).toBeDisabled();
    expect(screen.getByText(warning)).toBeVisible();
});

test('offers a smaller withdrawal if the pool cannot cover the full balance', () => {
    openExit(SupplyModal, { cash: '500000' });
    max();
    expect(screen.getByRole('button', { name: 'Withdraw' })).toBeDisabled();
    expect(screen.getByText(/0.500000 XTZ is available/)).toBeVisible();
    input('0.5');
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw' }));
    expect(withdrawTokenAction.mock.calls[0].slice(1, 3)).toEqual(['500000', true]);
});

test('rejects amounts above the outstanding loan and checks the wallet balance', () => {
    openExit(BorrowModal, { details: { walletBalance: '1000000' } });
    input('3');
    expect(screen.getByText(/outstanding loan/i)).toBeVisible();
    max();
    expect(screen.getByText(/insufficient funds/i)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Repay' })).toBeDisabled();
    input('0.5');
    expect(screen.getByRole('button', { name: 'Repay' })).toBeEnabled();
});
