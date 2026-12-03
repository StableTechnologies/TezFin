const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { TezosToolkit } = require('@taquito/taquito');
const { validateKeyHash, validateContractAddress, validateOperation, ValidationResult } = require('@taquito/utils');
const {
    config, createTezosClient, deployMichelsonContract, verifyExistingContract, michelineScriptEqual, micheline_equal,
    withDeploymentLock, BeforeBroadcastError,
} = require('./util.js');
const { getNetworkProfile, checkNetworkExpectation, resolveNetworkConfig, validateRpcUrl } = require('./network_profiles.js');
const { assertNetwork } = require('./assert_network.js');
const { measureOriginationSize, resolveArtifactPaths, DEFAULT_MAX_TOTAL_BYTES } = require('./measure_origination_size.js');
const protocol = require('./etherlink_protocol.js');

const ROOT = path.resolve(__dirname, '../..');
const TARGETS = ['TezFinOracle', 'Governance', 'Comptroller'];
const PLACEHOLDER = 'KT1ENe4jbDE1QVG1euryp23GsAeWuEwJutQX';
const SMARTPY_VERSION = 'SmartPy Version: 0.16.0';
const SHA256 = /^[a-f0-9]{64}$/;
const FAILED_STATUSES = ['failed', 'backtracked', 'skipped'];
const COMMIT = /^[a-f0-9]{40}$/;

function readJson(file) {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJson(file, value) {
    const temporary = `${file}.${process.pid}.tmp`;
    const descriptor = fs.openSync(temporary, 'wx', 0o600);
    try {
        fs.writeFileSync(descriptor, `${JSON.stringify(value, null, 2)}\n`);
        fs.fsyncSync(descriptor);
    } finally {
        fs.closeSync(descriptor);
    }
    fs.renameSync(temporary, file);
}

function hash(file) {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function compilerIdentity(executable) {
    const root = path.dirname(executable);
    const files = [];
    function walk(directory) {
        for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name === b.name ? 0 : 1)) {
            const file = path.join(directory, entry.name);
            if (entry.isDirectory()) walk(file);
            else if (entry.isFile()) files.push([path.relative(root, file), hash(file)]);
            else if (entry.isSymbolicLink()) {
                const link = fs.readlinkSync(file);
                const relative = path.relative(root, fs.realpathSync(file));
                if (path.isAbsolute(link) || relative === '..' || relative.startsWith(`..${path.sep}`)) {
                    throw new Error('Mainnet compiler installation contains a link outside its tree');
                }
                files.push([path.relative(root, file), { link }]);
            } else throw new Error('Unsupported file in the Mainnet compiler installation');
        }
    }
    const version = execFileSync(executable, ['--version'], { encoding: 'utf8' }).trim();
    if (version !== SMARTPY_VERSION) throw new Error(`Mainnet compilation requires ${SMARTPY_VERSION}`);
    walk(root);
    return { version, sha256: approvalHash([path.basename(executable), files]) };
}

function approvalHash(values) {
    return crypto.createHash('sha256').update(JSON.stringify(values)).digest('hex');
}

function artifactApprovalDigest(manifest, artifact) {
    if (artifact?.preview !== false || !COMMIT.test(artifact.sourceCommit ?? '') ||
        artifact.compiler?.version !== SMARTPY_VERSION ||
        ![artifact.compiler.sha256, artifact.manifestSha256, artifact.contractSha256, artifact.storageSha256]
            .every((value) => SHA256.test(value ?? ''))) {
        throw new Error('Mainnet requires a non-preview artifact with reviewed source, compiler, code and storage hashes');
    }
    return approvalHash(['mainnet-origination-v1', protocol.approvalDigest(manifest), artifact.target,
        artifact.binding, artifact.sourceCommit, artifact.compiler.version, artifact.compiler.sha256,
        artifact.manifestSha256, artifact.contractSha256, artifact.storageSha256]);
}

function verifyApprovedStage(manifest, stage) {
    const expected = artifactApprovalDigest(manifest, stage.artifact);
    if (stage.approval !== expected) throw new Error('Mainnet journal does not contain the exact artifact approval');
    return expected;
}

