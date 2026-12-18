const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const core = require('../etherlink_core.js');
const protocol = require('../etherlink_protocol.js');
const { config, transactionLimits } = require('../util.js');
const { getNetworkProfile } = require('../network_profiles.js');
const { manifest, SOURCE, ADDRESSES } = require('./fixtures/full_protocol.js');

const OPERATION = 'op4Jv8xz8HwhCdbHsM1sWEAihGTS2jHGFkp6Mj1mvb1FD2zUB3U';
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const read = (file) => JSON.parse(fs.readFileSync(file));

function setup(t, profile = 'etherlink-shadownet') {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tezfin-full-protocol-'));
    const original = { ...config };
    const keys = ['L2_DEPLOY_CONFIRM', 'L2_MAINNET_DEPLOY_CONFIRM', 'L2_MAINNET_ARTIFACT_CONFIRM'];
    const env = keys.map((key) => process.env[key]);
    Object.assign(config, getNetworkProfile(profile));
    const inputs = manifest(profile);
    process.env.L2_DEPLOY_CONFIRM = profile;
    process.env.L2_MAINNET_DEPLOY_CONFIRM = protocol.approvalDigest(inputs);
    t.after(() => {
        fs.rmSync(directory, { recursive: true, force: true });
        for (const key of Object.keys(config)) delete config[key];
        Object.assign(config, original);
        for (const [index, name] of keys.entries()) {
            if (env[index] === undefined) delete process.env[name];
            else process.env[name] = env[index];
        }
    });
    t.mock.method(console, 'log', () => {});
    return { directory, inputs };
}

function artifact(directory, inputs, target) {
    const folder = fs.mkdtempSync(path.join(directory, `${target}-`));
    const contractPath = path.join(folder, 'contract.json');
    const storagePath = path.join(folder, 'storage.json');
    write(contractPath, [{ prim: 'parameter', args: [{ prim: 'unit' }] }]);
    write(storagePath, { prim: 'Unit' });
    const hash = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    return {
        target, preview: false, contractPath, storagePath, binding: structuredClone(core.artifactBinding(inputs, target)),
        contractSha256: hash(contractPath), storageSha256: hash(storagePath),
        sourceCommit: 'a'.repeat(40), manifestSha256: 'b'.repeat(64),
        compiler: { version: 'SmartPy Version: 0.16.0', sha256: 'c'.repeat(64) },
    };
}

async function deployReviewed(inputs, directory, targets, deps) {
    for (const target of targets) {
        const selected = artifact(directory, inputs, target);
        process.env.L2_MAINNET_ARTIFACT_CONFIRM = core.artifactApprovalDigest(inputs, selected);
        await core.deployCore(inputs, directory, [target], deps, selected);
    }
}

function services(directory, inputs, sequence = []) {
    const toolkit = {
        rpc: { getChainId: async () => inputs.chainId },
        contract: { at: async (to) => ({ methodsObject: new Proxy({}, {
            get: (_, entrypoint) => (args) => ({ toTransferParams: () => ({
                to, amount: 0, mutez: true, parameter: { entrypoint, value: { string: JSON.stringify(args) } },
            }) }),
        }) }) },
    };
    return {
        preflight: async () => { sequence.push('preflight'); return { inspected: true }; },
        createToolkit: () => toolkit,
        createTezosClient: async () => {
            sequence.push('signer');
            return { tezos: toolkit, chainId: inputs.chainId, publicKeyHash: SOURCE };
        },
        compileTarget: async (m, target) => {
            for (const dependency of protocol.DEPENDENCIES[target] ?? []) assert.equal(m[dependency], ADDRESSES[dependency]);
            sequence.push(`compile:${target}`);
            return artifact(directory, m, target);
        },
        deployMichelsonContract: async (_, code, storage, target, onInjected, limits) => {
            assert.deepEqual(limits, inputs.ProtocolParameters.writeLimits);
            sequence.push(`originate:${target}`);
            await onInjected(OPERATION);
            return ADDRESSES[target];
        },
        verifyCore: async (_, m, target) => {
            assert.equal(m[target], ADDRESSES[target]);
            sequence.push(`verify:${target}`);
        },
        verifyTarget: async () => {},
        configurationStages: (m) => protocol.configurationStages(m, { resolveAlias: async (_, address) =>
            crypto.createHash('sha256').update(address).digest('hex').slice(0, 40) }),
        verifyStage: async (_, m, stage) => { sequence.push(`check:${stage.id}`); },
        sendTransaction: async (_, params, limits, onInjected) => {
            sequence.push(`send:${params.parameter.entrypoint}`);
            assert.deepEqual(limits, inputs.ProtocolParameters.writeLimits);
            await onInjected(OPERATION);
            const state = read(path.join(directory, 'configuration-state.json'));
            assert.ok(Object.values(state.stages).some((stage) => stage.status === 'injected'));
        },
    };
}

