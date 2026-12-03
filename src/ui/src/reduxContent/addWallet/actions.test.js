import { TezosLendingPlatform } from 'tezoslendingplatformjs';
import { captureWalletSession, assertWalletSession } from '../../util';
import { addWalletAction, disconnectWalletAction } from './actions';
import { GET_ACCOUNT } from './types';
jest.mock('tezoslendingplatformjs', () => ({
    TezosLendingPlatform: { GetAccount: jest.fn() },
    isEtherlinkNetwork: (network) => network === 'etherlink-mainnet' || network === 'etherlink-shadownet'
}));
jest.mock('../../util', () => ({ captureWalletSession: jest.fn(), assertWalletSession: jest.fn() }));
const addresses = { fTokens: { XTZ: 'market' } };
const markets = { XTZ: {} };

beforeEach(() => {
    jest.clearAllMocks();
    captureWalletSession.mockResolvedValue({ address: 'account-a' });
    assertWalletSession.mockResolvedValue(undefined);
    TezosLendingPlatform.GetAccount.mockResolvedValue({ address: 'account-a' });
    
});
test('restores wallet identity without fabricating balances or querying unconfigured L2 contracts', async () => {
    const dispatch = jest.fn();
    await addWalletAction('account-a', 'rpc', null, undefined, {})(dispatch);
    expect(TezosLendingPlatform.GetAccount).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith({ type: GET_ACCOUNT, payload: { address: 'account-a' } });
    expect(assertWalletSession).toHaveBeenCalled();
});
test('loads only the matching wallet account', async () => {
    const dispatch = jest.fn();
    await addWalletAction('account-a', 'rpc', addresses, {}, markets)(dispatch);
    expect(captureWalletSession).toHaveBeenCalledWith('account-a');
    expect(dispatch).toHaveBeenCalledWith({ type: GET_ACCOUNT, payload: expect.objectContaining({ address: 'account-a' }) });
});
test('legacy networks keep healthy market balances when one market failed to load, Etherlink waits for all', async () => {
    const legacy = { network: 'mainnet', fTokens: { XTZ: 'market', USDT: 'broken' } };
    const dispatch = jest.fn();
    await addWalletAction('account-a', 'rpc', legacy, {}, markets)(dispatch);
    expect(TezosLendingPlatform.GetAccount).toHaveBeenCalledWith('account-a', markets, {}, legacy, 'rpc');
    TezosLendingPlatform.GetAccount.mockClear();
    await addWalletAction('account-a', 'rpc', { ...legacy, network: 'etherlink-shadownet' }, {}, markets)(dispatch);
    expect(TezosLendingPlatform.GetAccount).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenLastCalledWith({ type: GET_ACCOUNT, payload: { address: 'account-a' } });
});
test('does not publish a balance response superseded by a newer request', async () => {
    const dispatch = jest.fn();
    await addWalletAction('account-a', 'rpc', addresses, {}, markets, () => false)(dispatch);
    expect(dispatch).not.toHaveBeenCalled();
});
test('does not restore stale balances after the wallet session changes', async () => {
    const dispatch = jest.fn();
    assertWalletSession.mockRejectedValue(new Error('changed'));
    await expect(addWalletAction('account-a', 'rpc', addresses, {}, markets)(dispatch)).rejects.toThrow('changed');
    expect(dispatch).not.toHaveBeenCalled();
});
test('disconnect clears address and balances', async () => {
    const dispatch = jest.fn();
    await disconnectWalletAction()(dispatch);
    expect(dispatch).toHaveBeenCalledWith({ type: GET_ACCOUNT, payload: {} });
});