function configurationApprovalDigest(manifest, runDir, state) {
    return approvalHash(['mainnet-configuration-v1', protocol.configurationDigest(manifest), protocol.TARGETS.map((target) => {
        const stage = state[target];
        if (!manifest[target] || stage?.status !== 'deployed' || stage.address !== manifest[target]) {
            throw new Error(`${target} must have an approved deployment before Mainnet configuration`);
        }
        artifactFiles(stage.artifact, target, runDir, manifest);
        return verifyApprovedStage(manifest, stage);
    })]);
}

function riskValue(value, field, minimum, maximum) {
    if (typeof value !== 'string' || !/^[0-9]+$/.test(value) ||
        BigInt(value) < minimum || BigInt(value) > maximum) {
        throw new Error(`${field} must be an explicit decimal mantissa in ${minimum}..${maximum}`);
    }
}

function validateManifest(manifest) {
    if (manifest.DeploymentScope === 'FULL_PROTOCOL') return protocol.validateManifest(manifest);
    const profile = manifest.networkProfile;
    if (!['etherlink-mainnet', 'etherlink-shadownet'].includes(profile)) {
        throw new Error('Select etherlink-mainnet or etherlink-shadownet explicitly');
    }
    const network = getNetworkProfile(profile);
    if (manifest.DeploymentScope !== 'CORE_ONLY' || manifest.chainId !== network.chainId ||
        manifest.evmChainId !== network.evmChainId) {
        throw new Error('Core manifest scope/network binding does not match the selected Etherlink profile');
    }
    if (validateRpcUrl(manifest.network, 'Manifest Michelson RPC') !== manifest.network ||
        (manifest.evmNode !== undefined && validateRpcUrl(manifest.evmNode, 'Manifest EVM RPC') !== manifest.evmNode)) {
        throw new Error('Manifest RPC endpoints must be normalized without a trailing slash');
    }
    if (validateKeyHash(manifest.OriginatorAddress) !== ValidationResult.VALID) {
        throw new Error('OriginatorAddress must be the public tz address of the deployment operator');
    }
    if (manifest.MarketActivationApproved !== false || manifest.CoreRiskParametersApproved !== false ||
        !Array.isArray(manifest.Markets) || manifest.Markets.length) {
        throw new Error('This pipeline does not approve risk, select markets or activate them');
    }
    const allowed = new Set([
        'networkProfile', 'chainId', 'evmChainId', 'network', 'OriginatorAddress', 'DeploymentScope',
        'MarketActivationApproved', 'CoreRiskParametersApproved', 'CoreRiskParameters', 'Markets', ...TARGETS,
        'evmNode',
    ]);
    if (Object.keys(manifest).some((key) => !allowed.has(key))) {
        throw new Error('Core manifest contains unsupported keys; do not copy L1/token/oracle manifests');
    }
    for (const target of TARGETS) {
        if (manifest[target] !== undefined && validateContractAddress(manifest[target]) !== ValidationResult.VALID) {
            throw new Error(`Invalid ${target} contract address`);
        }
    }
    const risk = manifest.CoreRiskParameters;
    if (!risk || typeof risk !== 'object') throw new Error('CoreRiskParameters is required');
    if (risk.closeFactorMantissa !== null) riskValue(risk.closeFactorMantissa, 'closeFactorMantissa', 1n, 10n ** 18n);
    if (risk.liquidationIncentiveMantissa !== null) {
        riskValue(risk.liquidationIncentiveMantissa, 'liquidationIncentiveMantissa', 10n ** 18n, 2n * 10n ** 18n);
    }
    return network;
}

function selectedTargets(target, manifest) {
    if (manifest?.DeploymentScope === 'FULL_PROTOCOL') return protocol.selectedTargets(target);
    if (target === undefined || target === 'core') return TARGETS;
    if (!TARGETS.includes(target)) throw new Error(`Unknown core target: ${target}`);
    return [target];
}

function requireRisk(manifest, targets) {
    if (targets.includes('Comptroller') &&
        Object.values(manifest.CoreRiskParameters).some((value) => value === null)) {
        throw new Error('Comptroller needs explicit closeFactorMantissa and liquidationIncentiveMantissa; no L1 or test defaults are selected');
    }
}

