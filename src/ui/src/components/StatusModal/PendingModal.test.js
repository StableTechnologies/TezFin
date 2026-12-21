/* eslint-env jest */
import React from 'react';
import { act, render, screen } from '@testing-library/react';
import PendingModal from './PendingModal';
import { subscribeToHandoff } from '../../util';

jest.mock('../../util', () => ({
    subscribeToHandoff: jest.fn(),
    getExplorerLink: () => 'https://tzkt.io',
    shorten: (left, right, value) => value
}));

test('repayment offers a plain wallet link after dispatch and replaces it with the operation hash', () => {
    let update;
    const unsubscribe = jest.fn();
    subscribeToHandoff.mockImplementation((listener) => {
        update = listener;
        return unsubscribe;
    });
    const props = { open: true, tokenText: 'repay', token: 'USDt' };
    const { rerender } = render(<PendingModal {...props} />);
    const link = () => screen.queryByRole('link', { name: 'Open Kukai' });
    act(() => update('preparing'));
    expect(link()).toBeNull();
    act(() => update('ready'));
    expect(link().getAttribute('href')).toBe('kukai://');
    expect(link().hasAttribute('target')).toBe(false);
    act(() => update('check'));
    expect(screen.getByRole('status').textContent).toMatch(/check your wallet activity/i);
    expect(link().getAttribute('href')).toBe('kukai://');
    act(() => update('changed'));
    expect(link()).toBeNull();
    rerender(<PendingModal {...props} response={{ opHash: 'operationHash' }} />);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(link()).toBeNull();
    expect(screen.getByRole('link').getAttribute('href')).toBe('https://tzkt.io/operationHash');
});
