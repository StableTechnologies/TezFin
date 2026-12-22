import { TezosNodeWriter } from 'conseiljs';
import { estimateGroup } from './estimateGroup';
import { limitedByCash, withdrawalLimit, withdrawalRequest, repaymentError, repaymentLimit } from './exitAmounts';

jest.mock('conseiljs', () => ({
    TezosNodeWriter: { dryRunOperation: jest.fn(), forgeOperations: () => '00000000' },
}));

const deposit = { balanceUnderlying: '50.999', poolCash: '60', shares: '42' };

test('only a full withdrawal uses the entire fToken balance', () => {
    expect(withdrawalLimit(deposit).toString()).toBe('50');
    expect(withdrawalRequest('50', deposit)).toEqual({ amount: '42', amountInUnderlying: false });
    expect(withdrawalRequest('49', deposit)).toEqual({ amount: '49', amountInUnderlying: true });
    expect(withdrawalRequest('51', deposit)).toBeNull();
    expect(withdrawalRequest('0', deposit)).toBeNull();
});

test('a liquidity cap does not turn a partial withdrawal into a full redemption', () => {
    const token = { ...deposit, poolCash: '19' };
    expect(limitedByCash(token)).toBe(true);
    expect(withdrawalRequest('19', token)).toEqual({ amount: '19', amountInUnderlying: true });
    expect(withdrawalRequest('20', token)).toBeNull();
    expect(withdrawalRequest('1', { ...token, poolCash: '0' })).toBeNull();
});

test('repayments use exact units and cannot exceed the loan or wallet', () => {
    const token = { outstandingLoan: '35', walletBalance: '32' };
    expect(repaymentError('0.000033', token, 6)).toMatch(/funds/);
    expect(repaymentError('0.000032', token, 6)).toBe('');
    expect(repaymentError('0.000036', token, 6)).toMatch(/loan/);
    expect(repaymentError('0.000000001', token, 8)).toMatch(/valid/);
    expect(repaymentError('0.00000001', token, 8)).toBe('');
});

test('the displayed maximum covers signing delay without raising a manual repayment', () => {
    const token = { outstandingLoan: '1000000', walletBalance: '2000000', maxBlockRate: '80000000000' };
    expect(repaymentLimit(token).toFixed()).toBe('1000010');
    expect(repaymentError('1.00001', token, 6)).toBe('');
    expect(repaymentError('1.000011', token, 6)).toMatch(/loan/);
    expect(repaymentError('1.000009', token, 6)).toMatch(/loan/);
    expect(repaymentLimit({ ...token, walletBalance: '1000004' }).toFixed()).toBe('1000004');
});

const initialFetch = global.fetch;
afterEach(() => { global.fetch = initialFetch; });
test('one complete dry run uses the chain cap, counts internal calls and rejects a failed transfer', async () => {
    const limits = { hard_gas_limit_per_operation: '1040000', hard_gas_limit_per_block: '1040000',
        hard_storage_limit_per_operation: '60000' };
    global.fetch = jest.fn(async (url) => ({ ok: true, json: async () => url.endsWith('/hash') ? 'branch' : limits }));
    const applied = { status: 'applied', consumed_milligas: '12000' };
    const inner = { result: { ...applied, paid_storage_size_diff: '7' } };
    const metadata = { operation_result: applied, internal_operation_results: [inner] };
    TezosNodeWriter.dryRunOperation.mockResolvedValue({ contents: [{ metadata }, { metadata }] });
    const group = [{ source: 'user', amount: '14' }, { source: 'user', amount: '0' }];
    const estimated = await estimateGroup('rpc', group);
    expect(TezosNodeWriter.dryRunOperation).toHaveBeenCalledTimes(1);
    expect(TezosNodeWriter.dryRunOperation.mock.calls[0][2].map((op) => op.gas_limit)).toEqual(['520000', '520000']);
    expect(estimated[0]).toMatchObject({ gas_limit: '1024', storage_limit: '27', amount: '14' });
    expect(group[0].fee).toBeUndefined();
    inner.result.status = 'failed';
    await expect(estimateGroup('rpc', group)).rejects.toThrow(/simulation failed/);
});