function createManifest(profile, source, options = {}) {
    if (options.parameters && options.scope !== 'full') throw new Error('--parameters requires --scope full');
    if (options.scope === 'full' &&
        ((options['close-factor-mantissa'] !== undefined && options['close-factor-mantissa'] !== '500000000000000000') ||
         (options['liquidation-incentive-mantissa'] !== undefined && options['liquidation-incentive-mantissa'] !== '1050000000000000000'))) {
        throw new Error('Full protocol liquidation parameters must match the agreed policy');
    }
    const network = resolveNetworkConfig(config, { ...process.env, TEZFIN_NETWORK_PROFILE: profile });
    const manifest = {
        networkProfile: profile, chainId: network.chainId, evmChainId: network.evmChainId,
        network: network.tezosNode, evmNode: network.evmNode,
        OriginatorAddress: source, DeploymentScope: 'CORE_ONLY',
        MarketActivationApproved: false, CoreRiskParametersApproved: false, Markets: [],
        CoreRiskParameters: {
            closeFactorMantissa: options['close-factor-mantissa'] ?? null,
            liquidationIncentiveMantissa: options['liquidation-incentive-mantissa'] ?? null,
        },
    };
    const selected = options.scope === 'full' ? protocol.extendManifest(manifest, options.parameters) : manifest;
    if (options.scope !== undefined && !['core', 'full'].includes(options.scope)) throw new Error('scope must be core or full');
    validateManifest(selected);
    return selected;
}

function artifactBinding(manifest, target) {
    if (manifest.DeploymentScope === 'FULL_PROTOCOL') return protocol.binding(manifest, target);
    return {
        networkProfile: manifest.networkProfile, chainId: manifest.chainId,
        OriginatorAddress: manifest.OriginatorAddress,
        ...(target === 'Comptroller' ? {
            Governance: manifest.Governance, TezFinOracle: manifest.TezFinOracle,
            CoreRiskParameters: manifest.CoreRiskParameters,
        } : {}),
    };
}

function plan(manifest) {
    validateManifest(manifest);
    if (manifest.DeploymentScope === 'FULL_PROTOCOL') return {
        scope: 'FULL_PROTOCOL', networkProfile: manifest.networkProfile, order: protocol.TARGETS,
        rpcEndpoints: { michelson: manifest.network, evm: manifest.evmNode },
        administrator: manifest.OriginatorAddress, marketActivation: 'NOT_INCLUDED_ALL_MARKETS_PAUSED',
        missingInputs: protocol.missing(manifest.ProtocolParameters), approvalDigest: protocol.approvalDigest(manifest),
        parametersApproved: manifest.CoreRiskParametersApproved,
        liquidation: manifest.CoreRiskParameters, parameters: manifest.ProtocolParameters,
        annualRates: Object.fromEntries(Object.entries(manifest.ProtocolParameters.markets).map(([symbol, market]) =>
            [symbol, protocol.annualRates(market, getNetworkProfile(manifest.networkProfile).blockTimeMs)])),
        externalContracts: { USDt: manifest.USDt, PythCore: manifest.PythCore },
        contracts: Object.fromEntries(protocol.TARGETS.map((target) => [target, manifest[target] ?? null])),
    };
    return {
        scope: 'CORE_ONLY', networkProfile: manifest.networkProfile,
        rpcEndpoints: { michelson: manifest.network, evm: manifest.evmNode ?? getNetworkProfile(manifest.networkProfile).evmNode },
        order: TARGETS, marketActivation: 'NOT_ALLOWED',
        missingCoreInputs: Object.entries(manifest.CoreRiskParameters).filter(([, value]) => value === null).map(([key]) => key),
        productionDeployment: 'OUTSIDE_CORE_SCOPE',
        nextStages: [
            'Add frontend network and wallet configuration',
            'Configure selected markets and their deployment parameters in separate changes',
            'Add live integration and end-to-end testing in a separate commit',
        ],
    };
}