test('full preparation binds network-specific USDt and the same reviewed single-admin paused policy without selecting caps/IRM/bounds', () => {
    for (const profile of ['etherlink-shadownet', 'etherlink-mainnet']) {
        const m = core.createManifest(profile, SOURCE, { scope: 'full' });
        assert.deepEqual(m.Markets, ['XTZ', 'USDT']);
        assert.equal(m.ProtocolParameters.markets.XTZ.borrowCap, '0');
        assert.equal(m.ProtocolParameters.markets.USDT.collateralFactorMantissa, '0');
        assert.ok(core.plan(m).missingInputs.includes('ProtocolParameters.markets.USDT.supplyCap'));
        assert.equal(core.plan(m).marketActivation, 'NOT_INCLUDED_ALL_MARKETS_PAUSED');
        assert.throws(() => protocol.requireReady(m), /Missing explicit/);
        assert.doesNotThrow(() => protocol.validateManifest(manifest(profile)));
        const zeroLimit = manifest(profile);
        zeroLimit.ProtocolParameters.markets.XTZ.priceBounds.maxChangeBps = '0';
        assert.throws(() => protocol.validateManifest(zeroLimit), /XTZ.maxChangeBps/);
        const closed = manifest(profile);
        for (const market of Object.values(closed.ProtocolParameters.markets)) Object.assign(market, { supplyCap: '0', borrowCap: '0' });
        assert.doesNotThrow(() => protocol.validateManifest(closed));
        closed.ProtocolParameters.markets.USDT.supplyCap = '-1';
        assert.throws(() => protocol.validateManifest(closed), /USDT.supplyCap/);
    }
    const bad = manifest('etherlink-mainnet');
    bad.USDt = manifest().USDt;
    assert.throws(() => protocol.validateManifest(bad), /never use a test token/);
    bad.USDt = manifest('etherlink-mainnet').USDt;
    bad.ProtocolParameters.markets.USDT.collateralFactorMantissa = '1';
    assert.throws(() => protocol.validateManifest(bad), /market policy/);
    assert.throws(() => core.createManifest('etherlink-shadownet', SOURCE, {
        scope: 'full', 'close-factor-mantissa': '400000000000000000',
    }), /agreed policy/);
});

test('Shadownet originates all eight dependency-bound targets and resumes without new originations', async (t) => {
    const { directory, inputs } = setup(t);
    const sequence = [];
    const deps = services(directory, inputs, sequence);
    await core.deployCore(inputs, directory, protocol.TARGETS, deps);
    assert.deepEqual(sequence.slice(0, 2), ['preflight', 'signer']);
    assert.deepEqual(sequence.filter((item) => item.startsWith('originate:')), protocol.TARGETS.map((target) => `originate:${target}`));
    sequence.length = 0;
    await core.deployCore(inputs, directory, protocol.TARGETS, deps);
    assert.ok(sequence.every((item) => !item.startsWith('originate:')));
    assert.equal(inputs.MarketActivationApproved, false);
});

test('initial Mainnet caps must all be zero while Shadownet accepts finite test caps', () => {
    assert.doesNotThrow(() => protocol.requireReady(manifest('etherlink-mainnet')));
    for (const [asset, key] of [['XTZ', 'supplyCap'], ['XTZ', 'borrowCap'], ['USDT', 'supplyCap'], ['USDT', 'borrowCap']]) {
        const inputs = manifest('etherlink-mainnet');
        inputs.ProtocolParameters.markets[asset][key] = '1';
        assert.throws(() => core.plan(inputs), key === 'borrowCap' && asset === 'XTZ'
            ? /Invalid XTZ market policy/ : /Mainnet initial .* must be zero/);
    }
    assert.doesNotThrow(() => protocol.requireReady(manifest('etherlink-shadownet')));
});

