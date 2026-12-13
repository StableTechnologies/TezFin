/* Read-only TezFin V3 exit rehearsal. Node 22+. Pass the directory of the
 * deployed checkout (with src/util built). Only aggregate results are logged.
 * Each scenario uses its own copy of the same mainnet block. No signing or injection.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { createRequire } = require('node:module');
const app = createRequire(path.resolve(process.argv[2] || '.', 'src/util/package.json'));
const { mainnetAddresses: cfg, Comptroller, TezosLendingPlatform: sdk, FToken } = app('./build');
const bigInt = app('big-integer');
const { b58Encode, PrefixV2 } = app('@taquito/utils');
const signature = b58Encode(new Uint8Array(64), PrefixV2.GenericSignature);
const rpc = 'https://rpc.tzkt.io/mainnet';
const index = 'https://api.tzkt.io/v1/';
const guard = 'KT1TqVTu1tj5srznevEZtN7141oje5Fdf7gh';
const labels = { XTZ: 'XTZ', USD: 'USDtz', USDT: 'USDt', TZBTC: 'tzBTC', STXTZ: 'stXTZ' };
async function read(url, body) {
    const options = {};
    if (body) {
        assert(url.startsWith(rpc + '/chains/main/blocks/') && url.endsWith('/helpers/scripts/run_operation'));
        Object.assign(options, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
    }
    let response;
    for (let i = 0; i < 5; i++) {
        response = await fetch(url, { ...options, signal: AbortSignal.timeout(25000) });
        if (![429, 502, 503, 504].includes(response.status)) break;
        console.error('Retrying', new URL(url).host, response.status);
        await new Promise((resolve) =>
            setTimeout(resolve, Math.max(Number(response.headers.get('retry-after')) || 0, 2 ** (i + 1)) * 1000)
        );
    }
    if (!response.ok) {
        const err = await response.json().catch(() => null);
        const problem = err?.[0]?.id || 'read failed';
        if (body && problem.startsWith('proto.')) return { blocked: problem.split('.').slice(2).join('.') };
        throw Error(new URL(url).host + ' ' + url.split('/').at(-1) + ' HTTP ' + response.status + ' ' + problem);
    }
    return response.json();
}
function tally(list) {
    return list.reduce((acc, x) => {
        acc[x] = (acc[x] || 0) + 1;
        return acc;
    }, {});
}
async function run() {
    assert.equal(cfg.comptroller, guard);
    assert(cfg.comptrollerDataSource);
    const head = await read(index + 'head');
    assert(
        head.synced &&
            head.chainId === 'NetXdQprcVkpaWU' &&
            Math.abs(Date.now() - Date.parse(head.timestamp)) < 120000
    );
    const block = rpc + '/chains/main/blocks/' + head.hash;
    const header = await read(block + '/header');
    assert.equal(header.level, head.level);
    const storage = (addr) => read(index + 'contracts/' + addr + '/storage?level=' + head.level);
    const rows = async (id) => {
        const data = await read(index + 'bigmaps/' + id + '/keys?active=true&limit=1000');
        assert(
            data.length < 1000 && data.every((r) => r.lastLevel <= head.level),
            'Incomplete or changed snapshot. Retry.'
        );
        return data;
    };
    const g = await storage(guard);
    assert.deepEqual(g.allMarkets.slice().sort(), Object.values(cfg.fTokens).sort());
    const flags = await rows(g.markets);
    console.log('Tezos L1', head.level, head.timestamp);
    const c = await Comptroller.GetStorage(guard, cfg, rpc);
    const markets = await sdk.GetMarkets(c, cfg, rpc);
    const debt = new Set(),
        holders = new Set(),
        states = {};
    for (const [k, addr] of Object.entries(cfg.fTokens)) {
        const s = await storage(addr);
        const m = markets[k];
        assert.equal(s.comptroller, guard);
        assert.equal(s.interestRateModel, cfg.interestRateModel[k]);
        const flag = flags.find((r) => r.key === addr)?.value;
        assert(
            flag?.isListed &&
                flag.redeemPaused === false &&
                m.isListed &&
                !m.redeemPaused &&
                m.borrowPaused &&
                m.mintPaused
        );
        const [ledger, borrows] = await Promise.all([rows(s.ledger), rows(s.borrows)]);
        const supply = ledger.filter((r) => BigInt(r.value.balance) > 0n);
        const loans = borrows.filter((r) => BigInt(r.value.principal) > 0n);
        assert.equal(
            supply.reduce((n, r) => n + BigInt(r.value.balance), 0n),
            BigInt(s.totalSupply)
        );
        for (const r of supply) holders.add(r.key);
        for (const r of loans) debt.add(r.key);
        const u = cfg.underlying[k];
        const cash =
            k === 'XTZ'
                ? await read(block + '/context/contracts/' + addr + '/balance')
                : ((
                      await read(
                          index +
                              'tokens/balances?account=' +
                              addr +
                              '&token.contract=' +
                              u.address +
                              '&token.tokenId=0&select=balance'
                      )
                  )[0] ?? '0');
        assert.equal(
            cash,
            m.storage.currentCash.toString(),
            'Reconcile market cash before relying on the app balance.'
        );
        states[k] = { supply, loans, cash, decimals: u.decimals };
    }
    console.log(
        'Distinct suppliers',
        holders.size,
        'with debt',
        [...holders].filter((a) => debt.has(a)).length,
        'distinct borrowers',
        debt.size
    );
    const accounts = new Map();
    async function simulate(source, ops) {
        if (!/^tz[1-4]/.test(source)) return 'contract account';
        if (!accounts.has(source)) {
            const base = block + '/context/contracts/' + source;
            const { counter, balance } = await read(base);
            accounts.set(source, { counter, balance });
        }
        const { counter, balance } = accounts.get(source);
        if (!BigInt(balance)) return 'no tez';
        const contents = ops.map((op, i) => ({
            kind: 'transaction',
            source,
            fee: '0',
            counter: String(BigInt(counter) + BigInt(i + 1)),
            gas_limit: String(Math.floor(1040000 / ops.length)),
            storage_limit: '60000',
            amount: String(op.amount),
            destination: op.to,
            parameters: op.parameter,
        }));
        const result = await read(block + '/helpers/scripts/run_operation', {
            chain_id: head.chainId,
            operation: { branch: head.hash, contents, signature },
        });
        if (result.blocked) return result.blocked;
        const inner = result.contents.flatMap((r) => r.metadata.internal_operation_results || []);
        const results = [...result.contents.map((r) => r.metadata.operation_result), ...inner.map((r) => r.result)];
        if (results.some((r) => r.status !== 'applied')) {
            const errors = results.flatMap((r) => r.errors || []);
            return errors.find((e) => e.with?.string)?.with.string || errors.at(-1)?.id || 'not applied';
        }
        const calls = inner.filter((r) => r.destination === guard).map((r) => r.parameters?.entrypoint);
        const repay = ops.find((o) => o.parameter.entrypoint === 'repayBorrow');
        if (repay) {
            assert(calls.includes('repayBorrowAllowed'));
            return calls.includes('removeFromLoans') ? 'clears debt' : 'partial';
        }
        assert(calls.includes('redeemAllowed'));
        const paid = inner.some(
            (r) => (r.destination === source && BigInt(r.amount) > 0n) || r.parameters?.entrypoint === 'transfer'
        );
        return paid ? 'paid' : 'no payout';
    }
    for (const [k, { supply, loans, cash, decimals }] of Object.entries(states)) {
        const repay = [],
            smallerRepay = [],
            full = [],
            partial = [];
        let dust = 0;
        const repayOps = (user, amount) => sdk.RepayBorrowOpGroup({ underlying: k, amount }, cfg, user);
        const redeemOps = (user, amount, amountInUnderlying) =>
            sdk.RedeemOpGroup({ underlying: k, amount, amountInUnderlying }, k, cfg, user);
        for (const { key: user, value: v } of loans) {
            const amount = FToken.getTotalBorrowRepayAmount(
                bigInt(v.principal),
                bigInt(v.interestIndex),
                markets[k].storage
            ).toString();
            const status = await simulate(user, repayOps(user, amount));
            repay.push(status);
            if (status !== 'clears debt' && BigInt(amount) > 1n)
                smallerRepay.push(await simulate(user, repayOps(user, '1')));
        }
        for (const { key: user, value: v } of supply) {
            if (debt.has(user)) continue;
            const status = await simulate(user, redeemOps(user, v.balance, false));
            full.push(status);
            const expected = FToken.applyExchangeRate(bigInt(v.balance), markets[k].storage);
            if (status === 'no payout' && expected.lt(1)) dust++;
            if (status === 'CT_INSUFFICIENT_CASH' && BigInt(cash) > 0n && BigInt(v.balance) > 1n) {
                const amount = BigInt(cash) / 100n || 1n;
                partial.push(await simulate(user, redeemOps(user, String(amount), true)));
            }
        }
        console.log(
            labels[k],
            JSON.stringify({
                cash,
                decimals,
                repay: tally(repay),
                smallerRepay: tally(smallerRepay),
                suppliers: supply.length,
                debtFree: full.length,
                withdrawMax: tally(full),
                smallerWithdrawal: tally(partial),
                dust,
            })
        );
    }
}
run().catch((e) => {
    console.error(
        String(e.message)
            .replace(/tz[1-4]\w{33}/g, '[account]')
            .slice(0, 300),
        e.stack.split('\n').find((l) => l.includes('check-l1-exits.cjs:'))
    );
    process.exitCode = 1;
});