async function compileTarget(manifest, target, runDir, preview = false, reviewedCommit) {
    validateManifest(manifest);
    requireRisk(manifest, [target]);
    const inputs = { ...manifest };
    const full = manifest.DeploymentScope === 'FULL_PROTOCOL';
    if (full) protocol.requireCompileInputs(manifest, target);
    const dependencies = full ? (protocol.DEPENDENCIES[target] ?? []) : target === 'Comptroller' ? ['Governance', 'TezFinOracle'] : [];
    if (dependencies.length) {
        for (const dependency of dependencies) {
            if (!inputs[dependency]) {
                if (!preview) throw new Error(`Deploy ${dependency} before compiling ${target} for origination`);
                inputs[dependency] = PLACEHOLDER;
            }
        }
    }
    const directory = fs.mkdtempSync(path.join(runDir, `${target}-`));
    const inputFile = path.join(directory, 'compile-manifest.json');
    writeJson(inputFile, inputs);
    const output = path.join(directory, 'compiled');
    const smartpy = fs.realpathSync(process.env.SMARTPY_CLI || path.join(os.homedir(), 'smartpy-cli/SmartPy.sh'));
    const flags = ['Comptroller', 'CXTZ'].includes(target) ? ['--erase-comments', '--erase-var-annots', '--initial-cast'] : [];
    const committed = manifest.networkProfile === 'etherlink-mainnet' && !preview;
    if (committed && (!reviewedCommit || !COMMIT.test(reviewedCommit) ||
        execFileSync('git', ['rev-parse', '--verify', `${reviewedCommit}^{commit}`], { cwd: ROOT, encoding: 'utf8' }).trim() !== reviewedCommit)) {
        throw new Error('Mainnet compilation requires --source-commit with a full reviewed commit SHA');
    }
    const compiler = committed ? compilerIdentity(smartpy) : undefined;
    const source = committed ? fs.mkdtempSync(path.join(directory, 'source-')) : ROOT;
    try {
        if (committed) {
            const archive = path.join(source, 'source.tar');
            execFileSync('git', ['archive', '--output', archive, reviewedCommit, 'contracts',
                'deploy/compile_targets', 'deploy/network_profiles.json'], { cwd: ROOT });
            execFileSync('tar', ['-xf', archive], { cwd: source });
        }
        execFileSync(smartpy, [
            'compile', full ? 'deploy/compile_targets/CompileEtherlinkProtocol.py' : 'deploy/compile_targets/CompileEtherlinkCore.py', output,
            '--protocol', 'kathmandu', ...flags,
        ], {
            cwd: source, stdio: 'inherit',
            env: { ...(committed ? { PATH: process.env.PATH, HOME: os.homedir() } : process.env),
                TEZFIN_NETWORK_PROFILE: manifest.networkProfile, TEZFIN_CORE_TARGET: target, DEPLOY_MANIFEST: inputFile },
        });
        if (committed && JSON.stringify(compilerIdentity(smartpy)) !== JSON.stringify(compiler)) {
            throw new Error('Mainnet compiler changed during compilation');
        }
    } finally {
        if (committed) fs.rmSync(source, { recursive: true, force: true });
    }
    const files = resolveArtifactPaths(path.join(output, target));
    const measurement = await measureOriginationSize(files);
    if (measurement.opSize > DEFAULT_MAX_TOTAL_BYTES) throw new Error(`${target} exceeds the origination size limit`);
    const artifact = {
        target, preview, contractPath: files.contractPath, storagePath: files.storagePath,
        contractSha256: hash(files.contractPath), storageSha256: hash(files.storagePath),
        manifestSha256: hash(inputFile), binding: artifactBinding(inputs, target),
        ...(committed ? { sourceCommit: reviewedCommit, compiler } : {}),
        ...measurement,
    };
    writeJson(path.join(directory, 'artifact.json'), artifact);
    console.log(`[INFO] Compiled ${target}: ${measurement.opSize}B; ${preview ? 'PREVIEW ONLY, not deployable' : 'actual dependency addresses'}`);
    return artifact;
}