test('Mainnet requires exact reviewed intent, budget and approvals; failed preflight never reads a signer', async (t) => {
    const { directory, inputs } = setup(t, 'etherlink-mainnet');
    const sequence = [];
    const deps = services(directory, inputs, sequence);
    delete process.env.L2_MAINNET_DEPLOY_CONFIRM;
    await assert.rejects(core.deployCore(inputs, directory, protocol.TARGETS, deps), /approvalDigest/);
    process.env.L2_MAINNET_DEPLOY_CONFIRM = protocol.approvalDigest(inputs);
    inputs.ProtocolParameters.writeLimits.maxFeeMutez = '200000';
    await assert.rejects(core.deployCore(inputs, directory, protocol.TARGETS, deps), /approvalDigest/);
    process.env.L2_MAINNET_DEPLOY_CONFIRM = protocol.approvalDigest(inputs);
    inputs.CoreRiskParametersApproved = false;
    await assert.rejects(core.deployCore(inputs, directory, protocol.TARGETS, deps), /Review the complete/);
    inputs.CoreRiskParametersApproved = true;
    const target = 'TezFinOracle';
    const selected = artifact(directory, inputs, target);
    process.env.L2_MAINNET_ARTIFACT_CONFIRM = core.artifactApprovalDigest(inputs, selected);
    await assert.rejects(core.deployCore(inputs, directory, [target], {
        ...deps, preflight: async () => { throw new Error('bytecode changed'); },
    }, selected), /bytecode changed/);
    assert.deepEqual(sequence, []);
    assert.throws(() => transactionLimits({ suggestedFeeMutez: 100, gasLimit: 100, storageLimit: 2 },
        { maxFeeMutez: '1', maxStorageBytes: '100' }), /exceeds/);
});

test('Mainnet rejects modified source, compiler or storage before preflight and never recompiles an approved artifact', async (t) => {
    const { directory, inputs } = setup(t, 'etherlink-mainnet');
    const target = 'TezFinOracle';
    const selected = artifact(directory, inputs, target);
    const sequence = [];
    const deps = services(directory, inputs, sequence);
    process.env.L2_MAINNET_ARTIFACT_CONFIRM = core.artifactApprovalDigest(inputs, selected);
    await assert.rejects(core.deployCore(inputs, directory, [target], deps), /reviewed --artifact/);
    for (const changed of [
        { ...selected, sourceCommit: 'd'.repeat(40) },
        { ...selected, compiler: { ...selected.compiler, sha256: 'e'.repeat(64) } },
    ]) await assert.rejects(core.deployCore(inputs, directory, [target], deps, changed), /artifactApprovalDigest/);
    const storage = read(selected.storagePath);
    write(selected.storagePath, { prim: 'True' });
    await assert.rejects(core.deployCore(inputs, directory, [target], deps, selected), /artifact path\/hash changed/);
    const storageSha256 = crypto.createHash('sha256').update(fs.readFileSync(selected.storagePath)).digest('hex');
    await assert.rejects(core.deployCore(inputs, directory, [target], deps, { ...selected, storageSha256 }), /artifactApprovalDigest/);
    assert.deepEqual(sequence, []);
    write(selected.storagePath, storage);
    await core.deployCore(inputs, directory, [target], deps, selected);
    assert.deepEqual(sequence, ['preflight', 'signer', `originate:${target}`, `verify:${target}`]);
});

test('CLI refuses a profile override that contradicts an existing run', async (t) => {
    const { directory, inputs } = setup(t);
    write(path.join(directory, 'manifest.json'), inputs);
    await assert.rejects(core.main(['plan', '--run-dir', directory, '--profile', 'etherlink-mainnet']), /profile differs/);
});

