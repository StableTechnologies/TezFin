import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { createTheme, ThemeProvider } from '@mui/material/styles';
import { Comptroller, TezosLendingPlatform } from 'tezoslendingplatformjs';
import store from './store';
import { getActiveAccount, getWallet, subscribeToWalletChanges } from './util';

jest.mock('./util', () => ({
    getActiveAccount: jest.fn(async () => undefined),
    subscribeToWalletChanges: jest.fn(() => () => {}),
    getWallet: jest.fn(),
    deactivateAccount: jest.fn(),
    formatTokenData: (data) => data || []
}));
jest.mock('./components/Footer', () => () => null);

const originalEnvironment = process.env.REACT_APP_ENV;
process.env.REACT_APP_ENV = 'etherlink-shadownet';
const App = require('./App').default;
const { getAddresses, tokens } = require('./components/Constants');
const theme = createTheme();
beforeEach(() => {
    getActiveAccount.mockResolvedValue(undefined);
    subscribeToWalletChanges.mockReturnValue(() => {});
});
afterAll(() => {
    if (originalEnvironment === undefined) delete process.env.REACT_APP_ENV;
    else process.env.REACT_APP_ENV = originalEnvironment;
});

test('L2 preserves the original dashboard, tables and wallet navigation without using L1 contracts or balances', async () => {
    const getComptroller = jest.spyOn(Comptroller, 'GetStorage');
    const getMarkets = jest.spyOn(TezosLendingPlatform, 'GetMarkets');
    const getAccount = jest.spyOn(TezosLendingPlatform, 'GetAccount');
    window.history.replaceState({}, '', '/dashboard');
    render(
        <Provider store={store}>
            <ThemeProvider theme={theme}>
                <App />
            </ThemeProvider>
        </Provider>
    );
    expect(screen.getByText('Supply Composition')).toBeInTheDocument();
    expect(screen.getAllByText('Borrow Limit').length).toBeGreaterThan(0);
    for (const title of ['Supplying', 'Borrowing', 'Assets to Supply', 'Assets to Borrow']) {
        expect(screen.getAllByText(title).length).toBeGreaterThan(0);
    }
    expect(screen.getAllByRole('table')).toHaveLength(4);
    expect(screen.getByRole('button', { name: 'Connect Wallet' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Supply$|^Borrow$|^Repay$/ })).not.toBeInTheDocument();
    expect(screen.queryByText('$0.00')).not.toBeInTheDocument();
    expect(screen.getAllByText('Unavailable').length).toBeGreaterThan(0);
    expect(screen.queryByText(/no Tezos L1 addresses are used/)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Network: Etherlink/)).not.toBeInTheDocument();
    await waitFor(() => expect(getActiveAccount).toHaveBeenCalled());
    expect(getAddresses()).toBeNull();
    expect(tokens).toEqual([]);
    expect(getComptroller).not.toHaveBeenCalled();
    expect(getMarkets).not.toHaveBeenCalled();
    expect(getAccount).not.toHaveBeenCalled();
    getWallet.mockRejectedValueOnce(new Error('Wrong Michelson network'));
    fireEvent.click(screen.getByRole('button', { name: 'Connect Wallet' }));
    expect(await screen.findByText('Wrong Michelson network')).toBeInTheDocument();
});