function artifactFiles(artifact, target, runDir, manifest) {
    if (artifact?.target !== target || artifact.preview !== false) throw new Error(`${target} has no deployable artifact`);
    if (JSON.stringify(artifact.binding) !== JSON.stringify(artifactBinding(manifest, target))) {
        throw new Error(`${target} compiled configuration differs from the current manifest`);
    }
    function readArtifact(field, hashField) {
        const file = fs.realpathSync(artifact[field]);
        const relative = path.relative(fs.realpathSync(runDir), file);
        if (relative.startsWith('..') || path.isAbsolute(relative)) {
            throw new Error(`${target} artifact path/hash changed; refusing deployment/resume`);
        }
        const content = fs.readFileSync(file);
        if (crypto.createHash('sha256').update(content).digest('hex') !== artifact[hashField]) {
            throw new Error(`${target} artifact path/hash changed; refusing deployment/resume`);
        }
        return JSON.parse(content);
    }
    return { code: readArtifact('contractPath', 'contractSha256'), storage: readArtifact('storagePath', 'storageSha256') };
}

async function verifyCore(tezos, manifest, target, files) {
    if (manifest.DeploymentScope === 'FULL_PROTOCOL') return protocol.verifyTarget(tezos, manifest, target, files);
    await verifyExistingContract(tezos, manifest[target], files.code, files.storage, target);
    if (target === 'Comptroller') {
        const storage = await (await tezos.contract.at(manifest[target])).storage();
        if (storage.transferPaused !== true || storage.marketNameToAddress.size !== 0 ||
            storage.closeFactorMantissa.toString() !== manifest.CoreRiskParameters.closeFactorMantissa ||
            storage.liquidationIncentiveMantissa.toString() !== manifest.CoreRiskParameters.liquidationIncentiveMantissa) {
            throw new Error('Comptroller is not an empty paused core with the selected liquidation settings');
        }
    }
}

function requireTestnetWrite(manifest) {
    if (manifest.DeploymentScope === 'FULL_PROTOCOL') return protocol.requireWrite(manifest);
    validateManifest(manifest);
    if (manifest.networkProfile !== 'etherlink-shadownet') {
        throw new Error('Etherlink Mainnet writes remain blocked pending market/risk approval and L2 production preflight');
    }
    if (process.env.L2_CORE_DEPLOY_CONFIRM !== 'etherlink-shadownet') {
        throw new Error('Writes require L2_CORE_DEPLOY_CONFIRM=etherlink-shadownet');
    }
    checkNetworkExpectation(manifest.networkProfile, config.networkProfile, config.chainId, config.tezosNode);
    if (config.tezosNode !== manifest.network ||
        config.evmNode !== (manifest.evmNode ?? getNetworkProfile(manifest.networkProfile).evmNode)) {
        throw new Error('Selected deployment RPC pair differs from the manifest');
    }
}