test('export CLI initializes core exports before calling the real exporter in a fresh process', async (t) => {
    const { directory, inputs } = setup(t);
    const deps = services(directory, inputs);
    await core.deployCore(inputs, directory, protocol.TARGETS, deps);
    const stages = await deps.configurationStages(inputs);
    write(path.join(directory, 'configuration-state.json'), {
        intent: protocol.configurationDigest(inputs),
        stages: Object.fromEntries(stages.map((stage) => [stage.id, { status: 'confirmed', operationHash: OPERATION }])),
    });
    const file = path.join(directory, 'deployment-state.json');
    const state = read(file);
    state.TezFinOracle.artifact.preview = true;
    write(file, state);
    const preload = path.join(directory, 'export-preload.cjs');
    fs.writeFileSync(preload, `
        const protocol = require(${JSON.stringify(require.resolve('../etherlink_protocol.js'))});
        const exporter = protocol.exportChecks;
        protocol.exportChecks = (manifest, runDir) => exporter(manifest, runDir, {
            createToolkit: () => ({ rpc: { getChainId: async () => manifest.chainId } }),
            resolveAlias: async () => '11'.repeat(20),
        });
    `);
    const env = { ...process.env };
    delete env.TEZOS_PRIVATE_KEY;
    delete env.TEZOS_MNEMONIC;
    const result = spawnSync(process.execPath, [
        '--require', preload, require.resolve('../etherlink_core.js'),
        'export-checks', '--run-dir', directory,
    ], { env, encoding: 'utf8', timeout: 10000 });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /TezFinOracle has no deployable artifact/);
    assert.doesNotMatch(result.stderr, /circular dependency|artifactFiles is not a function/);
});

