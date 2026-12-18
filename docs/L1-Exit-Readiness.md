# TezFin L1 Repayment and Withdrawal Readiness

**December 13, 2026 · Hold the public announcement.** The five V3 markets already use the [Guard](https://tzkt.io/KT1TqVTu1tj5srznevEZtN7141oje5Fdf7gh/storage). The live dashboard needs a frontend fix. The operator’s [proposed pricing dates](https://gateway.pinata.cloud/ipfs/QmbzBsE3LghGb145Y3RjLBQGvuvCYPbMh91UDhmDXKDU6Y) do not establish a TezFin opening or closing time.

## What Works on Mainnet

The Guard accepts repayments. A withdrawal requires zero outstanding debt across every market, an up-to-date interest accrual, an enabled market, and enough pool cash. Only one withdrawal per market can succeed in a block. Keep the Guard in place. New loans, deposits, collateral changes, transfers and liquidations remain restricted.

The app uses the old controller for metadata. The Guard checks the actual debt and accrual state without needing a USD price. The [youves proxy](https://api.tzkt.io/v1/contracts/KT1B74ywpG3nX2F3ZgpYi4MnsyuoYyQtQTAn/storage) still pointed to the burn address and the [stored prices](https://api.tzkt.io/v1/contracts/KT1ExbCyFbsvPQTUitHAK7HSfYkJgiCtBGpM/bigmaps/prices/keys) remained stale. XTZ, tzBTC and stXTZ price lookups failed. USDtz and USDt returned a dollar value, which does not establish a live feed. An [October 23 repayment](https://tzkt.io/onw6dojbzvQnTErwuwu1jvMd65XDfKc7Pb88PAm8Qsio2kRhJDN) cleared XTZ debt under the Guard.

## Mainnet Rehearsal

At [block 16,225,889](https://tzkt.io/16225889), December 13 at 12:46 p.m. New York time, 10 of 30 supplier addresses had debt. The other 20 held 25 positions. Each unsigned simulation started from the same state. **The results cannot be added together as guaranteed payouts.** A withdrawal consumes shared liquidity and a repayment can replenish it. Fees and final wallet approval were outside the simulation.

| Market | Cash in Pool | Debt-Free Positions | Full Payouts | Smaller Payouts After Cash Limit | Other Outcomes |
| --- | ---: | ---: | ---: | ---: | --- |
| XTZ | 61.871723 | 7 | 4 | 2 | 1 unrevealed key |
| USDtz | 593.427453 | 5 | 2 | 0 | 2 below one transferable unit, 1 contract account |
| USDt | 220.426577 | 12 | 9 | 2 | 1 contract account |
| tzBTC | 0.00000001 | 0 | 0 | 0 | No debt-free holder to test |
| stXTZ | 60.624757 | 1 | 0 | 0 | 1 below one transferable unit |

The eleven outstanding loans belonged to ten addresses. All five XTZ and three USDt loans accepted a small partial payment in simulation. These accounts lacked the asset balance to repay in full. One USDtz loan cleared. The other USDtz account held no USDtz and its token contract rejected the attempt. The stXTZ account lacked stXTZ. No tzBTC loan was available to test. Separate estimates through the app’s Taquito client succeeded for an XTZ repayment and a USDt withdrawal.

## Local Release Candidate

The four deployed JavaScript files matched the local build of the November wallet release. Opening Withdraw with an empty field threw a number conversion error. Entering a partial amount before pressing Use Max could leave the operation set to the previous amount. Both failures were reproduced locally. The release candidate fixes them, checks for unreadable positions, flags cross-market debt without relying on dollar prices, warns when the pool lacks cash, and rejects amounts that cannot pay out. No contract address, governance setting or wallet permission changed.

All 50 app tests and 36 SDK tests passed. The mainnet build compiled. The modal tests used a mock wallet boundary. Live tests used public state, unsigned simulation and fee estimation only.

## Release Checks

1. From a built checkout, run `node tools/check-l1-exits.cjs` on Node 22. Check the pool balances and each simulated result. Treat timeouts, failed reads, or a changed controller as reasons to investigate. A successful script exit means the checks ran.
2. Verify the dashboard in a wallet-controlled session before publishing. Confirm the displayed and prepared amounts match for manual entry, clearing the field, and Use Max after a partial amount. Check fee estimates, transaction destinations, current debt and cash. Keep signing under the wallet owner’s control.
3. Publish the reviewed frontend in one release, then verify [the public dashboard](https://app.tezos.finance/dashboard) serves the reviewed files. Confirm the Guard and recovery restrictions remain active, the repayment view opens, and a debt-free withdrawal shows the right asset and amount. Recheck balances after confirmation before attempting a withdrawal.
4. Before Kevin announces, report which markets have verified payouts, which remain limited, and any confirmed deadlines. Continue watching the operator and independent price timestamps. A repeated fixed price may have a fresh timestamp.