async function deployCore(manifest, runDir, targets, overrides = {}, reviewedArtifact) {
    const services = { compileTarget, createTezosClient, deployMichelsonContract, verifyCore, preflight: protocol.preflight, ...overrides };
    requireTestnetWrite(manifest);
    requireRisk(manifest, targets);
    const stateFile = path.join(runDir, 'deployment-state.json');
    const state = fs.existsSync(stateFile) ? readJson(stateFile) : {};
    if (Object.values(state).some((stage) => stage.status === 'submitting' || stage.status === 'injected')) {
        throw new Error('A previous origination may be submitted; run recover before any new origination');
    }
    const full = manifest.DeploymentScope === 'FULL_PROTOCOL';
    const mainnet = manifest.networkProfile === 'etherlink-mainnet';
    let prepared;
    if (mainnet) {
        if (targets.length !== 1 || !reviewedArtifact || manifest[targets[0]]) {
            throw new Error('Mainnet deploy requires one new --target and its reviewed --artifact; it does not compile');
        }
        const target = targets[0];
        const artifact = reviewedArtifact;
        const files = artifactFiles(artifact, target, runDir, manifest);
        const approval = artifactApprovalDigest(manifest, artifact);
        if (process.env.L2_MAINNET_ARTIFACT_CONFIRM !== approval) {
            throw new Error('Mainnet origination requires L2_MAINNET_ARTIFACT_CONFIRM equal to artifactApprovalDigest');
        }
        prepared = { artifact, files, approval };
    }
    if (full) {
        if (Object.keys(state).some((target) => !protocol.TARGETS.includes(target))) throw new Error('Unexpected non-protocol deployment journal stage');
        if (Object.values(state).some((stage) => !['prepared', 'submitting', 'injected', 'deployed'].includes(stage.status))) throw new Error('Invalid protocol deployment journal status');
        protocol.assertNoPendingConfiguration(runDir, manifest);
        writeJson(path.join(runDir, 'rpc-preflight.json'), await services.preflight(manifest));
    }
    const { tezos, publicKeyHash, chainId } = await services.createTezosClient();
    checkNetworkExpectation(manifest.networkProfile, manifest.networkProfile, chainId, manifest.network);
    if (publicKeyHash !== manifest.OriginatorAddress) throw new Error('Signing account does not match OriginatorAddress');
    // Verify dependencies too, even when only Comptroller was requested.
    for (const target of full ? protocol.TARGETS : TARGETS) {
        if (state[target]?.status === 'deployed' && state[target].address !== manifest[target]) {
            throw new Error(`${target} manifest address does not match the deployment journal`);
        }
        if (manifest[target]) {
            if (state[target]?.status !== 'deployed' || state[target].address !== manifest[target]) {
                throw new Error(`${target} manifest address does not match the deployment journal`);
            }
            const files = artifactFiles(state[target]?.artifact, target, runDir, manifest);
            if (mainnet) verifyApprovedStage(manifest, state[target]);
            await services.verifyCore(tezos, manifest, target, files);
            console.log(`[INFO] Verified existing ${target}, not originating it again`);
        }
    }
    for (const target of targets) {
        if (manifest[target]) continue;
        const artifact = prepared?.artifact ?? await services.compileTarget(manifest, target, runDir);
        const files = prepared?.files ?? artifactFiles(artifact, target, runDir, manifest);
        const failedAttempts = state[target]?.failedAttempts;
        state[target] = { status: 'submitting', artifact, ...(prepared ? { approval: prepared.approval } : {}),
            ...(failedAttempts ? { failedAttempts } : {}) };
        writeJson(stateFile, state);
        let address;
        try {
            address = await services.deployMichelsonContract(tezos, files.code, files.storage, target, (operationHash) => {
                state[target].status = 'injected';
                state[target].operationHash = operationHash;
                writeJson(stateFile, state);
            }, full ? manifest.ProtocolParameters.writeLimits : undefined);
        } catch (error) {
            if (error instanceof BeforeBroadcastError) {
                state[target].status = 'prepared';
                writeJson(stateFile, state);
            }
            throw error;
        }
        manifest[target] = address;
        await services.verifyCore(tezos, manifest, target, files);
        writeJson(path.join(runDir, 'manifest.json'), manifest);
        state[target].status = 'deployed';
        state[target].address = address;
        writeJson(stateFile, state);
    }
    console.log('[INFO] Requested targets deployed/verified; no market was unpaused');
}