test('configuration forwards price bounds/max age through the real Comptroller identity and never builds an unpause or token transfer', async (t) => {
    for (const profile of ['etherlink-shadownet', 'etherlink-mainnet']) {
        const { directory, inputs } = setup(t, profile);
        const sequence = [];
        const deps = services(directory, inputs, sequence);
        if (profile === 'etherlink-mainnet') {
            await deployReviewed(inputs, directory, protocol.TARGETS, deps);
            sequence.length = 0;
            await assert.rejects(protocol.configure(inputs, directory, write, deps), /configurationApprovalDigest/);
            assert.deepEqual(sequence, []);
            process.env.L2_MAINNET_ARTIFACT_CONFIRM = core.configurationApprovalDigest(
                inputs, directory, read(path.join(directory, 'deployment-state.json')));
        } else await core.deployCore(inputs, directory, protocol.TARGETS, deps);
        const before = fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8');
        const stages = await deps.configurationStages(inputs);
        assert.equal(stages.find((stage) => stage.id === 'oracle-controller-age').args.comptroller, inputs.Comptroller);
        assert.equal(stages.find((stage) => stage.id === 'bounds-USDT').args.bounds.cToken, inputs.CERC20);
        assert.equal(stages.find((stage) => stage.id === 'seize-XTZ').args.tokenState.state, true);
        assert.equal(stages.find((stage) => stage.id === 'seize-USDT').args.tokenState.state, false);
        assert.ok(stages.every((stage) => !/Paused|transferFrom|approve|mint|faucet/.test(stage.entrypoint)));
        sequence.length = 0;
        const state = await protocol.configure(inputs, directory, write, deps);
        assert.equal(Object.keys(state.stages).length, stages.length);
        assert.ok(Object.values(state.stages).every((stage) => stage.status === 'confirmed' && stage.operationHash === OPERATION));
        assert.ok(sequence.filter((entry) => entry.startsWith('send:')).length > 0);
        sequence.length = 0;
        await protocol.configure(inputs, directory, write, deps);
        assert.ok(sequence.every((entry) => !entry.startsWith('send:')));
        assert.equal(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'), before);
    }
});

test('unknown configuration submission cannot be recovered with a manually supplied hash', async (t) => {
    const { directory, inputs } = setup(t);
    const deps = services(directory, inputs);
    await core.deployCore(inputs, directory, protocol.TARGETS, deps);
    await assert.rejects(protocol.configure(inputs, directory, write, {
        ...deps, sendTransaction: async () => { throw new Error('broadcast outcome unknown'); },
    }), /broadcast outcome unknown/);
    const file = path.join(directory, 'configuration-state.json');
    const state = read(file);
    assert.equal(state.stages['pyth-core'].status, 'submitting');
    await assert.rejects(core.deployCore(inputs, directory, protocol.TARGETS, deps), /recover-config/);
    await assert.rejects(protocol.configure(inputs, directory, write, deps), /recover-config/);
    const stage = state.stages['pyth-core'];
    const transaction = {
        kind: 'transaction', source: SOURCE, destination: stage.params.to, amount: '0',
        parameters: stage.params.parameter, metadata: { operation_result: { status: 'failed' } },
    };
    const toolkit = { rpc: {
        getChainId: async () => inputs.chainId,
        getBlock: async () => ({ operations: [[{ hash: OPERATION, contents: [transaction] }]] }),
    } };
    const options = { stage: 'pyth-core', block: '123', 'operation-hash': OPERATION };
    const recover = () => protocol.recoverConfiguration(inputs, directory, options, write, {
        createToolkit: () => toolkit, verifyStage: deps.verifyStage,
    });
    await assert.rejects(recover(), /no recorded operation hash/);
    transaction.metadata.operation_result.status = 'applied';
    await assert.rejects(recover(), /no recorded operation hash/);
    assert.deepEqual(read(file), state);
});

test('an included failed configuration transaction is recoverable and the stage is retried, not confirmed', async (t) => {
    const { directory, inputs } = setup(t);
    const deps = services(directory, inputs);
    await core.deployCore(inputs, directory, protocol.TARGETS, deps);
    const failedHash = 'onuBRncWH2cr9koiZ34Cx4tVrnpS2LWd6eGNy4oeNQWy1vHoBr5';
    await assert.rejects(protocol.configure(inputs, directory, write, {
        ...deps, sendTransaction: async (_, __, ___, onInjected) => {
            await onInjected(failedHash);
            throw new Error('Block does not prove the exact applied configuration transaction');
        },
    }), /exact applied/);
    const file = path.join(directory, 'configuration-state.json');
    const stage = read(file).stages['pyth-core'];
    assert.equal(stage.status, 'injected');
    await assert.rejects(protocol.configure(inputs, directory, write, deps), /recover-config/);
    const contents = [
        { kind: 'reveal', source: SOURCE, metadata: { operation_result: { status: 'backtracked' } } },
        { kind: 'transaction', source: SOURCE, destination: stage.params.to, amount: '0',
            parameters: stage.params.parameter, metadata: { operation_result: { status: 'failed' } } },
    ];
    const toolkit = { rpc: {
        getChainId: async () => inputs.chainId,
        getBlock: async () => ({ operations: [[{ hash: failedHash, contents }]] }),
    } };
    let verified = false;
    await protocol.recoverConfiguration(inputs, directory, { stage: 'pyth-core', block: '77' }, write, {
        createToolkit: () => toolkit, verifyStage: async () => { verified = true; },
    });
    let state = read(file);
    assert.equal(verified, false);
    assert.equal(state.stages['pyth-core'].status, 'prepared');
    assert.deepEqual(state.stages['pyth-core'].failedAttempts, [{ operationHash: failedHash, block: '77' }]);
    await protocol.configure(inputs, directory, write, deps);
    state = read(file);
    assert.equal(state.stages['pyth-core'].status, 'confirmed');
    assert.equal(state.stages['pyth-core'].operationHash, OPERATION);
    assert.deepEqual(state.stages['pyth-core'].failedAttempts, [{ operationHash: failedHash, block: '77' }]);
});

test('full originations use the existing recovery path including markets and IRMs', async (t) => {
    const { directory, inputs } = setup(t, 'etherlink-mainnet');
    const deps = services(directory, inputs);
    await deployReviewed(inputs, directory, protocol.TARGETS.slice(0, -1), deps);
    await assert.rejects(deployReviewed(inputs, directory, ['CERC20'], {
        ...deps, deployMichelsonContract: async (_, code, storage, target, onInjected) => {
            onInjected(OPERATION);
            throw new Error('confirmation timeout');
        },
    }), /confirmation timeout/);
    const state = read(path.join(directory, 'deployment-state.json'));
    const origination = {
        kind: 'origination', source: SOURCE, balance: '0',
        script: { code: read(state.CERC20.artifact.contractPath), storage: { prim: 'True' } },
        metadata: { operation_result: { status: 'applied', originated_contracts: [ADDRESSES.CERC20] } },
    };
    const toolkit = { rpc: {
        getChainId: async () => inputs.chainId,
        getBlock: async () => ({ operations: [[{ hash: OPERATION, contents: [origination] }]] }),
    } };
    const recover = () => core.recoverCore(inputs, directory, { target: 'CERC20', block: '123' }, {
        createToolkit: () => toolkit, verifyCore: deps.verifyCore,
    });
    await assert.rejects(recover(), /differs from the approved initial storage/);
    origination.script.storage = read(state.CERC20.artifact.storagePath);
    await recover();
    assert.equal(read(path.join(directory, 'manifest.json')).CERC20, ADDRESSES.CERC20);
});

test('known pre-broadcast failures remain retryable and real sender persists the hash before confirmation', async (t) => {
    const { directory, inputs } = setup(t);
    const deps = services(directory, inputs);
    await core.deployCore(inputs, directory, protocol.TARGETS, deps);
    const tezos = deps.createToolkit();
    let injected = false;
    tezos.estimate = { transfer: async () => ({ suggestedFeeMutez: 2000000, gasLimit: 100, storageLimit: 100 }) };
    tezos.contract.transfer = async () => {
        injected = true;
        return { hash: OPERATION, status: 'applied', confirmation: async () => {
            const state = read(path.join(directory, 'configuration-state.json'));
            assert.equal(state.stages['pyth-core'].operationHash, OPERATION);
            assert.equal(state.stages['pyth-core'].status, 'injected');
            throw new Error('confirmation timeout');
        } };
    };
    await assert.rejects(protocol.configure(inputs, directory, write, { ...deps, sendTransaction: protocol.sendTransaction }), /not broadcast.*exceeds/);
    assert.equal(injected, false);
    assert.equal(read(path.join(directory, 'configuration-state.json')).stages['pyth-core'].status, 'prepared');
    tezos.estimate.transfer = async () => ({ suggestedFeeMutez: 1, gasLimit: 100, storageLimit: 100 });
    await assert.rejects(protocol.configure(inputs, directory, write, { ...deps, sendTransaction: protocol.sendTransaction }), /confirmation timeout/);
    assert.equal(injected, true);
    assert.equal(read(path.join(directory, 'configuration-state.json')).stages['pyth-core'].status, 'injected');
    await assert.rejects(protocol.configure(inputs, directory, write, deps), /recover-config/);
});

test('configuration sender verifies the actual inclusion receipt rather than simulated applied status', async () => {
    const params = { to: ADDRESSES.TezFinOracle, amount: 0, mutez: true,
        parameter: { entrypoint: 'setPythCore', value: { string: manifest().PythCore } } };
    const receipt = { kind: 'transaction', source: SOURCE, destination: params.to, amount: '0',
        parameters: params.parameter, metadata: { operation_result: { status: 'failed' } } };
    let persisted = false;
    const tezos = {
        estimate: { transfer: async () => ({ suggestedFeeMutez: 1, gasLimit: 100, storageLimit: 100 }) },
        contract: { transfer: async () => ({ hash: OPERATION, status: 'applied',
            confirmation: async () => { assert.equal(persisted, true); },
            getInclusionBlock: async () => ({ operations: [[{ hash: OPERATION, contents: [receipt] }]] }),
        }) },
    };
    const send = () => protocol.sendTransaction(tezos, params, manifest().ProtocolParameters.writeLimits,
        async () => { persisted = true; }, SOURCE);
    await assert.rejects(send(), /exact applied/);
    receipt.metadata.operation_result.status = 'applied';
    await send();
    receipt.destination = ADDRESSES.Governance;
    await assert.rejects(send(), /exact applied/);
});

test('real preflight pins bytecode, the Pyth proxy implementation and token decimals on either actual chain before writes', async (t) => {
    for (const profile of ['etherlink-shadownet', 'etherlink-mainnet']) {
        const { inputs } = setup(t, profile);
        const now = Math.floor(Date.now() / 1000);
        let changed = false;
        let nacMismatch = false;
        let implementation = '7d'.repeat(20);
        const bytes = '6000';
        const expected = crypto.createHash('sha256').update(Buffer.from(bytes, 'hex')).digest('hex');
        inputs.ProtocolParameters.externalCodeHashes = { USDt: expected, PythCore: expected, PythCoreImplementation: expected };
        inputs.ProtocolParameters.externalImplementations = { PythCore: `0x${'7d'.repeat(20)}` };
        t.mock.method(global, 'fetch', async (url, options) => {
            const body = options.body ? JSON.parse(options.body) : undefined;
            let value;
            if (url.endsWith('/chain_id')) value = inputs.chainId;
            else if (url.endsWith('/header')) value = { hash: 'BFixture', level: 100, timestamp: new Date(now * 1000).toISOString() };
            else if (url.endsWith('/entrypoints')) value = { entrypoints: { call_evm: { prim: 'pair', args: [
                { prim: 'string' }, { prim: 'string' }, { prim: 'bytes' },
                { prim: 'option', args: [{ prim: 'contract', args: [{ prim: 'bytes' }] }] },
            ] } } };
            else if (url.endsWith('/run_script_view')) value = { data: { bytes: `${'0'.repeat(63)}${nacMismatch ? '7' : '6'}` } };
            else {
                assert.ok(['eth_chainId', 'eth_getBlockByNumber', 'eth_getCode', 'eth_call', 'eth_getStorageAt'].includes(body.method));
                if (body.method === 'eth_getStorageAt') {
                    assert.equal(body.params[0], inputs.PythCore);
                    assert.equal(body.params[2], '0x64');
                }
                value = { result: body.method === 'eth_getStorageAt' ? `0x${'0'.repeat(24)}${implementation}`
                    : body.method === 'eth_chainId' ? `0x${inputs.evmChainId.toString(16)}`
                    : body.method === 'eth_getBlockByNumber' ? { hash: `0x${'a'.repeat(64)}`, number: '0x64', timestamp: `0x${now.toString(16)}` }
                        : body.method === 'eth_getCode' ? `0x${changed ? '6001' : bytes}` : `0x${'0'.repeat(63)}6` };
            }
            return { ok: true, json: async () => value };
        });
        await protocol.preflight(inputs);
        changed = true;
        await assert.rejects(protocol.preflight(inputs), /reviewed hash/);
        changed = false;
        implementation = 'ad'.repeat(20);
        await assert.rejects(protocol.preflight(inputs), /proxy implementation differs/);
        implementation = '7d'.repeat(20);
        nacMismatch = true;
        await assert.rejects(protocol.preflight(inputs), /NAC token read/);
    }
});

test('IRM slopes follow each network block time and reject coefficients derived for another block time', () => {
    const mainnet = manifest('etherlink-mainnet');
    const shadownet = manifest('etherlink-shadownet');
    assert.equal(mainnet.ProtocolParameters.markets.USDT.irm.multiplierPerBlock, '2161666667');
    assert.equal(mainnet.ProtocolParameters.markets.USDT.irm.jumpMultiplierPerBlock, '116250000000');
    assert.equal(shadownet.ProtocolParameters.markets.USDT.irm.multiplierPerBlock, '11889166667');
    assert.deepEqual(protocol.irmForBlockTime('USDT', 6000), {
        baseRatePerBlock: '0', multiplierPerBlock: '12970000000', jumpMultiplierPerBlock: '697500000000', kink: '880000000000000000',
    });
    const kink = core.plan(mainnet).annualRates.USDT.utilization['88%'];
    assert.deepEqual(kink, { borrowAprPercent: 6, supplyAprPercent: 4.75 });
    mainnet.ProtocolParameters.markets.USDT.irm = protocol.irmForBlockTime('USDT', 6000);
    assert.throws(() => protocol.validateManifest(mainnet), /USDT IRM must match the agreed annual curve at the 1000 ms/);
    shadownet.ProtocolParameters.markets.XTZ.irm.multiplierPerBlock = '1';
    assert.throws(() => protocol.validateManifest(shadownet), /XTZ IRM must match/);
});
