/* eslint-env jest */
import { fireEvent, render, screen } from '@testing-library/react';
import { createTheme, ThemeProvider } from '@mui/material/styles';
import { useSelector } from 'react-redux';
import { StorageKey } from '@ecadlabs/beacon-types';
import { deactivateAccount, getWallet } from '../../util';
import { scheduleWalletReset, takePickerRequest } from '../../util/walletStorage';
import Nav from './nav';

jest.mock('react-redux', () => ({ useSelector: jest.fn(), useDispatch: () => jest.fn() }));
jest.mock('../../reduxContent/addWallet/actions', () => ({ disconnectWalletAction: jest.fn() }));
jest.mock('../../util', () => ({
    getWallet: jest.fn(),
    deactivateAccount: jest.fn(),
    shorten: () => 'Current Wallet'
}));

function openNav(address) {
    useSelector.mockReturnValue({ address });
    render(<ThemeProvider theme={createTheme()}><Nav /></ThemeProvider>);
}

beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    // Pause before navigating away from this page.
    deactivateAccount.mockImplementation(() => new Promise(() => {}));
    getWallet.mockImplementation(() => new Promise(() => {}));
});

test.each([['Disconnect Wallet', false], ['Change Wallet', true]])('%s retires the old client first', (label, picker) => {
    openNav('mock-account');
    fireEvent.click(screen.getByText('Current Wallet'));
    fireEvent.click(screen.getByText(label));
    expect(deactivateAccount).toHaveBeenCalledWith(picker);
    expect(getWallet).not.toHaveBeenCalled();
});

test('Connect resets a remembered wallet even when the dashboard has no address', () => {
    localStorage.setItem(StorageKey.LAST_SELECTED_WALLET, '{"name":"Kukai Wallet"}');
    openNav();
    const connect = screen.getByText('Connect Wallet');
    fireEvent.click(connect);
    fireEvent.click(connect);
    expect(deactivateAccount).toHaveBeenCalledTimes(1);
    expect(deactivateAccount).toHaveBeenCalledWith(true);
    expect(getWallet).not.toHaveBeenCalled();
});

test('a disconnected page waits for an explicit connect and prevents duplicate taps', () => {
    scheduleWalletReset(false);
    openNav();
    expect(getWallet).not.toHaveBeenCalled();
    const connect = screen.getByText('Connect Wallet');
    fireEvent.click(connect);
    fireEvent.click(connect);
    expect(getWallet).toHaveBeenCalledTimes(1);
    expect(deactivateAccount).not.toHaveBeenCalled();
});

test('the fresh page consumes the Change Wallet request exactly once', () => {
    scheduleWalletReset(true);
    openNav();
    expect(takePickerRequest()).toBe(false);
    expect(getWallet).toHaveBeenCalledTimes(1);
    expect(deactivateAccount).not.toHaveBeenCalled();
});

test('shows a network mismatch and clears it on a fresh connection attempt', async () => {
    getWallet.mockRejectedValueOnce(new Error('Wrong Michelson network'));
    openNav();
    fireEvent.click(screen.getByText('Connect Wallet'));
    expect(await screen.findByText('Wrong Michelson network')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Connect Wallet'));
    expect(screen.queryByText('Wrong Michelson network')).toBeNull();
    expect(getWallet).toHaveBeenCalledTimes(2);
});