async function recoverCore(manifest, runDir, options, overrides = {}) {
    const services = { createToolkit: (rpc) => new TezosToolkit(rpc), verifyCore, ...overrides };
    validateManifest(manifest);
    const target = selectedTargets(options.target, manifest)[0];
    if (options.target === undefined || ['core', 'all'].includes(options.target)) throw new Error('recover requires --target with one contract');
    const stateFile = path.join(runDir, 'deployment-state.json');
    const state = readJson(stateFile);
    const stage = state[target];
    if (!stage || !['submitting', 'injected'].includes(stage.status)) throw new Error('No unresolved origination for that target');
    if (manifest.networkProfile === 'etherlink-mainnet') verifyApprovedStage(manifest, stage);
    const operationHash = stage.operationHash || options['operation-hash'];
    if (validateOperation(operationHash || '') !== ValidationResult.VALID) {
        throw new Error('Known operation hash required; inspect the node/wallet before recovering an unknown broadcast');
    }
    if (!/^[0-9]+$/.test(options.block || '')) throw new Error('recover requires the exact inclusion --block level');
    const tezos = services.createToolkit(manifest.network);
    checkNetworkExpectation(manifest.networkProfile, manifest.networkProfile, await tezos.rpc.getChainId(), manifest.network);
    const block = await tezos.rpc.getBlock({ block: options.block });
    const operation = block.operations.flat().find((item) => item.hash === operationHash);
    const originations = operation?.contents.filter((content) => content.kind === 'origination') || [];
    const statuses = operation?.contents.map((content) => content.metadata?.operation_result?.status) ?? [];
    if (originations.length === 1 && statuses.length && statuses.every((status) => FAILED_STATUSES.includes(status))) {
        // Only the attempt journaled by this run may be retired; a user-supplied or earlier hash proves nothing about it.
        if (stage.operationHash !== operationHash || (stage.failedAttempts ?? []).some((item) => item.operationHash === operationHash)) {
            throw new Error('A failed receipt only retires the operation hash recorded for the current attempt');
        }
        const files = artifactFiles(stage.artifact, target, runDir, manifest);
        if (operation.contents.some((content) => !['reveal', 'origination'].includes(content.kind) ||
            content.source !== manifest.OriginatorAddress) ||
            !michelineScriptEqual(originations[0].script.code, files.code) ||
            !micheline_equal(originations[0].script.storage, files.storage)) {
            throw new Error('Failed receipt does not match the journaled origination artifact and operator');
        }
        const failedAttempts = [...(stage.failedAttempts ?? []), { operationHash, block: options.block }];
        state[target] = { status: 'prepared', artifact: stage.artifact, ...(stage.approval ? { approval: stage.approval } : {}),
            failedAttempts };
        writeJson(stateFile, state);
        console.log(`[INFO] ${target} origination failed on-chain without effect; it can be retried`);
        return;
    }
    if (originations.length !== 1 || originations[0].source !== manifest.OriginatorAddress ||
        originations[0].metadata?.operation_result?.status !== 'applied' ||
        originations[0].metadata.operation_result.originated_contracts?.length !== 1) {
        throw new Error('Block does not contain one applied origination from the selected operator');
    }
    const files = artifactFiles(stage.artifact, target, runDir, manifest);
    if (!michelineScriptEqual(originations[0].script.code, files.code)) throw new Error('Recovered operation code differs from compiled target');
    if (manifest.networkProfile === 'etherlink-mainnet' &&
        (originations[0].balance !== '0' || originations[0].delegate !== undefined ||
        !micheline_equal(originations[0].script.storage, files.storage))) {
        throw new Error('Recovered Mainnet origination differs from the approved initial storage, balance or delegate');
    }
    const recovered = { ...manifest, [target]: originations[0].metadata.operation_result.originated_contracts[0] };
    await services.verifyCore(tezos, recovered, target, files);
    writeJson(path.join(runDir, 'manifest.json'), recovered);
    state[target] = { ...stage, status: 'deployed', operationHash, address: recovered[target], recoveredBlock: options.block };
    writeJson(stateFile, state);
    console.log(`[INFO] Recovered confirmed ${target} without sending any transaction`);
}

function parseArgs(argv) {
    const [command, ...args] = argv;
    const allowed = new Set(['run-dir', 'profile', 'source', 'target', 'close-factor-mantissa', 'liquidation-incentive-mantissa', 'operation-hash', 'block', 'scope', 'parameters', 'stage', 'source-commit', 'artifact']);
    const options = {};
    for (let i = 0; i < args.length; i += 2) {
        const key = args[i].replace(/^--/, '');
        if (!args[i].startsWith('--') || !allowed.has(key) || !args[i + 1] || args[i + 1].startsWith('--') || options[key] !== undefined) {
            throw new Error(`Invalid option ${args[i]}`);
        }
        options[key] = args[i + 1];
    }
    if (!['prepare', 'plan', 'compile', 'deploy', 'recover', 'inspect', 'configure', 'recover-config', 'export-checks'].includes(command) || !options['run-dir']) {
        throw new Error('Usage: etherlink_core.js prepare|plan|compile|deploy|recover|inspect|configure|recover-config|export-checks --run-dir PATH [options]');
    }
    if (options.scope && !['core', 'full'].includes(options.scope)) throw new Error('scope must be core or full');
    return { command, options };
}

