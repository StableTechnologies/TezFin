"""Compile both complete Etherlink profiles and validate real SDK configuration payloads."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[3]
TARGETS = (
    "TezFinOracle", "Governance", "Comptroller", "ERC20NacHelper",
    "CXTZ_IRM", "CERC20_IRM", "CXTZ", "CERC20",
)
SDK_CHECK = r"""
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { TezosToolkit } = require('./deploy/deploy_script/node_modules/@taquito/taquito');
const core = require('./deploy/deploy_script/etherlink_core');
const protocol = require('./deploy/deploy_script/etherlink_protocol');
const { assertState } = require('./deploy/deploy_script/check_deployment');
const { resolveArtifactPaths, measureOriginationSize } = require('./deploy/deploy_script/measure_origination_size');
const { extractAddressBindings, diffAddressBindings } = require('./deploy/deploy_script/util');
const directory = process.argv[1];
const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json')));
const scripts = {}, state = {}, byAddress = {}, decoded = {};
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function entrypoints(type, result = {}) {
    const name = type.annots?.find((value) => value.startsWith('%'));
    if (name) result[name.slice(1)] = type;
    else if (type.prim === 'or') for (const child of type.args) entrypoints(child, result);
    return result;
}
(async () => {
    for (const target of protocol.TARGETS) {
        const files = resolveArtifactPaths(path.join(directory, target, target));
        scripts[target] = {
            code: JSON.parse(fs.readFileSync(files.contractPath)),
            storage: JSON.parse(fs.readFileSync(files.storagePath)),
        };
        byAddress[manifest[target]] = target;
        const size = await measureOriginationSize(files);
        assert.ok(size.opSize <= 32768, `${target} size ${size.opSize}`);
        console.log(`[SIZE] ${manifest.networkProfile} ${target}: ${size.opSize}/32768 B`);
        state[target] = { status: 'deployed', address: manifest[target], artifact: {
            target, preview: false, ...files, contractSha256: sha(files.contractPath),
            storageSha256: sha(files.storagePath), binding: core.artifactBinding(manifest, target),
        }};
    }
    if (manifest.networkProfile === 'etherlink-shadownet') {
        const compiledMarket = await core.compileTarget(manifest,'CERC20',directory);
        core.artifactFiles(compiledMarket,'CERC20',directory,manifest);
    }
    const tezos = new TezosToolkit(manifest.network);
    tezos.rpc.getChainId = async () => manifest.chainId;
    tezos.rpc.getContract = async (address) => ({ script: scripts[byAddress[address]] });
    tezos.rpc.getScript = async (address) => scripts[byAddress[address]];
    tezos.rpc.getStorage = async (address) => scripts[byAddress[address]].storage;
    tezos.rpc.getEntrypoints = async (address) => ({
        entrypoints: entrypoints(scripts[byAddress[address]].code.find((item) => item.prim === 'parameter').args[0]),
    });
    const abstractions = {};
    for (const target of protocol.TARGETS) {
        abstractions[target] = await tezos.contract.at(manifest[target]);
        decoded[target] = abstractions[target].schema.Execute(scripts[target].storage);
    }
    const mintType = (target) => entrypoints(scripts[target].code.find((item) => item.prim === 'parameter').args[0]).mint;
    assert.equal(mintType('CERC20').prim, 'pair');
    assert.deepEqual(mintType('CERC20').args.map((item) => item.prim), ['nat', 'nat']);
    assert.equal(mintType('CXTZ').prim, 'pair');
    assert.deepEqual(mintType('CXTZ').args.map((item) => item.prim), ['nat', 'nat']);
    const reanchor = abstractions.Governance.methodsObject.reanchorPrice({
        comptroller: manifest.Comptroller,
        quote: { cToken: manifest.CXTZ, expectedPrice: '850000' },
    }).toTransferParams();
    assert.equal(reanchor.parameter.entrypoint, 'reanchorPrice');
    const aliases = new Map(protocol.TARGETS.concat('OriginatorAddress').map((name) =>
        [manifest[name], crypto.createHash('sha256').update(manifest[name]).digest('hex').slice(0,40)]));
    const resolveAlias = async (_, address) => aliases.get(address);
    const stages = await protocol.configurationStages(manifest, { resolveAlias });
    for (const stage of stages) {
        const params = abstractions[stage.contract].methodsObject[stage.entrypoint](stage.args).toTransferParams();
        assert.equal(params.parameter.entrypoint, stage.entrypoint);
        assert.equal(params.to, manifest[stage.contract]);
        assert.equal(params.amount, 0);
    }
    // Apply the declared expected configuration to offline decoded artifacts.
    const p = manifest.ProtocolParameters, oracle = decoded.TezFinOracle, cmp = decoded.Comptroller;
    oracle.pythCore = manifest.PythCore;
    oracle.pythMaxAgeWord = BigInt(p.maxPriceAgeSeconds).toString(16).padStart(64,'0');
    oracle.maxPriceAge.set(manifest.Comptroller, p.maxPriceAgeSeconds);
    for (const [asset, feed] of Object.entries(p.feeds)) oracle.feedIds.set(asset, {
        feedId: feed.feedId.slice(2), targetDecimals: asset === 'BTC' ? 8 : 6, maxConfidenceBps: feed.maxConfidenceBps,
    });
    for (const [symbol, target] of [['XTZ','CXTZ'],['USDT','CERC20']]) {
        const market = p.markets[symbol], address = manifest[target];
        cmp.marketNameToAddress.set(`${symbol}-USD`, address);
        cmp.seizeEligible.set(address, symbol === 'XTZ');
        cmp.markets.set(address, { isListed: true, name: symbol, priceExp: '1000000000000',
            collateralFactor: market.collateralFactorMantissa, supplyCap: market.supplyCap, borrowCap: market.borrowCap,
            mintPaused: true, borrowPaused: true, redeemPaused: true, liquidatePaused: true,
            price: '0', updateLevel: '0', priceTimestamp: '1970-01-01T00:00:00Z',
        });
        oracle.priceBounds.set({ 0: manifest.Comptroller, 1: address }, { cToken: address, ...market.priceBounds });
    }
    for (const address of [manifest.CERC20, manifest.OriginatorAddress, manifest.Governance])
        decoded.CERC20.evmAliases.set(address, aliases.get(address));
    tezos.contract.getStorage = async (address) => decoded[byAddress[address]];
    const configuration = { intent: protocol.configurationDigest(manifest), stages:
        Object.fromEntries(stages.map((stage) => [stage.id,{ status:'confirmed',
            operationHash:'op4Jv8xz8HwhCdbHsM1sWEAihGTS2jHGFkp6Mj1mvb1FD2zUB3U' }])) };
    fs.writeFileSync(path.join(directory,'deployment-state.json'),JSON.stringify(state));
    fs.writeFileSync(path.join(directory,'configuration-state.json'),JSON.stringify(configuration));
    for (const stage of stages) await protocol.verifyStage(tezos,manifest,stage);
    const file = await protocol.exportChecks(manifest,directory,{createToolkit:()=>tezos,resolveAlias});
    const checks = JSON.parse(fs.readFileSync(file));
    assert.deepEqual(Object.keys(checks.contracts).sort(),[...protocol.TARGETS,'USDt','PythCore','PythCoreImplementation'].sort());
    const implementation = manifest.ProtocolParameters.externalImplementations.PythCore;
    assert.deepEqual(checks.contracts.PythCore.slots[0].assertions,[{path:[{word:0}],equals:BigInt(implementation).toString()}]);
    assert.equal(checks.contracts.PythCoreImplementation.address,implementation);
    assert.equal(checks.contracts.PythCoreImplementation.codeSha256,manifest.ProtocolParameters.externalCodeHashes.PythCoreImplementation);
    for (const target of protocol.TARGETS) {
        const spec = checks.contracts[target];
        if (spec.storage) await assertState(decoded[target],spec.storage,manifest,0);
    }
    const expected = JSON.parse(fs.readFileSync(checks.contracts.Comptroller.expectedStorage.path));
    const schema = abstractions.Comptroller.schema;
    assert.equal(schema.Execute(expected).marketNameToAddress.size,2);
    const type = scripts.Comptroller.code.find((item)=>item.prim==='storage').args[0];
    function allocatedBigMaps(type,data) {
        if(type.prim==='big_map') return {int:'0'};
        if(type.prim==='pair') return {...data,args:data.args.map((value,index)=>allocatedBigMaps(type.args[index],value))};
        return data;
    }
    const expectedBindings = extractAddressBindings(allocatedBigMaps(type,expected));
    const actualBindings = extractAddressBindings(allocatedBigMaps(type,schema.Encode(decoded.Comptroller)));
    assert.equal(diffAddressBindings(expectedBindings,actualBindings).length,0);
    console.log(`[PASS] ${manifest.networkProfile}: all targets, SDK payloads, configured-state checks and exported baseline`);
})().catch(error=>{console.error(error);process.exitCode=1;});
"""


def main():
    smartpy = Path(sys.argv[1] if len(sys.argv) > 1 else "~/smartpy-cli/SmartPy.sh").expanduser()
    with tempfile.TemporaryDirectory(prefix="tezfin_full_compile_") as temporary:
        for profile in ("etherlink-shadownet", "etherlink-mainnet"):
            directory = Path(temporary) / profile
            directory.mkdir()
            raw = subprocess.check_output([
                "node", "-e",
                "console.log(JSON.stringify(require('./deploy/deploy_script/test/fixtures/full_protocol').manifest(process.argv[1],true)))",
                profile,
            ], cwd=ROOT, text=True)
            manifest = directory / "manifest.json"
            manifest.write_text(raw, encoding="utf-8")
            for target in TARGETS:
                flags = ["--erase-comments", "--erase-var-annots", "--initial-cast"] if target in ("Comptroller", "CXTZ") else []
                subprocess.run([
                    str(smartpy), "compile", "deploy/compile_targets/CompileEtherlinkProtocol.py",
                    str(directory / target), "--protocol", "kathmandu", *flags,
                ], cwd=ROOT, env={
                    **os.environ, "TEZFIN_NETWORK_PROFILE": profile, "TEZFIN_CORE_TARGET": target,
                    "DEPLOY_MANIFEST": str(manifest),
                }, check=True)
            subprocess.run(["node", "-e", SDK_CHECK, str(directory)], cwd=ROOT,
                           env={**os.environ, "SMARTPY_CLI": str(smartpy)}, check=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
