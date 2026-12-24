# TezFin

This project is the implementation of Compound Protocol on Tezos chain using SmartPy language.

Node.js 22.24.0 is required for the JavaScript and TypeScript packages. Run `nvm use` from the repository root before installing dependencies.

The diagram demonstrates relations between contracts
![](https://github.com/RSerhii/TezFin/blob/master/docs/ContractsRelations.png)

The platform consists of the following contracts
 - Governance - admin contract that has the ability to change parameters in Comptroller and ꜰTokens. The first version of Tezfin has a centralized Governance that works as an admin proxy
 - Comptroller - the risk management layer. It determines how much collateral a user is required to maintain, and whether (and by how much) a user can be liquidated. Each time a user interacts with a ꜰToken, the Comptroller is asked to approve or deny the transaction
   - Price oracle - third-party contract that provides price data. Used by Comptroller for liquidity calculation 
 - ꜰToken - Tezfin market for the underlying token
   - Interest Rate Model - specifies rules of acquiring interest rate and borrow rate
   - Underlying token - the contract of the actual asset. Tezfin supports both FA1.2 and FA2 tokens

For the detailed description please refer to the [wiki pages](https://github.com/RSerhii/TezFin/wiki).

## Project Structure

SmartPy Legacy CLI **0.16.0** is the only supported compiler version for this
codebase. The contracts use the legacy SmartPy syntax and cannot be compiled with
the current SmartPy language without a reviewed migration.

Install the pinned compiler and runtime dependencies with:

```sh
tools/install-smartpy.sh
```

The installer fails closed unless the downloaded archive matches the repository's
SHA-256 pin, installs npm dependencies with `npm ci` from
`tools/smartpy/package-lock.json`, and verifies that the compiler reports exactly
`SmartPy Version: 0.16.0`. Do not use the upstream `curl | bash` installer for
release builds.

CI additionally pins Ubuntu 22.04, Node.js 22.24.0, Python 3.11.11, and GitHub
Actions to immutable commit SHAs.

Use Node.js 22.24.0 for local builds, CI and deployment. The deployment
package checks the exact patch to keep builds reproducible. See the
[December 9 security release](https://nodejs.org/en/blog/release/v22.24.0).

On Render, check each service’s `NODE_VERSION` before releasing a new build.
That setting takes precedence over the repository pins. After deployment
approval, align the override with the version on the tracked branch or remove
it if the branch pins the approved version. Rebuild the static site and verify
the selected Node.js version in the build log.

Code is organized in the following structure

 - [contracts](contracts) - contains SmartPy code of smart contracts
    - [interfaces](contracts/interfaces) - smart contracts interfaces with description of external entry points
    - [utils](contracts/utils) - smart contracts extensions with utility functions
    - [tests](contracts/tests) - unit tests
        - [mock](contracts/tests/mock) - mock contracts for test purposes
        - [utils](contracts/tests/utils) - unit tests utility functions
        - [CTokenTest.py](contracts/tests/CTokenTest.py) - unit tests for generic ꜰToken code
        - [CFA12Test.py](contracts/tests/CFA12Test.py) - unit tests for FA1.2 ꜰToken template
        - [CFA2Test.py](contracts/tests/CFA2Test.py) - unit tests for FA2 ꜰToken template
        - [CXTZTest.py](contracts/tests/CXTZTest.py) - unit tests for XTZ ꜰToken implementation
        - [InterestRateModelTest.py](contracts/tests/InterestRateModelTest.py) - unit tests for interest rate model
        - [ComptrollerTest.py](contracts/tests/ComptrollerTest.py) - unit tests for Comptroller
        - [GovernanceTest.py](contracts/tests/GovernanceTest.py) - unit tests for Governance
    - [InterestRateModel.py](contracts/InterestRateModel.py) - interest rate model, calculates supply and borrow rate for ꜰToken instance
    - [CToken.py](contracts/CToken.py) - ꜰToken generic code
    - [CFA12.py](contracts/CFA12.py) - FA1.2 ꜰToken template
    - [CFA2.py](contracts/CFA2.py) - FA2 ꜰToken template
    - [CXTZ.py](contracts/CXTZ.py) - XTZ ꜰToken implementation
    - [Comptroller.py](contracts/Comptroller.py) - The risk model contract
    - [Governance.py](contracts/Governance.py) - Performs control over the protocol
 - [docs](docs) - materials for documentation
 - [deploy](deploy) - contains scipts for compilation and deployment
    - [test_data](deploy/test_data) - additional contracts for deploment on testnet
    - [compile_targets](deploy/compile_targets) - contains description of compilation targets
       - [Config.json](deploy/compile_targets/Config.json) - contracts compilation configuration
    - [deploy_script](deploy/deploy_script)
       - [config.json](deploy/deploy_script/config.json) - deploy configuration with secret data
       - [deploy.js](deploy/deploy_script/deploy.js) - conseiljs deployment script
    - [shell_scripts](deploy/shell_scripts) - shell scripts to compile and deploy contracts in one command

## Run Contract Unit Tests

To run tests use SmartPy CLI from the core project directory. Create a folder for test outputs. Example:


```sh
mkdir TezFinTest
cd TezFin
~/smartpy-cli/SmartPy.sh test contracts/tests/CTokenTest.py ../TezFinTest/ --html
```

After executing the previous command, an HTML report will be generated in "../TezFinTest/CToken_Tests/log.html"

The following script does the same as above, but for all test files at once.
```sh
cd TezFin
./contracts/tests/run_tests.sh ~/smartpy-cli/SmartPy.sh
```

The contract suite includes `CapPostStateTest.py`, which exercises supply and
borrow caps through real ꜰToken `mint` and `borrow` entrypoints at below-cap,
exact-cap, and cap-plus-one boundaries, including exchange-rate rounding.

## Required Deployment Tests

These checks guard the deployment pipeline itself (not the contracts' business logic)
and all run offline/in CI without needing a live Tezos node:

- **Per-market IRM wiring** (`deploy/compile_targets/tests/test_irm_wiring.py`) - static
  check that each ꜰToken market compile target (`CompileCUSDt.py`, `CompileCUSDtz.py`,
  `CompileCXTZ.py`, `CompileTzBTC.py`) references its own, asset-specific
  `<Market>_IRM` config key instead of accidentally reusing another market's IRM.
  ```sh
  python3 deploy/compile_targets/tests/test_irm_wiring.py
  ```
- **Deploy pipeline wiring** (`deploy/compile_targets/tests/test_deploy_pipeline_wiring.py`)
  - three cheap, static (no SmartPy, no network) checks in one script:
  - every `Compile*.py` referenced from `deploy_previewnet.sh`/`deploy_mainnet.sh`
    actually exists on disk (catches a typo'd/renamed/deleted compile target left
    dangling in a shell script);
  - `CompileCtzBTC_IRM.py` reads its parameters only from `CFG.CtzBTC_IRM` (its own,
    asset-specific IRM config block), not another market's by mistake;
  - `Config.py` (Python) and `util.js`'s `resolveDeployResultPath()` (JS) actually
    resolve to the same default manifest file for a given `networkProfile`
    ("previewnet"/"mainnet"/unset) - executed for real (each language's actual source,
    not a re-implementation) rather than just asserted in a comment.
  ```sh
  python3 deploy/compile_targets/tests/test_deploy_pipeline_wiring.py
  ```
- **Mainnet governance payload**
  (`deploy/compile_targets/tests/test_mainnet_governance_payload.py`) - validates
  that the checked-in manifest uses an oracle max age accepted by the contract,
  configures price bounds and market caps before activation, keeps unapproved
  markets fail-closed, and controls mint, borrow, redeem, and liquidation
  independently.
  ```sh
  python3 deploy/compile_targets/tests/test_mainnet_governance_payload.py
  ```
- **Contract origination size threshold**
  (`deploy/compile_targets/tests/test_operation_size.py`) - performs a **fresh SmartPy
  compile** (not a read of whatever is checked into `compiled_contracts/`, which can be
  stale relative to the current change) of Governance, TezFinOracle, and Comptroller
  into a temporary directory, using the **same SmartPy CLI flags each target is
  compiled with in `deploy_previewnet.sh`/`deploy_mainnet.sh`** (e.g.
  `--erase-comments --erase-var-annots --initial-cast` for Comptroller), against a
  throwaway manifest of placeholder addresses (`e2e/deploy_result/deploy.json`), then
  measures the **complete origination operation** for each and checks it against the
  32768-byte Tezos manager-operation limit.

  The measured quantity matters here. SmartPy's `*_sizes.csv` reports only the packed
  Micheline size of the contract code and the initial storage, but the protocol's
  `max_operation_data_length` applies to the whole signed operation, which also carries
  the branch, source, fee/counter/gas/storage limits and a 64-byte signature - about 140
  bytes more. This check therefore forges a real origination operation offline with
  `@taquito/local-forging` (see `deploy_script/measure_origination_size.js`) and gates on
  that, which is the same number Taquito reports as `estimate.originate().opSize`.
  Because the forging is local it needs no RPC, no funded account and no secret key, so
  the authoritative figure is available on every commit rather than only at deploy time.
  The code+storage numbers are still printed alongside it for continuity.

  It also warns when the remaining margin is under ~162 bytes, since Taquito batches a
  reveal into the same operation group when the deployer's public key has not yet been
  revealed, and that reveal shares the same 32768-byte budget.

  Requires the SmartPy CLI and `npm ci` in `deploy/deploy_script`; fails loudly
  (non-zero exit) if the CLI can't be found, if the forger is unavailable, or if every
  compile attempt fails, rather than silently reporting success with nothing checked.
  ```sh
  python3 deploy/compile_targets/tests/test_operation_size.py ~/smartpy-cli/SmartPy.sh
  ```

  To measure a single already-compiled contract directly:
  ```sh
  cd deploy/deploy_script
  npm run measure:origination-size -- ../../TezFinBuild/compiled_contracts/Comptroller --json
  ```
- **Reproducible contract compilation**
  (`deploy/compile_targets/tests/test_reproducible_build.py`) - compiles every contract
  originated by `deploy_mainnet.sh` twice in clean temporary directories with the
  same production flags, then compares SHA-256 hashes of canonical contract and
  storage JSON. CI publishes the resulting
  `compiled-contract-hashes.json` artifact for deployment and multisig review.
  ```sh
  COMPILED_HASHES_OUTPUT=compiled-contract-hashes.json \
    python3 deploy/compile_targets/tests/test_reproducible_build.py ~/smartpy-cli/SmartPy.sh
  ```
- **Deploy script guards** (`deploy/deploy_script/test/deploy_guards.test.js`) - unit
  tests (Node's built-in test runner, no network access) for the safety checks in
  `util.js`, `assert_network.js`, and `mainnet_preflight.js`: chain-id mismatch
  rejection (manifest vs. connected RPC), Micheline code/storage comparison used to
  decide whether an existing manifest entry can be safely reused, manifest path
  resolution (`DEPLOY_MANIFEST` env var vs. per-profile default), and mainnet preflight's
  required-canonical-key / vetted-address-allowlist checks.
  ```sh
  cd deploy/deploy_script
  npm ci
  npm test
  ```

All three are wired into CI (`.github/workflows/ci.yml`).

Not currently automated (documented here as a manual pre-mainnet step instead): a live
dry run of `deploy_mainnet.sh` against a real mainnet-like node, and confirming the
`MAINNET_CHAIN_IDS` value in `assert_network.js` against the node you actually connect
to before relying on it to reject a misconfigured network.

## Run Contract E2E Tests

To run e2e tests use the following command, you will need latest smartpy cli installed.

```sh
cd TezFin
./e2e/shell_scripts/deploy_all_contracts.sh ~/smartpy-cli/SmartPy.sh
```

## Compile & Deploy Contracts

### Etherlink network profiles (network preparation only)

Etherlink profiles are separate from Tezos L1 `mainnet` and the existing test
profiles. Public network defaults are defined once in
[`deploy/network_profiles.json`](deploy/network_profiles.json) and used by
both the JavaScript deployer and Python compile configuration.

| Profile | Michelson chain ID | EVM chain ID | Default manifest under `TezFinBuild/deploy_result/` |
|---|---|---:|---|
| `etherlink-mainnet` | `NetXohUVN5QWR4f` | 42793 | `deploy.etherlink-mainnet.json` |
| `etherlink-shadownet` | `NetXtLrzvQDobza` | 127823 | `deploy.etherlink-shadownet.json` |

Tezos L1 Shadownet (`shadownet` profile and the legacy dashboard) is a different
chain, `NetXsqzbfFenSTS`; the SDK and deployer reject either RPC for the other.

TezFin contracts and markets run on the **Michelson interface of Etherlink L2**.
The Etherlink USDt underlying is **ERC-20**, not an automatically translated FA2.
Native XTZ remains on Michelson; the separate CERC20 market uses NAC for ERC-20
balances and transfers while lending/accounting stays on Michelson. The existing
CFA2 path remains available for actual FA2 underlyings. Pyth Core prices are updated
with the upstream [Pyth price_pusher](https://github.com/pyth-network/pyth-crosschain/tree/main/apps/price_pusher),
not a custom production price updater.

The Michelson explorers are [Etherlink Mainnet](https://etherlink.tzkt.io/) and
[Etherlink Shadownet](https://shadownet.etherlink.tzkt.io/). The corresponding EVM
explorers are [Mainnet](https://explorer.etherlink.com/) and
[Shadownet](https://shadownet.explorer.etherlink.com/). Both interfaces address L2;
the legacy `mainnet` profile below remains Tezos L1.

Select the profile explicitly for every deployment/compile process:

```sh
export TEZFIN_NETWORK_PROFILE=etherlink-shadownet
node deploy/deploy_script/assert_network.js etherlink-shadownet
```

For the production network, this command is also read-only and needs no key:

```sh
TEZFIN_NETWORK_PROFILE=etherlink-mainnet \
  node deploy/deploy_script/assert_network.js etherlink-mainnet
```

The checker verifies both RPC chain IDs and the pair-health conditions described
below. No deployment, manifest creation or market activation occurs. The selected
Etherlink profile supplies network defaults but retains account/fee configuration.
An endpoint from another profile is never carried into the newly selected one.
It can also be selected through the local config's `networkProfile` field.
Use `unset TEZFIN_NETWORK_PROFILE` to return to the local config.

`DEPLOY_MANIFEST` remains an explicit path override for JS and Python; it does not
bypass chain checks. Python compilation requires an existing Etherlink manifest
with the matching `chainId`. Initial deployment manifests are produced by the
deployment preparation step with a funded operator account; no L1 addresses,
old smoke-test oracle addresses or market defaults are copied into a new profile.
The existing Python-only `E2E` path override is retained for legacy test tooling;
use `DEPLOY_MANIFEST` for a shared JS/Python path.

Legacy profiles `mainnet`, `previewnet`, `shadownet` and an unset profile retain
their manifest paths. Unknown profile names fail explicitly. `mainnet` continues
to mean **Tezos L1 Mainnet**, not Etherlink. Both production chain IDs are treated
as mainnet for confidence-approval safeguards. Previewnet/mock deployment cannot
run against either production chain, and the L1 mainnet script rejects Etherlink.

**This stage supports Etherlink Shadownet core origination only.** Mainnet
origination and market activation are outside its scope; existing deployment
safeguards remain enforced. The L1 canonical-address allowlist is not reused
for L2.

### Two RPC endpoints per Etherlink network

The deployment/compile tooling treats the two interfaces separately:

| Network | Michelson RPC | EVM JSON-RPC |
|---|---|---|
| Etherlink Mainnet | `https://michelson.etherlink.mainnet.octez.io` | `https://node.mainnet.etherlink.com` |
| Etherlink Shadownet | `https://michelson.etherlink.shadownet.octez.io` | `https://node.shadownet.etherlink.com` |

Use the Michelson endpoint for Taquito/SmartPy, storage, views and manager
operations and native XTZ. EVM JSON-RPC is used for the USDt underlying, Pyth Core and the
upstream price_pusher, plus read-only chain/block checks. Neither endpoint is
the Tezos L1 RPC. The public defaults come from the network profile registry;
this stage does not create paid infrastructure or an automatic failover service.

Endpoint selection for the explicitly selected Etherlink profile:

1. `TEZFIN_MICHELSON_RPC` / `TEZFIN_EVM_RPC`, independently, if set;
2. `tezosNode` / `evmNode` from the local deploy config **only if its profile
   already matches the selected profile**;
3. the selected profile's public defaults.

Both JS and Python use the same precedence. Overrides require an explicit
Etherlink profile and HTTPS URLs without whitespace, credentials, query strings
or fragments. Empty overrides fail instead of silently choosing another node.
Trailing slashes are normalized. Do not put keys in endpoint URLs or commit
provider credentials. The separate legacy `TEZOS_RPC`/`PYTH_EVM_RPC` options of
older read-only tools are not aliases for these deployment settings.

Keyless pair checks from the repository root:

```sh
TEZFIN_NETWORK_PROFILE=etherlink-shadownet \
  npm run check:rpc --prefix deploy/deploy_script -- etherlink-shadownet
TEZFIN_NETWORK_PROFILE=etherlink-mainnet \
  npm run check:rpc --prefix deploy/deploy_script -- etherlink-mainnet
```

The [RPC pair checker](deploy/deploy_script/rpc_pair.js) makes only reads:

- verifies the expected Michelson chain ID and EVM `eth_chainId`;
- checks that both heads have valid levels/timestamps and are not stale;
- permits a head age of up to 120s and local clock skew up to 30s into the future;
- rejects head timestamps more than 60s apart;
- reads the common block height when one interface is ahead, then requires
  matching timestamps. Michelson and EVM hashes use different representations
  and are reported separately, not compared as equal strings;
- surfaces HTTP/JSON-RPC errors, missing block history and timeouts (20s per
  request), with non-zero CLI exit status and no success-shaped fallback.

These are **RPC node-health limits**, not oracle price-age settings. They do
not validate Pyth prices, invoke NAC, prove finality, or provide a service SLA.
The JSON report includes both heads and the common block. Both public network
pairs were checked successfully using this command.

For alternate public/provider endpoints, set both values before preparing a run:

```sh
export TEZFIN_NETWORK_PROFILE=etherlink-shadownet
# Replace these example URLs with actual public HTTPS endpoints.
export TEZFIN_MICHELSON_RPC=https://michelson.provider.example/rpc
export TEZFIN_EVM_RPC=https://evm.provider.example/rpc
npm run check:rpc --prefix deploy/deploy_script -- etherlink-shadownet
```

New core manifests record the selected Michelson RPC as `network` and the EVM
endpoint as `evmNode`. `plan` displays the pair, and `deploy` refuses endpoint
drift before signing. It runs the pair preflight and saves `rpc-preflight.json`
before any origination. Older manifests without `evmNode` retain the profile's
public EVM default; they are not silently rebound to a custom provider.
To change providers for an existing run, explicitly review/update its endpoint
binding and environment; do not change chain IDs or contract addresses.

To return to profile defaults, clear endpoint overrides (and remove custom
endpoints from the matching local config if present):

```sh
unset TEZFIN_MICHELSON_RPC TEZFIN_EVM_RPC
```

Frontend RPC/wallet configuration and the wider application address/RPC-consumer
audit remain separate stages. Legacy network profile behavior is unchanged.

#### Subsequent release stages

After network profiles, core pipeline and the RPC pair workstream, continue with
frontend network/wallet configuration and
application address wiring. Selected-market configuration and live integration/
end-to-end testing will be delivered separately, not as prerequisites reported
by this core-only pipeline. Public RPC defaults do not constitute an updater
service or an availability guarantee.

### Etherlink core deployment pipeline (pre-market preparation)

The [core pipeline](deploy/deploy_script/etherlink_core.js) supports:

- `prepare`: create a new isolated `CORE_ONLY` manifest using a public admin address;
- `plan`: show the fixed `TezFinOracle -> Governance -> Comptroller` order and missing inputs;
- `compile`: freshly compile selected core targets, measure complete origination
  size and save artifact hashes; this is a **preview**, not deployable output;
- `deploy`: compile with actual dependency addresses, originate and verify only
  selected core contracts on **Etherlink Shadownet**, or verify and skip an already
  journaled deployment;
- `recover`: identify an applied origination in an exact block and verify its
  code/storage before recording the recovered address, without signing.

No market, IRM, token, feed configuration, risk approval, governance handoff or
unpause transaction is included. The unchanged oracle constructor's unused legacy
`oracle` storage slot is explicitly initialized to the public admin address; the
pipeline does not copy a L1 PriceOracle or deploy a mock. Pyth remains unconfigured
and fails closed until the separate approved oracle-configuration phase.
Comptroller initially has no listed markets and transfers paused.

#### Prepare and compile without keys

Run from the repository root in Bash or zsh:

```sh
npm ci --prefix deploy/deploy_script
export TEZFIN_NETWORK_PROFILE=etherlink-shadownet
export L2_RUN_DIR="$PWD/TezFinBuild/l2_runs/$(date -u +%Y%m%dT%H%M%SZ)"
printf '%s' 'Public Shadownet admin tz address: '
read -r L2_SOURCE

node deploy/deploy_script/etherlink_core.js prepare \
  --run-dir "$L2_RUN_DIR" --profile "$TEZFIN_NETWORK_PROFILE" --source "$L2_SOURCE"
node deploy/deploy_script/etherlink_core.js plan --run-dir "$L2_RUN_DIR"
node deploy/deploy_script/etherlink_core.js compile \
  --run-dir "$L2_RUN_DIR" --target TezFinOracle
node deploy/deploy_script/etherlink_core.js compile \
  --run-dir "$L2_RUN_DIR" --target Governance
```

`prepare` refuses to overwrite an existing manifest. It selects **no default risk
values**: `CoreRiskParameters.closeFactorMantissa` and
`liquidationIncentiveMantissa` start at `null`. `plan` reports them as missing.
`compile`/`deploy` with `--target Comptroller` or default `core` refuses to proceed
without both values. Once agreed, enter their exact **decimal strings scaled by
10^18** in the local manifest, or supply them to the initial `prepare` command
using `--close-factor-mantissa` and `--liquidation-incentive-mantissa`.
Keep both approval flags false: providing test parameters is not production approval.
The operator guard accepts close factor in `(0, 1]` and liquidation multiplier in
`[1, 2]`; these are input sanity bounds, not recommended launch settings.

To preview all three targets after those inputs are provided:

```sh
node deploy/deploy_script/etherlink_core.js compile --run-dir "$L2_RUN_DIR"
```

Comptroller preview substitutes clearly labeled placeholder dependency addresses
when Governance/TezFinOracle have not been deployed. Every preview artifact is
marked `preview: true` and is never used by `deploy`. The deployment path freshly
compiles Comptroller only after both real addresses exist.
Set `SMARTPY_CLI` if your verified SmartPy 0.16.0 CLI is not at
`$HOME/smartpy-cli/SmartPy.sh`.

Each target gets its own new artifact directory and compile manifest. The runner
cannot redeploy a stale shared compile batch or accidentally originate previous
targets when compiling a subsequent target. Size and artifact SHA-256 are saved
in `artifact.json`. These are **run-specific** hashes (including public admin/
dependency addresses), not replacements for the canonical CI hash file.
The new [L2-only compile target](deploy/compile_targets/CompileEtherlinkCore.py)
does not consume or rewrite the legacy deployment/market compile configuration.
Legacy L1/Previewnet compile targets and their artifact hashes are unchanged.

#### Shadownet deployment: operator-only signing

This is a preparatory core deployment, **not a full TezFin launch**.
Provide a funded Michelson Shadownet account matching both the public address in
the run manifest and the local deploy config's `originator.pkh`. The network
profile overrides RPC/chain settings but never substitutes the signing account.
Do not send private keys in chat or commit them.

```sh
export TEZFIN_NETWORK_PROFILE=etherlink-shadownet
printf '%s' 'Shadownet Tezos private key: '
read -r -s TEZOS_PRIVATE_KEY; printf '\n'
export TEZOS_PRIVATE_KEY
export L2_CORE_DEPLOY_CONFIRM=etherlink-shadownet

set -o pipefail
node deploy/deploy_script/etherlink_core.js deploy --run-dir "$L2_RUN_DIR" \
  2>&1 | tee -a "$L2_RUN_DIR/deployment.log"

unset TEZOS_PRIVATE_KEY L2_CORE_DEPLOY_CONFIRM
```

The command verifies both RPC chain IDs before sending and validates manifest
network, signer and scope. Without liquidation inputs, use `--target TezFinOracle`
or `--target Governance` to deploy just those independent contracts.
Mainnet writes remain blocked on this **CORE_ONLY** path, regardless of
confirmation variables. Use the full paused protocol path below for Etherlink Mainnet.

Successful stage results are saved in `manifest.json` and
`deployment-state.json`; operation hashes are journaled before confirmation.
Re-running `deploy` in the **same directory** verifies matching code, role-bound
addresses and selected Comptroller liquidation settings before skipping a target.
A changed artifact/hash or changed compile binding cannot silently resume.
The pipeline has no automatic activation step.

#### Interrupted origination and recovery

Before calling the origination helper, the pipeline durably saves the stage as
`submitting`. If the node returns an operation hash, it saves `injected` with that
hash before waiting for confirmation. An unresolved stage blocks **all** further
originations on restart, even when no contract address was saved.
Do not remove journal entries or switch to a fresh directory to bypass this block:
an operation may have reached the chain despite a timeout.

If the hash is known and the origination has been included, recover with its exact
block level (replace `123456` with the actual level):

```sh
node deploy/deploy_script/etherlink_core.js recover \
  --run-dir "$L2_RUN_DIR" --target TezFinOracle --block 123456
```

If a broadcast returned no hash, first locate its actual operation in the
wallet/node and supply `--operation-hash` as well. Recovery requires exactly one
applied origination from the recorded public operator, matching compiled code and
verified resulting storage; it does not guess an address or send a second operation.
Reverted or still unknown operations require operator investigation and are not
automatically marked resolved.

`pipeline.lock` protects concurrent commands using the same directory. After an
abrupt process termination it can remain: inspect the PID recorded in it and remove
only that exact lock file after confirming the original process has stopped.
The unresolved deployment journal remains authoritative after lock cleanup.
Run artifacts under `TezFinBuild/l2_runs/` are ignored by Git; keep them and the
terminal log as deployment evidence.

### Full paused Etherlink protocol deployment (Shadownet and Mainnet)

The existing guarded runner also supports `DeploymentScope: FULL_PROTOCOL`.
Use `deploy:l2` with `--scope full` when preparing a run. The old
`deploy:l2-core`/`CORE_ONLY` behavior remains available and does not gain a
Mainnet bypass. Legacy L1 `deploy.js`/allowlist guards are unchanged.

The full order is `TezFinOracle -> Governance -> Comptroller -> ERC20NacHelper
-> CXTZ_IRM -> CERC20_IRM -> CXTZ -> CERC20`. The EVM underlying is external:
the runner never originates a fake token, uses the L1 USDt address, mints tokens,
starts a custom updater, supplies liquidity or launches a paid service.

Both Etherlink networks use the same policy:

| Setting | XTZ | USDt |
|---|---:|---:|
| Intended use after later activation | Native supply/collateral, no borrow | ERC-20 supply/borrow, not collateral |
| Collateral factor | 40% | 0% |
| Reserve factor | 5% | 10% |
| Confidence limit | 50 bps | 10 bps |

Close factor is 50%; liquidation multiplier is 1.05. The protocol share is
10% of the 5% **bonus**, represented as `4761904761904761 / 10^18` of all seized
collateral, not 10% of principal. Pyth/TezFin maximum price age is 300s.
BTC is feed-configuration-only at 25 bps; no BTC, USDtz or stXTZ market is created.
Oracle and Governance initially share the run's public `OriginatorAddress` as
their single transferable admin; Governance administers Comptroller/markets.
No multisig is selected or deployed. Existing two-step admin transfer remains
available, but this run's resume/check baseline is intentionally bound to its
recorded administrator and must not silently accept a later handoff.

**No activation is included on either network.** Transfers stay paused; mint,
borrow, redeem and liquidation remain paused for both listed markets.
XTZ's borrow cap is zero (a real zero, not unlimited). On Shadownet, supply
and USDt borrow caps can use explicit finite test values. Price bounds must
also be supplied explicitly. On Mainnet, the initial deployment manifest must
specify `0` for both supply and borrow caps of both markets. A zero cap blocks
positive mint/borrow amounts. Set nonzero opening caps later through governance
with `setMarketCaps`, only after separate approval. IRM accrues per Michelson level, which on Etherlink equals the EVM
block number. The pipeline therefore derives per-block IRM values from the agreed
annual USDt curve (historical L1 curve: 6.00% borrow APR at the 88% kink, ≈50% at
100% utilization) and each profile's `blockTimeMs` in `deploy/network_profiles.json`
(Mainnet 1000 ms, Shadownet 5500 ms, measured averages). A manifest with
coefficients for another block time is rejected, and `plan` prints the resulting
annual borrower/supplier rates. Block time drifts (roughly ±10%), so realized APRs
drift proportionally; re-measure before Mainnet and update `blockTimeMs` together
with the frontend `blocksPerMinute` in `src/util/src/const.ts`.

#### Prepare, review and compile without signing

```sh
export TEZFIN_NETWORK_PROFILE=etherlink-shadownet
# Or: export TEZFIN_NETWORK_PROFILE=etherlink-mainnet
export L2_RUN_DIR="$PWD/TezFinBuild/l2_runs/$(date -u +%Y%m%dT%H%M%SZ)"
printf '%s' 'Public Michelson deployment/admin tz address: '
read -r L2_SOURCE

npm run deploy:l2 --prefix deploy/deploy_script -- prepare \
  --scope full --profile "$TEZFIN_NETWORK_PROFILE" --source "$L2_SOURCE" \
  --run-dir "$L2_RUN_DIR"
npm run deploy:l2 --prefix deploy/deploy_script -- plan --run-dir "$L2_RUN_DIR"
npm run deploy:l2 --prefix deploy/deploy_script -- inspect --run-dir "$L2_RUN_DIR"
```

`prepare` refuses an existing manifest. The same RPC precedence/isolation rules
apply as for core deployment. Optional `--parameters /absolute/path/to/parameters.json`
merges explicitly supplied fields into the public `ProtocolParameters` template;
unknown keys fail. Otherwise fill the public run manifest after preparation.
Missing input paths are printed by `plan`. Required fields include:

- XTZ/USDT/BTC Pyth feed IDs; caps and price bounds for the two markets
  (IRM values are derived, see above);
- reviewed SHA-256 of raw EVM bytecode for `USDt`, `PythCore` and the Pyth Core
  ERC-1967 implementation (`externalCodeHashes.PythCoreImplementation`), plus the
  lowercase implementation address (`externalImplementations.PythCore`). Pyth Core
  is an upgradeable proxy; preflight reads the implementation slot at the same
  block as the proxy, and a Pyth upgrade makes preflight and the checker fail until
  the new implementation is reviewed;
- per-operation `writeLimits.maxFeeMutez` and `maxStorageBytes` (decimal strings).

`inspect` performs read-only pair/bytecode/6-decimal checks, verifies the gateway
ABI and compares token decimals through NAC/EVM at the common block, saves
`external-inspection.json` and reports **INSPECTION_ONLY**, not automatic approval.
Review the addresses and code/ABI before putting those hashes into the manifest.
Mainnet is pinned to official USDT
`0x2C03058C8AFC06713be23e58D2febC8337dbfE6A`; Shadownet uses the selected
test-only MockStableCoin `0xcaF86109F34d74DE0e554FD5E652C412517374fb`.
A test token cannot pass the Mainnet manifest validator.

After review, explicitly set `CoreRiskParametersApproved: true` for the
**complete** parameter set on either network. Keep `MarketActivationApproved:
false`. `plan` prints the policy, external inputs, write limits, missing fields
and `approvalDigest`. It does not choose caps/IRMs/bounds or approve them for you.

```sh
npm run deploy:l2 --prefix deploy/deploy_script -- compile --run-dir "$L2_RUN_DIR"
```

Without `--source-commit`, `compile` is a nondeployable preview. Shadownet deploys
fresh builds using actual journaled dependencies. Placeholder dependencies are
accepted only for previews.

#### Operator-run writes, only after review

The following operator-run commands submit real on-chain operations.
Use a funded Michelson account matching `OriginatorAddress` and the deploy
config's public operator binding. Never provide private keys in chat.

```sh
export L2_DEPLOY_CONFIRM=etherlink-shadownet
printf '%s' 'Michelson deployment/admin private key: '
read -r -s TEZOS_PRIVATE_KEY; printf '\n'
export TEZOS_PRIVATE_KEY

npm run deploy:l2 --prefix deploy/deploy_script -- deploy --run-dir "$L2_RUN_DIR"
npm run deploy:l2 --prefix deploy/deploy_script -- configure --run-dir "$L2_RUN_DIR"

unset TEZOS_PRIVATE_KEY L2_DEPLOY_CONFIRM
```

Before signer initialization, the full path checks both RPCs and the reviewed
external bytecode/decimals. Fee/storage estimates are bounded before broadcast.
Mainnet additionally requires `L2_MAINNET_DEPLOY_CONFIRM` to equal the reviewed
plan digest; changing endpoints, operator, external inputs or parameters
invalidates it. The plan approval alone cannot authorize an origination.

On Mainnet, compile each target in plan order after its dependencies are on-chain:

```sh
npm run deploy:l2 --prefix deploy/deploy_script -- compile \
  --run-dir "$L2_RUN_DIR" --target "$TARGET" --source-commit "$REVIEWED_COMMIT"
```

This keyless command builds an archive of the full reviewed Git commit's compile
inputs (not the working tree) with SmartPy 0.16.0 and prints the artifact path and
`artifactApprovalDigest`. Verify the compiler fingerprint and the actual code and
initial-storage artifacts before approving that digest. The digest also binds
the target's real dependency addresses and the reviewed plan. With the signing
key loaded, `L2_DEPLOY_CONFIRM=etherlink-mainnet` and `L2_MAINNET_DEPLOY_CONFIRM`
set to the reviewed plan digest, set `L2_MAINNET_ARTIFACT_CONFIRM` to the reviewed
artifact digest and originate exactly one target:

```sh
npm run deploy:l2 --prefix deploy/deploy_script -- deploy \
  --run-dir "$L2_RUN_DIR" --target "$TARGET" --artifact "$REVIEWED_ARTIFACT"
```

Deployment reads those exact files; it never compiles on the Mainnet write path.
After all originations, `plan` prints `configurationApprovalDigest`, binding the
complete approved artifact set and all deployed addresses. Review it and set
`L2_MAINNET_ARTIFACT_CONFIRM` to that value before `configure`. Unset the signer
and confirmation variables when done.

`configure` verifies the deployment journal, artifacts, code and roles, then
durably journals each configuration transaction. It sets Pyth Core/age/feeds,
routes max-age and per-market bounds through **Governance -> Comptroller ->
Oracle** (not the operator as a fake Comptroller), lists both markets, sets
seizure eligibility (XTZ only), collateral factors/caps and registers
market/admin/governance aliases. Liquidations require the borrower to have pledged
the selected collateral. Setting its collateral factor to zero does not itself
remove seizure eligibility.
Reserve factors and protocol seize shares are compiled explicitly into the
new markets. Every stage checks its postcondition; no unpause is generated.
Pyth price updates remain an operator-run upstream `price_pusher` responsibility;
configuration alone does not demonstrate current price availability or live E2E.

#### Safe resume, recovery and checker inputs

`pipeline.lock`, artifact hashes, per-target bindings and the origination journal
remain authoritative for the full path. Shadownet `deploy` resumes without
re-originating existing contracts. Mainnet verifies existing dependencies as
part of deploying each new approved target.
`configuration-state.json` separately records submitting/injected/confirmed
stages, exact transaction parameters, operation hashes and postconditions.
Confirmation validates the actual inclusion receipt, not just SDK preapply status.
Confirmed stages are checked and skipped. A known estimate/budget error before
broadcast is recorded as retryable `prepared` and rethrown; an unknown broadcast
or confirmation outcome blocks **all** new writes, not just that stage.

Origination recovery uses the existing command with any of the eight target
names. An applied origination is recorded as deployed. A `failed`/`backtracked`
origination whose operation hash is the one journaled for the current attempt, and
whose operator, code and initial storage match its artifact, moves the target back
to `prepared` (kept in `failedAttempts`) so the next `deploy` retries it. For a configuration transaction, find the exact inclusion block of the
hash already recorded in the journal, then run read-only recovery:

```sh
npm run deploy:l2 --prefix deploy/deploy_script -- recover-config \
  --run-dir "$L2_RUN_DIR" --stage pyth-core --block 123456
```

Recovery requires the correct chain, operator, destination, zero amount and exact
parameters. An applied receipt plus current matching postconditions marks the
stage confirmed. A `failed`/`backtracked` receipt for that exact transaction marks
it retryable (`prepared`, with the attempt kept in `failedAttempts`) so the next
`configure` resends it. When no hash was recorded, recovery leaves the stage
blocked; a manually supplied hash cannot identify that attempt. Do not remove or
edit journal entries to bypass an unresolved outcome.

After successful configuration:

```sh
npm run deploy:l2 --prefix deploy/deploy_script -- export-checks --run-dir "$L2_RUN_DIR" &&
npm run check:deployment --prefix deploy/deploy_script -- \
  --profile "$TEZFIN_NETWORK_PROFILE" --manifest "$L2_RUN_DIR/manifest.json" \
  --checks "$L2_RUN_DIR/postdeploy-checks.json"
```

The exporter creates a declared configured/paused baseline for all eight
Michelson contracts plus the external EVM contracts (USDt, the Pyth Core proxy
with its implementation slot, and the reviewed Pyth implementation bytecode). Its expected
Comptroller storage is derived from compiled storage plus the declared listing,
not copied from mutable chain state. Existing differing expected-state files
are not overwritten. This baseline does not claim that markets have been
activated, liquidity supplied, `price_pusher` run, or live market E2E completed.
Run the checker only after a successful export. An export/output error alone
does not imply a failed deployment or require repeating on-chain transactions.
The Shadownet dashboard uses this deployment's ERC-20/NAC balance and approval
path. Live market activation/testing remains a separate step, especially before
opening Mainnet to users.

### ERC-20 USDt market (Michelson lending, NAC underlying)

[`CERC20`](contracts/CERC20.py) reuses the CToken lending ledger, interest,
Comptroller checks and governance. It is separate from CFA2; do not put an EVM
address into `CompileCUSDt.py`'s FA2 address field.
For Shadownet testing the selected underlying is the verified
[MockStableCoin](https://shadownet.explorer.etherlink.com/token/0xcaF86109F34d74DE0e554FD5E652C412517374fb),
USDT with 6 decimals and public `mint(address,uint256)`. This is a valueless
test token, not issuer-backed USDT and not suitable collateral for real assets.
Mainnet token behavior/address approval remains a separate validation.

The market and immutable [`ERC20NacHelper`](contracts/ERC20NacHelper.py) are
Michelson contracts. The helper contains only read-only views: ABI encoding,
kernel alias resolution and `balanceOf`. It has no administrator, token custody,
transfer entrypoint or upgrade path. Its reviewed code/address must be verified
as a deployment dependency. Splitting it out keeps the complete market origination
under 32,768 bytes; it does not move tokens to an adapter or create wrapped tokens.
The market's storage is comb-shaped to reduce size, but existing CToken,
Comptroller and IRM public layouts are preserved.

Identity and operation order:

1. Deploy the helper, then compile the market with its actual helper,
   Comptroller, IRM, governance and ERC-20 addresses.
2. Call `market.registerAlias("<Michelson address>")` for the market itself,
   each participant and any governance recipient of reduced reserves. Anyone
   can register an identity, but the helper validates the printable Michelson
   address and consults kernel `originOf`/`resolveAddress`; callers cannot choose
   the EVM address. Only native Michelson identities are accepted.
3. Hold underlying tokens at the user's EVM alias. From the same Michelson user,
   call the gateway's `%call_evm` with `approve(address,uint256)` and the
   **market's EVM alias** as spender. The gateway and ABI helper are not spenders.
   Approval to the user's own alias does not authorize the market.
4. Accrue interest before existing lending entrypoints, as with other CToken
   markets. Mint/repay/liquidation pull via `transferFrom`; borrow/redeem/reserve
   withdrawal use `transfer`. The market alias is both caller and custodian.
   ERC-20 amounts are raw token units, not mutez/wei.

The market locks during underlying movement, requires the gateway's callback
with a canonical ABI `true`, and checks exact balance changes for both market
and counterparty before unlocking. A separate named self-finalizer rejects
missing callbacks. False, empty/malformed return data, reverts, duplicate or
spoofed callbacks, reentrancy and inexact/fee-on-transfer behavior fail closed.
All earlier cash, debt, fToken, allowance and underlying changes roll back in the
operation group. Tokens that return no data are deliberately unsupported.
Do not assume the mock proves every Mainnet token has these semantics.
Direct token donations are reconciled on the next `accrueInterest`; a transfer
against a stale cash cache is rejected rather than silently repriced.

Compile without keys using a reviewed manifest containing public fields:
`networkProfile`, `chainId`, `Comptroller`, `Governance`, `ERC20NacHelper`,
and `ERC20Market` with `underlying`, `interestRateModel`,
`initialExchangeRateMantissa`, `name`, `symbol`, `decimals` (strings).

```sh
~/smartpy-cli/SmartPy.sh compile deploy/compile_targets/CompileERC20NacHelper.py \
  /absolute/path/to/new-helper-output --protocol kathmandu
# After helper origination, bind its verified address in the market manifest.
DEPLOY_MANIFEST=/absolute/path/to/manifest.json \
  ~/smartpy-cli/SmartPy.sh compile deploy/compile_targets/CompileCERC20.py \
  /absolute/path/to/new-output --protocol kathmandu
node deploy/deploy_script/measure_origination_size.js \
  /absolute/path/to/new-output/CERC20 --json
```

The separate targets emit `ERC20NacHelper` and `CERC20`, with required market
optimization flags attached to CERC20 itself. Compiling is not deployment;
no address is selected from legacy manifests. Check size with the final metadata,
not only fixture metadata. The existing CI size guard includes both contracts.

[`CERC20Test.py`](contracts/tests/CERC20Test.py) runs the production market/helper
against a test NAC/ERC-20 model with distinct user and market aliases. It covers
allowance routing, lending and reserve paths, callback/transfer rollback,
reentrancy, alias validation and uint256 boundaries, including production
Comptroller cap/snapshot checks with only test price/liquidity seeding. These are deterministic
SmartPy integration tests, not a claim that the new contracts have been deployed
or that the complete live market E2E has passed. The Shadownet frontend registry
below points to the checked full deployment; final signed live checks remain
operator-run work.
Pyth updates remain the responsibility of upstream `price_pusher`.

#### Deployment-wide read-only verification

The [deployment checker](deploy/deploy_script/check_deployment.js) is independent
of the core-only deployment pipeline. Its expected inventory and state are
explicit input, not a hardcoded list of three contracts or an empty/paused
Comptroller requirement. It checks markets, shared IRMs, tokens, external
dependencies and configured/post-handoff contracts as well as protocol core.
For ERC-20 USDt, include the EVM underlying, Michelson CERC20 market and immutable
ERC20NacHelper alongside the core and IRMs. Validate `erc20Address`, `nacHelper`
and market links; do not describe an ERC-20 as a FA2 contract. The example below
also illustrates legacy FA2 checks, which remain supported for actual FA2 tokens.

Run from the repository root:

```sh
npm run check:deployment --prefix deploy/deploy_script -- \
  --profile etherlink-shadownet \
  --manifest "$L2_RUN_DIR/manifest.json" \
  --checks "$L2_RUN_DIR/postdeploy-checks.json"
```

`--checks` is a reviewed JSON expected-state document (`schemaVersion: 1`).
Its `contracts` object must enumerate every expected contract, independently of
which addresses happen to be present in the deployment manifest. A missing
expected address, any uncovered contract address anywhere in the manifest,
unknown contract kind, unsupported assertion or misspelled check fails explicitly.
This is not a best-effort scan of only the entries it can recognize.

The manifest supplies addresses, `chainId`, `network` (Michelson RPC), and for
Etherlink also `evmChainId` and optionally `evmNode` (otherwise the profile's public
default). The CLI profile must match its binding. All registered profiles are
accepted; Etherlink checks both interfaces, while legacy profiles check Michelson.
RPC overrides do not rebind the manifest. Mainnet is read-only here: no signing
key, wallet, confirmation, compilation, deployment or configuration call is used.

Example checks document **fragment** (replace paths/hashes and add every contract
in the actual deployment, including Comptroller, Oracle and each market):

```json
{
  "schemaVersion": 1,
  "contracts": {
    "Governance": {
      "kind": "michelson",
      "artifact": "Governance-run/artifact.json",
      "expectedStorage": {
        "path": "expected/governance-storage.json",
        "sha256": "<reviewed expected-storage file SHA-256>"
      },
      "storage": [
        {"path": ["administrator"], "equals": {"$ref": "AdminAddress"}},
        {"path": ["pendingAdministrator"], "equals": null}
      ]
    },
    "SharedRate": {
      "kind": "michelson",
      "artifact": "SharedRate-run/artifact.json",
      "fullStorage": true
    },
    "FA2Underlying": {
      "kind": "michelson",
      "artifact": "FA2Underlying-run/artifact.json",
      "storage": [
        {"path": ["token_metadata", {"key": {"$ref": "FA2TokenId"}}, "token_info", {"key": "decimals"}], "equals": "36"}
      ]
    },
    "PythCore": {
      "kind": "evm",
      "codeSha256": "<reviewed Pyth Core deployed-bytecode SHA-256>"
    }
  }
}
```

- Addresses default to the corresponding manifest key. `address: {"$ref":
  "OtherManifestKey"}` can select an alias. `$ref` also resolves manifest values
  inside expectations, view inputs and composite map keys; it never loads secrets.
- A Michelson `artifact` is either an existing artifact JSON path or an inline
  object with `contractPath`, `storagePath`, `contractSha256`, `storageSha256`.
  This supports both run-specific artifacts and legacy compile outputs without
  requiring a core journal. Paths inside artifact JSON resolve relative to that
  file; inline paths resolve relative to the checks document. Preview artifacts,
  changed file hashes and conflicting declared compile bindings are rejected.
- Michelson code and role-aware address bindings reuse deployment verification.
  `expectedStorage` optionally provides a separately hashed **Micheline JSON**
  baseline for configured storage/admin handoff, rather than constructor storage.
  IRMs named `*_IRM` retain their full-storage comparison; `fullStorage: true`
  enables it under any contract name. Other mutable balances/counters are not
  compared wholesale unless requested.
- For an external Michelson contract without local artifacts, use `codeSha256`
  instead. This is SHA-256 of `JSON.stringify(canonicalizeMicheline(script.code))`,
  using the existing helper in `util.js`. Its explicit storage/view assertions
  still run. EVM hashes instead cover **raw deployed bytecode bytes**, not hex text.
- `storage` assertions operate on SDK-decoded storage. A path segment string
  selects a record field; `{"key": VALUE}` performs a map/big-map lookup. For
  example, `["markets", {"key": {"$ref": "CUSDt"}}, "borrowPaused"]`.
  Enumerable maps support `sizeEquals`; listing two markets can be expected and
  verified instead of rejected. Big-map reads use the same pinned block.
  For actual FA2 assets, verify token metadata at the expected token ID and the
  market's `fa2_TokenAddress`/`tokenId` links. FA2 metadata bytes `"36"` encode `"6"` decimals;
  these values are read through the Michelson interface.
- Each assertion has `path` and exactly one of `equals`, `min`, `max`,
  `sizeEquals`, `maxAgeSeconds`. Write chain integers as decimal strings.
  `maxAgeSeconds` checks Unix seconds/ISO timestamps against the snapshot's
  timestamp and rejects future values as well as stale ones.
- `views` contains `{name, input, assertions}` for read-only Michelson views,
  with raw Micheline inputs/results. Optional `source` is a public address or
  `$ref`; the default is `OriginatorAddress`. Price/age assertions can inspect
  paths such as `["args", "1", "int"]` and `["args", "0", "string"]`.
- EVM `calls` contains `{data, assertions}` and only performs `eth_call`.
  `slots` contains `{slot, assertions}` for `eth_getStorageAt`, including Pyth proxy
  implementation-slot checks. `{"word": N}` selects a static 32-byte ABI word;
  add `"signed": true` for signed int256. For Pyth's price tuple, word 0 can be
  required positive and word 3 checked with `maxAgeSeconds`. Empty paths compare
  the entire raw result. The checker does not guess Pyth ABI or proxy slots.
- Optional `accounts: ["UpdaterAddress"]` explicitly identifies non-deployment
  public account references. EVM accounts must have empty bytecode, so a contract
  cannot be silently excluded by labelling it an account. Contract accounts must
  be described as contracts.

Every contract is checked at one snapshot. Michelson reads and views use its
block **hash**, with no fallback to `head`. Etherlink EVM reads use the common
block level; its hash is checked again after verification to detect snapshot
changes. Missing archive data fails rather than weakening the checks.

An existing `deployment-state.json` is checked for unresolved/mismatched stages
and conflicting artifact hashes. It is not mandatory for legacy deployments;
absence is recorded, not represented as proof of origination confirmation.
The same `pipeline.lock` prevents concurrent deployment/recovery/checking of a
run. Inputs and artifacts are never rewritten.

A new `postdeploy-check-<uuid>.json` is saved beside the manifest. Optional
`--output /path/to/new-result.json` selects a new filename; existing files and
reserved manifest/checks/journal/lock filenames are protected. The output
directory must already exist. Reports include input/artifact hashes, inventory,
RPC snapshot and individual PASS/FAIL results. Local/RPC prerequisites stop
dependent checks; contract failures do not hide results for other contracts.
Only overall PASS exits `0`; all failures exit nonzero.

Expected state is authored/reviewed independently, not learned from the very
chain state being verified. This checks deployment integrity and declared
configuration; it does not prove FA2 transfer/accounting behavior, run Pyth
price_pusher, or replace live market E2E.

#### Scope of this pipeline stage

This stage provides market-independent core orchestration: isolated manifests,
fresh compilation, dependency ordering, artifact verification and origination
resume/recovery. It does not choose token addresses, create markets or apply
market parameters. FA2 market configuration, price_pusher operations and live
end-to-end testing belong to separate changes. Token-specific readiness checks
are not part of this stage.

Before listing an underlying, complete the [market listing checklist](docs/MarketListingChecklist.md). In particular, this cash-accounting design supports only exact-transfer underlyings.

To compile and deploy all contracts at once:
1. Configure parameters for contracts compilation in [Config.json](deploy/compile_targets/Config.json). Reffer to [Compilation arguments](https://github.com/RSerhii/TezFin/wiki/Compilation-arguments)
2. The deployer is configured for Tezos X Previewnet in [config.json](deploy/deploy_script/config.json). Keep only the public deployment address there; provide the matching private key from your shell (never commit it):
```sh
export TEZOS_PRIVATE_KEY='edsk...'
```
   Before deploying to a different network or with a different deployment account, update
   `originator.pkh` (and `tezosNode` / `chainId`) in `config.json` to match the target. This is an
   intentional manual step: the deployer will refuse to run if the signing key does not match the
   configured `originator.pkh`, so committing the wrong address is a safe failure, not a silent one.
   Alternatively, set `TEZOS_MNEMONIC` for a standard Tezos wallet seed phrase (and `TEZOS_MNEMONIC_PASSWORD` only if your wallet used one). The default derivation path is `44'/1729'/0'/0'`; override it with `TEZOS_DERIVATION_PATH` if needed. Legacy fundraiser accounts additionally require `TEZOS_FUNDS_EMAIL` and `TEZOS_FUNDS_PASSWORD`. The signer must match `originator.pkh` and have Previewnet XTZ.
   Previewnet fee estimates can change between simulation and injection; the deployer applies a 20% fee margin. Override it only when needed with `TEZOS_FEE_SAFETY_MULTIPLIER`.
3. Install deployment dependencies
```sh
cd deploy/deploy_script
npm install
npm run check
npm run prepare:deploy
```
4. Run the deployment script for the target network:
   - Previewnet:
     ```sh
     ./deploy/shell_scripts/deploy_previewnet.sh ~/smartpy-cli/SmartPy.sh
     ```
   - Mainnet (see [Mainnet Deployment](#mainnet-deployment) below before running this):
     ```sh
     MAINNET_DEPLOY_CONFIRM=yes ./deploy/shell_scripts/deploy_mainnet.sh ~/smartpy-cli/SmartPy.sh
     ```

> To deploy a specific contract run the corresponding script in [shell_scripts](deploy/shell_scripts)

### Mainnet Deployment

`deploy_mainnet.sh` is a separate, stricter profile from `deploy_previewnet.sh`:

- It never runs `CompileTestData.py` — no mock tokens or mock oracle are ever compiled or
  originated on this path.
- It refuses to run unless `deploy_script/config.json` declares `networkProfile: "mainnet"` **and**
  the connected RPC reports a known mainnet chain id (`assert_network.js`). It also exports
  `DEPLOY_MANIFEST=TezFinBuild/deploy_result/deploy.mainnet.json` at the top of the script (unless
  already set) so every step — the plan/preflight check, `prepare.js`, `deploy.js`, and the SmartPy
  compile targets — reads and writes the exact same manifest file.
- Before touching the manifest at all, it runs `mainnet_preflight.js`, which requires the manifest to
  already contain vetted, on-chain-verified canonical addresses for `PriceOracle`, `USDt`, and `tzBTC`
  (checked both against an on-chain existence check and a required hardcoded allowlist in
  `mainnet_preflight.js`; a missing allowlist entry fails deployment), prints the full deployment plan (network, chain id, manifest,
  canonical inputs, and any addresses already recorded in the manifest), and requires
  `MAINNET_DEPLOY_CONFIRM=yes` to proceed past that point. Only after this passes does `prepare.js` run
  and write `OriginatorAddress` to the manifest — declining confirmation leaves the manifest untouched.
- Before every mainnet origination, the programmatic preflight in `util.js` also runs
  `verify_mainnet_oracle.js`. This applies to both the shell script and raw `node deploy.js` usage and
  rejects missing views, zero prices, stale or future timestamps, and millisecond timestamps.
- After origination it reminds you to complete the [Post-Deployment Admin
  Handoff](#post-deployment-admin-handoff-mainnet) before unpausing any market.

> `USDtz` is intentionally not required by `mainnet_preflight.js`: no compile target in either deploy
> script currently originates a `CUSDtz` market. If a `CUSDtz` market is added to the mainnet pipeline
> later, add `USDtz` back to `REQUIRED_CANONICAL_KEYS` (and to the allowlist) in
> `mainnet_preflight.js`.

### Deployment Manifest

The deploy scripts track originated addresses in a manifest file
([`TezFinBuild/deploy_result/deploy.json`](TezFinBuild/deploy_result/deploy.json) by default). This
file also stores the `chainId` it was created against; the deployer refuses to reuse a manifest
whose `chainId` doesn't match the connected RPC.

- The tracked `deploy.json` is the populated **Previewnet deployment record** and may be committed so
  an interrupted Previewnet deployment can resume. Do not edit or replace its addresses manually:
  existing entries are reused only after each address is verified on-chain (matching code and
  critical storage addresses, plus all immutable IRM rate parameters), never silently. Mainnet
  deployment records must use `deploy.mainnet.json` (or another explicit `DEPLOY_MANIFEST` path) and
  must never be written to `deploy.json`.
- The manifest path resolution is centralized (`resolveDeployResultPath()` in `util.js`, mirrored by
  `Config.py` for the SmartPy side) so every tool agrees on the same file:
  1. `DEPLOY_MANIFEST`, if set, always wins.
  2. Otherwise, the default is derived from `deploy_script/config.json`'s `networkProfile`:
     `deploy.mainnet.json` when it's `"mainnet"`, `deploy.json` otherwise.
  To keep Previewnet and mainnet deployments in fully separate files, set `DEPLOY_MANIFEST` to an
  explicit path before running `npm run prepare:deploy` and the deploy shell scripts, e.g.:
  ```sh
  export DEPLOY_MANIFEST=TezFinBuild/deploy_result/deploy.mainnet.json
  ```
  Never reuse a Previewnet manifest for a mainnet run (or vice versa).
- If you need to restart a deployment from scratch on the same network, delete or rename the
  manifest file first rather than editing it in place.

### PriceOracle Configuration

`TezFinOracle` (and therefore `Comptroller`) requires a `PriceOracle` address in the manifest before
it can be compiled — `CompileTezFinOracle.py` validates this dependency and fails with a clear error
if `PriceOracle` is missing, instead of silently compiling with a stale value. Both deploy scripts
also run `verify_oracle.js` right before compiling `TezFinOracle`, which checks that the configured
`PriceOracle` address actually exists on the connected chain (not just that the manifest key is
present) and fails closed if it does not.

`TezFinOracle` ([`contracts/TezFinOracle.py`](contracts/TezFinOracle.py)) is a thin proxy: it forwards
price lookups to the address stored as `oracle` (the `PriceOracle` from the manifest) and expects that
address to expose the on-chain view `get_price_with_timestamp(string) -> pair(nat, timestamp)` for
symbols such as `XTZUSDT` and `BTCUSDT`. It also has a small admin-controlled override map for assets
the upstream feed does not support (e.g. USD and USDT). `TezFinOracle`'s own `admin` (settable via
`set_pending_admin` / `accept_admin`) controls those overrides and can repoint `oracle` to a different
feed with `set_oracle`.

- **Previewnet**: `CompileTestData.py` compiles and deploys a mock `PriceOracle`
  ([`deploy/test_data/PriceOracle.py`](deploy/test_data/PriceOracle.py)) as part of
  `deploy_previewnet.sh`. This mock is for Previewnet only, is **not** Harbinger — it's a bare
  stand-in that mimics the same `get` callback interface. It has **no administrator check**: its
  `setPrice` entry point can be called by any address to set any price for any asset. Do not treat a
  Previewnet deployment using this mock as representative of mainnet price-feed security.
- **Mainnet**: `deploy_mainnet.sh` never compiles or originates the mock oracle (it does not run
  `CompileTestData.py` at all). Put the exact address of the vetted production Harbinger (or
  Harbinger-compatible) oracle directly under the `PriceOracle` key in the mainnet manifest
  (`DEPLOY_MANIFEST`) before running `deploy_mainnet.sh`; `mainnet_preflight.js` verifies it exists
  on-chain before anything is compiled. The mandatory programmatic deployment preflight executes the
  exact XTZ, USDT, and tzBTC views before origination and rejects zero, stale, or
  future/millisecond timestamps. Document,
  alongside the mainnet manifest, which oracle instance/administrator is being used and who controls
  it — this project does not deploy or administer that upstream feed itself.

### Pyth / NAC Staged Activation Order (Etherlink L2)

`TezFinOracle`'s Etherlink/Pyth upstream lookup
is fail-closed by design: `pythCore`, `pythMaxAgeWord`, and `feedIds` are **not** populated in the
constructor (only a placeholder 60-second `pythMaxAgeWord` is), so `getPrice`/`getValidatedPrice`
reject every non-override asset until an admin finishes configuring them. The following order is
mandatory and must be reproduced by the deployment runner and any governance payload:

```text
originate TezFinOracle
  -> setPythCore(pythCoreEvmAddress)
  -> setPythMaxAge(maxAgeWord)
  -> setFeedIds([{asset, feedId, targetDecimals, maxConfidenceBps}, ...])
  -> configurePriceBounds(...)   (per Comptroller/cToken)
  -> configureMaxPriceAge(...)   (per Comptroller)
  -> enable market (supportMarket / unpause)
```

If a step is skipped, `getPrice`/`getValidatedPrice` fails closed with a specific error instead of
silently returning stale or zero data:

| Skipped step | `getPrice` / `getValidatedPrice` error |
|---|---|
| `setFeedIds` for the asset | `UNSUPPORTED_PYTH_ASSET` |
| `setPythCore` | `PYTH_CORE_NOT_CONFIGURED` |
| `configurePriceBounds` | `PRICE_BOUNDS_NOT_CONFIGURED` |
| `configureMaxPriceAge` | `MAX_PRICE_AGE_NOT_CONFIGURED` |

This order and every error in the table above are covered by
[`contracts/tests/TezFinOracleTest.py`](contracts/tests/TezFinOracleTest.py).

### Pyth confidence and proxy risk policy

Each Pyth feed carries its own mandatory confidence limit (`maxConfidenceBps`), stored as
part of that feed's `setFeedIds` entry. There is no shared/implicit fallback limit: a feed
cannot be pinned at all without an explicit basis-points value in `(0, 10000]`
(`INVALID_PYTH_CONFIDENCE_LIMIT` otherwise -- `0` is rejected too, since it would make the
feed permanently unusable rather than "unconfigured"), and `getPrice` rejects a quote as
`EXCESSIVE_PYTH_CONFIDENCE` whenever `conf * 10000 > rawPrice * maxConfidenceBps` for that
feed.

The limits below are **proposed TezFin starting policy values**, not Pyth-prescribed
defaults, and are not a substitute for measured confidence/price ratios:

| Feed | Limit | Basis points |
|---|---:|---:|
| BTC/USD | 0.25% | 25 |
| XTZ/USD | 0.50% | 50 |
| USDT/USD | 0.10% | 10 |

No feed/market may be activated on mainnet using these starting values alone; final
production approval requires empirical per-feed confidence/price ratio measurements
and explicit governance sign-off. `tzBTC-USD` inherits BTC/USD's limit and
`USDtz-USD`/`USDt-USD` inherit USDT/USD's limit, since they resolve to the same underlying
feed (see proxy policy below).

`deploy/deploy_script/configure_pyth_oracle.js` enforces this at the deployment-tooling
level: it reads `maxConfidenceBps` from the manifest's `PythConfidenceLimitsBps` (never
hard-coded in the script) and refuses to run `setFeedIds` unless the manifest also sets
`PythConfidenceLimitsApproved: true`. On the mainnet network profile there is no override.
On any other profile, a one-off smoke test may bypass the gate with
`ALLOW_UNAPPROVED_CONFIDENCE_LIMITS=1`, which prints a loud warning and must never be
treated as governance approval.

The L2 asset mappings below are explicit proxies, not independent price feeds:

- `tzBTC-USD` uses the BTC/USD Pyth feed. This does not detect a tzBTC/BTC depeg.
- `USDtz-USD` and `USDt-USD` use the USDT/USD Pyth feed. This does not prove or
  detect a USDtz/USDT or USDt/USDT peg failure.

These proxy mappings must be treated as a governance and risk-policy decision;
they are not evidence that the wrapped asset maintains its intended peg.

### Rejected quotes and proxy-market activation policy

`TezFinOracle` fails closed on stale, malformed, future, non-positive, out-of-range,
or excessive-confidence Pyth quotes. The resulting behavior is operation-specific:

| Operation/path | Behavior when a required quote is rejected |
|---|---|
| Mint | Fails during the price/liquidity refresh path; no market action is authorized. |
| Borrow | Fails during the required price/liquidity refresh path; no borrow is authorized. |
| Redeem | Fails when the required account snapshot/liquidity path cannot be refreshed. |
| Repay | Remains available as a recovery operation; it does not require a new collateral price. |
| Liquidation | Fails when the borrower liquidity snapshot cannot be refreshed or is invalid. |
| Transfer | Fails when the transfer requires a collateral/liquidity check that cannot be refreshed. |

Repayment remaining available is intentional: it lets users reduce debt during an oracle
incident. It must not be interpreted as proof that collateral valuation is available. A
liquidation cannot use a stale or invalid liquidity snapshot, and must wait for a successful
price/liquidity refresh.

The `tzBTC -> BTC/USD` and `USDtz/USDt -> USDT/USD` mappings do not authorize those proxy
markets for production. Before activation, each proxy market requires a separate governance
approval recording:

- the approved underlying feed and confidence limit;
- price bounds and maximum-change policy;
- an independent depeg monitor for `tzBTC/BTC`, `USDtz/USDT`, or `USDt/USDT`;
- alert and emergency actions, including pausing new mint/borrow and any additional
  price-dependent actions required by governance;
- the accountable owner and approval record.

Until those conditions are approved and verified, proxy-priced markets remain disabled even
if the underlying Pyth feed is fresh and within its confidence limit.

## Post-Deployment Admin Handoff (Mainnet)

After origination, every contract (`Governance`, `TezFinOracle`) is initially administered by the
deployer account (`OriginatorAddress`). Before any market is unpaused or opened to real users, the
protocol admin rights **must** be handed off to the production multisig. This is currently a manual
process:

1. Keep all markets paused until the handoff below is fully verified.
2. On `Governance`, call `setPendingGovernance(<multisig address>)` from the deployer account.
3. From the multisig, call `acceptGovernance()` on `Governance` to finalize the transfer.
4. On `TezFinOracle`, call `set_pending_admin(<multisig address>)` from the deployer account, then
   have the multisig call `accept_admin()` to finalize the transfer.
5. Verify the exact final on-chain storage (e.g. via a block explorer or a Taquito script):
   - `Governance.administrator` is the production multisig.
   - `TezFinOracle.admin` is the production multisig.
   - `Comptroller.administrator` is the `Governance` contract address.
   - Every ꜰToken's `administrator` is the `Governance` contract address.
   - `pendingAdministrator` is `None` on `Governance`, `Comptroller`, and every ꜰToken, and
     `TezFinOracle.pendingAdmin` is `None`.
   - The deployment wallet is absent from all administrator and pending-administrator fields and
     retains no administrative authority.
6. Only unpause markets after every check in step 5 passes.

Note: `Comptroller` and every ꜰToken market are administered *through* `Governance`
(`Governance.setContractGovernance` / `acceptContractGovernance` act as a proxy for their
`setPendingGovernance` / `acceptGovernance` entry points). Once `Governance` itself is controlled by
the production multisig (steps 2-3), the multisig automatically controls Comptroller and every
ꜰToken through it — there is no separate handoff needed for those contracts, only the on-chain
verification in step 5.

## Contract addresses and RPC consumers

| Consumer | RPC/address binding |
|---|---|
| Core deployment, compiler and recovery | Selected public profile and run manifest; existing chain, code and role-bound storage checks remain in force |
| Frontend and Beacon | Selected browser profile's Michelson RPC; profile chain checked before wallet operations |
| Shared contract readers | Explicit HTTP(S) RPC and checksum-valid Michelson contract address; toolkit and contract caches remain RPC-specific |
| Comptroller, market and account reads | RPC chain checked against the registry before contract reads; account collateral checks do not suppress a network mismatch |
| PriceFeed | Previewnet storage fallback selected explicitly by `Network.Previewnet`, never by an RPC hostname substring |
| Pyth `collect-onchain` measurement | Explicit Etherlink profile's EVM RPC and actual EVM chain ID; rejects conflicting `PYTH_EVM_RPC` |
| Read-only oracle verifiers | Intended profile, actual Michelson chain and manifest binding checked before contract views |
| Legacy `postdeploy` | Rejects an explicit Etherlink profile before wallet restoration and rejects either actual Etherlink chain, including custom RPC URLs, before sending |

`ProtocolAddresses.chainId` can explicitly bind a registry to its deployment
chain. Legacy Mainnet and Shadownet retain their known chain bindings; legacy
Shadownet is the historical name for `NetXtLrzvQDobza`, not a new L2 registry.
Other registries must declare `chainId` before use on Etherlink or L1 Mainnet.
This does not add L2 markets or change interest-rate annualization.
Checks validate network binding and address format, not a future market's
deployment, ABI or token behavior; those require the actual deployment.

For explicitly selected Etherlink profiles, `collect-onchain` follows
`TEZFIN_EVM_RPC` through the resolved profile configuration. Its old
`PYTH_EVM_RPC` override may only identify that same endpoint. Without an explicit
Etherlink profile, its legacy RPC selection is unchanged.
The existing read-only Michelson tools retain their `TEZOS_RPC` option, but
wrong-chain overrides cannot pass the oracle verifiers or L2 origination estimator.

The old `postdeploy` package is not the L2 deployment path: it contains fake
minting, fixed-price overrides and legacy address parsing. Its keyless network
guard tests can be run with `npm run test:network --prefix postdeploy`.
Do not use its existing `npm test` command as a unit test: it runs the legacy
deployment entrypoint.


## Build and Run UI

### Wallet identity foundation for the Michelson application

The canonical application user is **the implicit Tezos wallet address on the
selected Michelson network**, obtained through Beacon. The same address on a
different network is not the same protocol account. The frontend keeps account
reads and prepared operations tied to that wallet session, including its network
and wallet connection; switching or disconnecting invalidates prepared actions.
For a custom network, both the app and wallet must identify the configured
Michelson RPC. Two missing RPC URLs do not establish a matching network.

The current wallet entrypoint accepts valid implicit `tz...` addresses, not
EVM `0x...` addresses, originated `KT1...` accounts or contract aliases.
An operation explicitly composed for a different `source` is rejected before
estimation rather than silently rewritten. Accepted batches use the captured
Tezos address as their source and revalidate the session before submission.
This keeps the displayed borrower/collateral owner and signing account aligned.

| Address/credential | Role |
|---|---|
| Connected implicit Tezos address | Application user and signer for Michelson operations |
| Pyth price_pusher EVM key / Pyth API key | Off-chain Pyth operator credentials; never frontend user identity or browser configuration |

The application user remains the connected Michelson wallet. ERC-20 USDt is held
at that user's kernel-resolved EVM alias; the separate CERC20 market's alias is
the spender and custodian. Approvals must target that market alias, not a separate
EVM wallet or the gateway. The frontend composes native alias registration,
exact-amount NAC approvals and CERC20 mint/repay in one atomic batch, resetting
allowance before approving and again after the market operation. price_pusher operates
separately from users' supply/borrow/repay transactions.

The Etherlink profile setup below uses this identity foundation. Existing L1 and
Previewnet network selection is preserved. Pairing an actual external wallet
and signing remain operator-run checks; automated tests do not claim those steps
have been performed.

### Etherlink frontend profiles and Beacon networks

The public browser profiles are defined in
[`src/ui/src/networkConfig.js`](src/ui/src/networkConfig.js). Their chain IDs,
RPCs and explorers match the deployment registry, with an automated parity test.
They contain no deployment account, market contract address or private setting.
Existing legacy configuration JSON is unchanged.

| Browser profile | Beacon network | Michelson chain ID | Michelson / EVM explorer |
|---|---|---|---|
| `etherlink-mainnet` | custom, Etherlink Mainnet | `NetXohUVN5QWR4f` | `https://etherlink.tzkt.io` / `https://explorer.etherlink.com` |
| `etherlink-shadownet` | custom, Etherlink Shadownet | `NetXtLrzvQDobza` | `https://shadownet.etherlink.tzkt.io` / `https://shadownet.explorer.etherlink.com` |

Beacon receives the selected profile's **Michelson RPC**, not the EVM RPC and
not the Tezos L1 RPC. Before restoring/connecting an account, estimating an
operation, or handing a prepared batch to Beacon, the browser checks
`GET /chains/main/chain_id` against that profile. Wrong chain IDs, HTTP failures
and a 20s request timeout are surfaced as errors; the wallet permission request
or transaction handoff does not proceed. Disconnect remains available without
requiring a successful RPC query.

L2 builds retain the original dashboard layout, navigation, composition panels,
market tables and modal components. The same application uses the selected L2
profile and Beacon custom network; there is no replacement network-only page.
Etherlink Shadownet selects the checked XTZ/CERC20 deployment in
[`etherlinkShadownetAddresses`](src/util/src/const.ts), run
`etherlink-shadownet-20261203T084216Z` ([public manifest](docs/deployments/etherlink-shadownet-20261203T084216Z/manifest.json),
[checker results and source revision](docs/deployments/etherlink-shadownet-20261203T084216Z/checker-results.json)).
All 17 configuration stages were confirmed; the checker passed at block
`7668317` before market activation. The saved SmartPy code and initial storage
for all eight contracts were reproduced byte-for-byte from
[`40458f3`](https://github.com/StableTechnologies/TezFin/commit/40458f3624b6f9bf3ba4abc6883aec15a44f4848).
Runs `etherlink-shadownet-20261201-e2e` and `etherlink-shadownet-20261201-tz`
are earlier deployments with different contracts. In particular, the
15-stage result for `20261201-tz` and receipts from either earlier deployment
are not evidence for the current dashboard contracts.
It lists only XTZ and the selected 6-decimal mock USDt. Mainnet remains explicitly
unconfigured (`null`), never a copy of L1 or Shadownet addresses. Legacy L1/Previewnet
registries and FA1.2/FA2 token paths remain separate.

The dashboard reads current market pauses/caps and native balances. ERC-20
balances and allowance belong to kernel-resolved aliases, using Michelson views
without unsupported `source`/`payer` fields. The owner alias is resolved with
`ERC20Nac.ResolveAlias` (NAC helper view `resolveAlias`); the dashboard does not
display it. Funding a separate EVM wallet does not fund this owner alias.

Missing/stale Etherlink oracle prices are explicit `null` values (the reason is
logged to the browser console), not zero prices or cached overrides. Native amounts and APYs remain
visible; affected USD values, aggregate valuations, borrowing and collateral
controls are unavailable. Supply does not require an oracle price. For withdrawals
the frontend rereads every configured market's borrow principal: only a verified
debt-free account can omit the oracle-dependent liquidity update. Contract pause,
balance, cap and solvency checks still apply; a failed debt/balance read is not zero.
Other networks retain their existing oracle-failure behavior.

Confirmed transactions reload the on-chain market policy as well as balances/prices. Etherlink success notifications
require all included manager operations and internal operations to be `applied`.

From the repository root, after building the shared utility package:

```sh
npm run build --prefix src/util
npm run start:etherlink-shadownet --prefix src/ui
# Or, for the Mainnet L2 profile:
npm run start:etherlink-mainnet --prefix src/ui
```

Production builds:

```sh
npm run build:etherlink-shadownet --prefix src/ui
npm run build:etherlink-mainnet --prefix src/ui
```

Both use `REACT_APP_ENV` at **build/start time**; changing deployment
`TEZFIN_*` environment variables does not rewrite a built browser bundle.
Public endpoint changes belong in the browser profile and require a rebuild.
Never put private keys, mnemonics or Pyth API tokens in `REACT_APP_*` variables:
browser build-time values are public.

For the first local UI E2E:

1. Connect the native Michelson wallet on the custom **Etherlink Shadownet** RPC.
2. The checked deployment is paused. Starting the frontend never changes those
   flags; an operator must separately authorize test-only mint/redeem activation.
   Keep borrowing, liquidation and global cToken transfers paused.
3. Resolve the account's **owner alias** with `ERC20Nac.ResolveAlias` and fund it,
   not the market spender or an unrelated EVM wallet. The selected mock's public `mint(address,uint256)` can
   fund that alias; this is test funding, not issuer-backed collateral.
4. Refresh, supply a small amount of XTZ/USDt, check wallet and supplied amounts,
   then withdraw partially and fully. The USDt supply/repay batch handles
   registration and exact allowance; there is no FA2 operator approval or EVM login.
   The protected USDt market requires `mint(amount, minShares)` and the dashboard
   limits slippage, including share rounding, to 10 bps against its pre-submit
   quote. Point the dashboard at a deployment with this ABI before testing
   USDt supply. Do not transfer USDt directly to the market: unsolicited
   transfers are not withdrawable through the market and do not mint shares or
   change the supplier exchange rate.
5. Check receipt status and balances after each wallet-signed operation. Supply
   caps and the configured pauses remain authoritative. Restore test pauses and
   rerun the configured/paused deployment checker after draining test deposits.

Without a valid XTZ/USD feed this is cash-flow E2E, not proof of collateralized
borrow/repay, liquidation or full lending E2E. No alternate feed is relabelled as
XTZ and the frontend does not install an oracle override.

The original `start`, `mainnet`, `previewnet` and `build` commands retain their
legacy meaning. Unknown environment names fail rather than falling back to L1.
This step does not submit Pyth updates, transfer tokens or enable markets.
Pyth updates are handled separately by the upstream price_pusher; user-facing
the lending entrypoints remain on Michelson; ERC-20 underlying movements cross NAC.

1. Build Util

```sh
cd src/util
npm install
```

2. Build UI
```sh
cd src/ui
npm install
npm run build
```

3. Run

```sh
cd src/ui
npm start
```