async function main(argv = process.argv.slice(2)) {
    const { command, options } = parseArgs(argv);
    const runDir = path.resolve(options['run-dir']);
    const manifestFile = path.join(runDir, 'manifest.json');
    if (command === 'prepare') {
        if (options.parameters) options.parameters = readJson(path.resolve(options.parameters));
        const manifest = createManifest(options.profile, options.source, options);
        fs.mkdirSync(runDir, { recursive: true });
        fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
        console.log(JSON.stringify(plan(manifest), null, 2));
        return;
    }
    const manifest = readJson(manifestFile);
    validateManifest(manifest);
    const mainnet = manifest.DeploymentScope === 'FULL_PROTOCOL' && manifest.networkProfile === 'etherlink-mainnet';
    if (options['source-commit'] && (!mainnet || command !== 'compile') ||
        options.artifact && (!mainnet || command !== 'deploy')) {
        throw new Error('--source-commit and --artifact are only used by Mainnet compile and deploy, respectively');
    }
    if (options.profile && options.profile !== manifest.networkProfile) throw new Error('Requested profile differs from the run manifest');
    if (options.source && options.source !== manifest.OriginatorAddress) throw new Error('Requested source differs from the run manifest');
    if (options.parameters) throw new Error('--parameters is only accepted by prepare');
    if (options.scope && (options.scope === 'full' ? 'FULL_PROTOCOL' : 'CORE_ONLY') !== manifest.DeploymentScope) {
        throw new Error('Requested scope differs from the run manifest');
    }
    if (command === 'plan') {
        const deploymentPlan = plan(manifest);
        if (mainnet && protocol.TARGETS.every((target) => manifest[target])) {
            deploymentPlan.configurationApprovalDigest = configurationApprovalDigest(
                manifest, runDir, readJson(path.join(runDir, 'deployment-state.json')));
        }
        console.log(JSON.stringify(deploymentPlan, null, 2));
        return;
    }
    if (['inspect', 'configure', 'recover-config', 'export-checks'].includes(command) && manifest.DeploymentScope !== 'FULL_PROTOCOL') {
        throw new Error(`${command} requires a FULL_PROTOCOL manifest`);
    }
    return withDeploymentLock(runDir, async () => {
        if (command === 'compile') {
            const targets = selectedTargets(options.target, manifest);
            requireRisk(manifest, targets);
            if (mainnet && options['source-commit']) {
                if (targets.length !== 1) throw new Error('Mainnet artifact compilation requires exactly one --target');
                protocol.requireReady(manifest);
                const artifact = await compileTarget(manifest, targets[0], runDir, false, options['source-commit']);
                console.log(JSON.stringify({ artifact: path.join(path.dirname(path.dirname(artifact.contractPath)), '..', 'artifact.json'),
                    artifactApprovalDigest: artifactApprovalDigest(manifest, artifact) }, null, 2));
            } else {
                for (const target of targets) await compileTarget(manifest, target, runDir, true);
            }
        } else if (command === 'deploy') {
            requireTestnetWrite(manifest);
            if (manifest.DeploymentScope === 'CORE_ONLY') {
                const rpcReport = await assertNetwork(manifest.networkProfile);
                writeJson(path.join(runDir, 'rpc-preflight.json'), rpcReport);
            }
            const artifact = options.artifact ? readJson(path.resolve(options.artifact)) : undefined;
            await deployCore(manifest, runDir, selectedTargets(options.target, manifest), {}, artifact);
        } else if (command === 'recover') {
            await recoverCore(manifest, runDir, options);
        } else if (command === 'inspect') {
            const report = await protocol.inspect(manifest);
            writeJson(path.join(runDir, 'external-inspection.json'), report);
            console.log(JSON.stringify(report, null, 2));
        } else if (command === 'configure') {
            await protocol.configure(manifest, runDir, writeJson);
        } else if (command === 'recover-config') {
            await protocol.recoverConfiguration(manifest, runDir, options, writeJson);
        } else {
            await protocol.exportChecks(manifest, runDir);
        }
    });
}

module.exports = {
    createManifest, validateManifest, plan, compileTarget, artifactFiles, artifactBinding,
    artifactApprovalDigest, configurationApprovalDigest, deployCore, recoverCore, requireTestnetWrite, main,
};

if (require.main === module) {
    main().catch((error) => {
        console.error(`[ERROR] Etherlink core pipeline failed: ${error.message}`);
        process.exitCode = 1;
    });
}
