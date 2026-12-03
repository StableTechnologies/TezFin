const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { config, deployMichelsonContract } = require('../util.js');
const { getNetworkProfile } = require('../network_profiles.js');
const {
    createManifest, validateManifest, plan, artifactFiles, artifactBinding,
    deployCore, recoverCore, main,
} = require('../etherlink_core.js');

const SOURCE = 'tz1XTWbfhyWK9xmPAa6TyQUSv437JFgZDzgA';
const ADDRESSES = {
    TezFinOracle: 'KT1StW5tmRTZxJY72CLXiv1FKRFdVa3hsvsX',
    Governance: 'KT1QScMEtDpXSuj7z2if1EMSqaXaXPnWCxqv',
    Comptroller: 'KT1TqVTu1tj5srznevEZtN7141oje5Fdf7gh',
};
const OPERATION = 'op4Jv8xz8HwhCdbHsM1sWEAihGTS2jHGFkp6Mj1mvb1FD2zUB3U';
const manifest = () => createManifest('etherlink-shadownet', SOURCE, {
    'close-factor-mantissa': '500000000000000000',
    'liquidation-incentive-mantissa': '1080000000000000000',
});

function setup(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tezfin-core-test-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const original = { ...config };
    const previousConfirmation = process.env.L2_CORE_DEPLOY_CONFIRM;
    Object.assign(config, getNetworkProfile('etherlink-shadownet'));
    process.env.L2_CORE_DEPLOY_CONFIRM = 'etherlink-shadownet';
    t.after(() => {
        for (const key of Object.keys(config)) delete config[key];
        Object.assign(config, original);
        if (previousConfirmation === undefined) delete process.env.L2_CORE_DEPLOY_CONFIRM;
        else process.env.L2_CORE_DEPLOY_CONFIRM = previousConfirmation;
    });
    t.mock.method(console, 'log', () => {});
    return directory;
}

function fakeArtifact(directory, inputs, target) {
    const folder = fs.mkdtempSync(path.join(directory, `${target}-`));
    const code = [{ prim: 'parameter', args: [{ prim: 'unit' }] }];
    const storage = { prim: 'Unit' };
    const contractPath = path.join(folder, 'contract.json');
    const storagePath = path.join(folder, 'storage.json');
    fs.writeFileSync(contractPath, JSON.stringify(code));
    fs.writeFileSync(storagePath, JSON.stringify(storage));
    const digest = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    return {
        target, preview: false, contractPath, storagePath,
        contractSha256: digest(contractPath), storageSha256: digest(storagePath),
        binding: structuredClone(artifactBinding(inputs, target)),
    };
}

function services(directory, sequence = []) {
    return {
        createTezosClient: async () => ({ tezos: {}, chainId: 'NetXtLrzvQDobza', publicKeyHash: SOURCE }),
        compileTarget: async (inputs, target) => {
            sequence.push(`compile:${target}`);
            if (target === 'Comptroller') {
                assert.equal(inputs.Governance, ADDRESSES.Governance);
                assert.equal(inputs.TezFinOracle, ADDRESSES.TezFinOracle);
            }
            return fakeArtifact(directory, inputs, target);
        },
        deployMichelsonContract: async (_, code, storage, target, onInjected) => {
            sequence.push(`originate:${target}`);
            onInjected(OPERATION);
            const state = JSON.parse(fs.readFileSync(path.join(directory, 'deployment-state.json'), 'utf8'));
            assert.equal(state[target].status, 'injected');
            assert.equal(state[target].operationHash, OPERATION);
            return ADDRESSES[target];
        },
        verifyCore: async (_, inputs, target) => {
            sequence.push(`verify:${target}`);
            assert.equal(inputs[target], ADDRESSES[target]);
        },
    };
}

test('preparation creates a core-only manifest without old addresses, selected markets or implicit risk values', () => {
    const inputs = createManifest('etherlink-shadownet', SOURCE);
    assert.deepEqual(inputs.CoreRiskParameters, { closeFactorMantissa: null, liquidationIncentiveMantissa: null });
    assert.equal(inputs.PriceOracle, undefined);
    assert.equal(inputs.TezFinOracle, undefined);
    assert.deepEqual(plan(inputs).missingCoreInputs, ['closeFactorMantissa', 'liquidationIncentiveMantissa']);
    assert.throws(() => validateManifest({ ...inputs, chainId: 'NetXdQprcVkpaWU' }), /scope\/network/);
    assert.throws(() => validateManifest({ ...inputs, Markets: ['XTZ'] }), /does not approve/);
    assert.throws(() => validateManifest({ ...inputs, PriceOracle: ADDRESSES.TezFinOracle }), /unsupported keys/);
    assert.throws(() => createManifest('mainnet', SOURCE), /Select etherlink/);
});

test('core manifests retain the selected RPC pair and reject endpoint drift before a write', async (t) => {
    const directory = setup(t);
    config.tezosNode = 'https://michelson.provider.invalid/rpc';
    config.evmNode = 'https://evm.provider.invalid/rpc';
    const inputs = manifest();
    assert.equal(inputs.network, config.tezosNode);
    assert.equal(inputs.evmNode, config.evmNode);
    assert.deepEqual(plan(inputs).rpcEndpoints, { michelson: inputs.network, evm: inputs.evmNode });
    config.evmNode = 'https://different-evm.provider.invalid';
    await assert.rejects(deployCore(inputs, directory, ['Governance'], services(directory)), /RPC pair differs/);
    assert.equal(fs.existsSync(path.join(directory, 'deployment-state.json')), false);
    const oldManifest = manifest();
    delete oldManifest.evmNode;
    assert.doesNotThrow(() => validateManifest(oldManifest));
    await assert.rejects(deployCore(oldManifest, directory, ['Governance'], services(directory)), /RPC pair differs/);
});

test('a failed RPC pair check stops the deployment CLI before signing or origination', async (t) => {
    const directory = setup(t);
    await main(['prepare', '--run-dir', directory, '--profile', 'etherlink-shadownet', '--source', SOURCE]);
    t.mock.method(global, 'fetch', async () => ({ ok: false, status: 503 }));
    await assert.rejects(main(['deploy', '--run-dir', directory, '--target', 'Governance']), /HTTP 503/);
    assert.equal(fs.existsSync(path.join(directory, 'deployment-state.json')), false);
    assert.equal(fs.existsSync(path.join(directory, 'rpc-preflight.json')), false);
    assert.equal(fs.existsSync(path.join(directory, 'pipeline.lock')), false);
});

test('core deployment follows dependencies, verifies addresses and safely resumes without originating again', async (t) => {
    const directory = setup(t);
    const inputs = manifest();
    const sequence = [];
    const dependencies = services(directory, sequence);
    await deployCore(inputs, directory, ['TezFinOracle', 'Governance', 'Comptroller'], dependencies);
    assert.deepEqual(sequence, [
        'compile:TezFinOracle', 'originate:TezFinOracle', 'verify:TezFinOracle',
        'compile:Governance', 'originate:Governance', 'verify:Governance',
        'compile:Comptroller', 'originate:Comptroller', 'verify:Comptroller',
    ]);
    assert.deepEqual(inputs.Markets, []);
    assert.equal(inputs.MarketActivationApproved, false);
    sequence.length = 0;
    await deployCore(inputs, directory, ['TezFinOracle', 'Governance', 'Comptroller'], dependencies);
    assert.deepEqual(sequence, ['verify:TezFinOracle', 'verify:Governance', 'verify:Comptroller']);
});

test('missing liquidation inputs, wrong signer/network, confirmation or Mainnet block all originations', async (t) => {
    const directory = setup(t);
    const dependencies = services(directory);
    dependencies.compileTarget = async () => assert.fail('must block before compiling/deploying');
    await assert.rejects(deployCore(createManifest('etherlink-shadownet', SOURCE), directory, ['Comptroller'], dependencies), /explicit closeFactor/);
    await assert.rejects(deployCore(manifest(), directory, ['Governance'], {
        ...dependencies, createTezosClient: async () => ({ chainId: 'NetXohUVN5QWR4f', publicKeyHash: SOURCE }),
    }), /Expected etherlink-shadownet/);
    await assert.rejects(deployCore(manifest(), directory, ['Governance'], {
        ...dependencies, createTezosClient: async () => ({ chainId: 'NetXtLrzvQDobza', publicKeyHash: 'different' }),
    }), /Signing account/);
    await assert.rejects(deployCore(createManifest('etherlink-mainnet', SOURCE), directory, ['Governance'], dependencies), /Mainnet writes remain blocked/);
    delete process.env.L2_CORE_DEPLOY_CONFIRM;
    await assert.rejects(deployCore(manifest(), directory, ['Governance'], dependencies), /L2_CORE_DEPLOY_CONFIRM/);
    assert.equal(fs.existsSync(path.join(directory, 'deployment-state.json')), false);
});

test('a Comptroller-only request verifies its recorded dependencies and refuses edited or unjournaled addresses', async (t) => {
    const directory = setup(t);
    const inputs = manifest();
    await deployCore(inputs, directory, ['TezFinOracle', 'Governance'], services(directory));
    const sequence = [];
    await deployCore(inputs, directory, ['Comptroller'], services(directory, sequence));
    assert.deepEqual(sequence, [
        'verify:TezFinOracle', 'verify:Governance',
        'compile:Comptroller', 'originate:Comptroller', 'verify:Comptroller',
    ]);
    await assert.rejects(deployCore({ ...inputs, Governance: ADDRESSES.TezFinOracle }, directory, ['Comptroller'], services(directory)), /does not match the deployment journal/);
    await assert.rejects(deployCore({ ...inputs, Governance: undefined }, directory, ['Comptroller'], services(directory)), /does not match the deployment journal/);
    await assert.rejects(deployCore({
        ...inputs, CoreRiskParameters: { ...inputs.CoreRiskParameters, closeFactorMantissa: '400000000000000000' },
    }, directory, ['Comptroller'], services(directory)), /compiled configuration differs/);
});

test('submitted or ambiguous origination is recorded and blocks new targets across restarts', async (t) => {
    const directory = setup(t);
    const inputs = manifest();
    await assert.rejects(deployCore(inputs, directory, ['TezFinOracle'], {
        ...services(directory),
        deployMichelsonContract: async () => { throw new Error('RPC timeout before returning operation hash'); },
    }), /RPC timeout/);
    const stateFile = path.join(directory, 'deployment-state.json');
    const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.equal(state.TezFinOracle.status, 'submitting');
    assert.equal(inputs.TezFinOracle, undefined);
    await assert.rejects(deployCore(inputs, directory, ['Governance'], services(directory)), /previous origination may be submitted/);
    assert.equal(JSON.parse(fs.readFileSync(stateFile, 'utf8')).Governance, undefined);
    state.TezFinOracle.status = 'injected';
    state.TezFinOracle.operationHash = OPERATION;
    fs.writeFileSync(stateFile, JSON.stringify(state));
    await assert.rejects(deployCore(inputs, directory, ['Governance'], services(directory)), /previous origination/);
});

test('recovery requires the actual applied origination, matching code and post-deploy verification', async (t) => {
    const directory = setup(t);
    const inputs = manifest();
    await assert.rejects(deployCore(inputs, directory, ['TezFinOracle'], {
        ...services(directory),
        deployMichelsonContract: async (_, code, storage, target, onInjected) => {
            onInjected(OPERATION);
            throw new Error('confirmation timeout');
        },
    }), /confirmation timeout/);
    const stateFile = path.join(directory, 'deployment-state.json');
    const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    const block = {
        operations: [[{
            hash: OPERATION, contents: [{
                kind: 'origination', source: SOURCE,
                script: { code: JSON.parse(fs.readFileSync(state.TezFinOracle.artifact.contractPath, 'utf8')) },
                metadata: { operation_result: { status: 'applied', originated_contracts: [ADDRESSES.TezFinOracle] } },
            }],
        }]],
    };
    const toolkit = { rpc: { getChainId: async () => 'NetXtLrzvQDobza', getBlock: async () => block } };
    const recovery = { createToolkit: () => toolkit, verifyCore: services(directory).verifyCore };
    const options = { target: 'TezFinOracle', block: '123' };
    block.operations[0][0].contents[0].metadata.operation_result.status = 'failed';
    await assert.rejects(recoverCore(inputs, directory, options, recovery), /does not match the journaled origination/);
    block.operations[0][0].contents[0].metadata.operation_result.status = 'skipped';
    block.operations[0][0].contents.push({ kind: 'reveal', source: SOURCE, metadata: { operation_result: { status: 'applied' } } });
    await assert.rejects(recoverCore(inputs, directory, options, recovery), /one applied origination/);
    block.operations[0][0].contents.pop();
    assert.equal(fs.existsSync(path.join(directory, 'manifest.json')), false);
    block.operations[0][0].contents[0].metadata.operation_result.status = 'applied';
    await recoverCore(inputs, directory, options, recovery);
    const recovered = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
    assert.equal(recovered.TezFinOracle, ADDRESSES.TezFinOracle);
    assert.equal(JSON.parse(fs.readFileSync(stateFile, 'utf8')).TezFinOracle.status, 'deployed');
    await deployCore(recovered, directory, ['Governance'], services(directory));
});

test('an included failed origination is retired only for the recorded attempt and then retried', async (t) => {
    const directory = setup(t);
    const inputs = manifest();
    await assert.rejects(deployCore(inputs, directory, ['TezFinOracle'], {
        ...services(directory),
        deployMichelsonContract: async (_, code, storage, target, onInjected) => {
            onInjected(OPERATION);
            throw new Error('confirmation timeout');
        },
    }), /confirmation timeout/);
    const stateFile = path.join(directory, 'deployment-state.json');
    const stage = JSON.parse(fs.readFileSync(stateFile, 'utf8')).TezFinOracle;
    const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
    const contents = [
        { kind: 'reveal', source: SOURCE, metadata: { operation_result: { status: 'backtracked' } } },
        { kind: 'origination', source: SOURCE,
            script: { code: read(stage.artifact.contractPath), storage: read(stage.artifact.storagePath) },
            metadata: { operation_result: { status: 'failed' } } },
    ];
    const block = { operations: [[{ hash: OPERATION, contents }]] };
    const toolkit = { rpc: { getChainId: async () => 'NetXtLrzvQDobza', getBlock: async () => block } };
    const recovery = { createToolkit: () => toolkit, verifyCore: services(directory).verifyCore };
    const other = 'onuBRncWH2cr9koiZ34Cx4tVrnpS2LWd6eGNy4oeNQWy1vHoBr5';
    block.operations[0][0].hash = other;
    const unrecorded = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    delete unrecorded.TezFinOracle.operationHash;
    unrecorded.TezFinOracle.status = 'submitting';
    fs.writeFileSync(stateFile, JSON.stringify(unrecorded));
    await assert.rejects(recoverCore(inputs, directory, { target: 'TezFinOracle', block: '9', 'operation-hash': other }, recovery),
        /recorded for the current attempt/);
    fs.writeFileSync(stateFile, JSON.stringify({ TezFinOracle: stage }));
    block.operations[0][0].hash = OPERATION;
    await recoverCore(inputs, directory, { target: 'TezFinOracle', block: '9' }, recovery);
    let state = read(stateFile);
    assert.equal(state.TezFinOracle.status, 'prepared');
    assert.deepEqual(state.TezFinOracle.failedAttempts, [{ operationHash: OPERATION, block: '9' }]);
    assert.equal(fs.existsSync(path.join(directory, 'manifest.json')), false);
    await deployCore(inputs, directory, ['TezFinOracle'], services(directory));
    state = read(stateFile);
    assert.equal(state.TezFinOracle.status, 'deployed');
    assert.deepEqual(state.TezFinOracle.failedAttempts, [{ operationHash: OPERATION, block: '9' }]);
});

test('artifact tampering, placeholder previews and changed bindings cannot be used for deployment', (t) => {
    const directory = setup(t);
    const inputs = manifest();
    const artifact = fakeArtifact(directory, inputs, 'Governance');
    assert.throws(() => artifactFiles({ ...artifact, preview: true }, 'Governance', directory, inputs), /deployable artifact/);
    assert.throws(() => artifactFiles(artifact, 'Governance', directory, { ...inputs, OriginatorAddress: 'different' }), /configuration differs/);
    fs.appendFileSync(artifact.contractPath, '\n');
    assert.throws(() => artifactFiles(artifact, 'Governance', directory, inputs), /path\/hash changed/);
});

test('CLI preparation refuses to overwrite an existing run and concurrent pipeline locks fail closed', async (t) => {
    const directory = setup(t);
    await main(['prepare', '--run-dir', directory, '--profile', 'etherlink-shadownet', '--source', SOURCE]);
    const original = fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8');
    await assert.rejects(main(['prepare', '--run-dir', directory, '--profile', 'etherlink-shadownet', '--source', SOURCE]), /EEXIST/);
    fs.writeFileSync(path.join(directory, 'pipeline.lock'), 'other process');
    await assert.rejects(main(['compile', '--run-dir', directory, '--target', 'Governance']), /EEXIST/);
    assert.equal(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'), original);
    assert.equal(fs.readFileSync(path.join(directory, 'pipeline.lock'), 'utf8'), 'other process');
});

test('the shared origination helper records its operation hash before waiting for confirmation', async (t) => {
    setup(t);
    const order = [];
    const tezos = {
        estimate: { originate: async () => ({ suggestedFeeMutez: 1, gasLimit: 100, storageLimit: 100 }) },
        contract: { originate: async () => ({
            hash: OPERATION,
            confirmation: async () => { order.push('confirm'); },
            contract: async () => ({ address: ADDRESSES.Governance }),
        }) },
    };
    const address = await deployMichelsonContract(tezos, [], {}, 'Governance', async (operationHash) => {
        assert.equal(operationHash, OPERATION);
        order.push('persist-hash');
    });
    assert.equal(address, ADDRESSES.Governance);
    assert.deepEqual(order, ['persist-hash', 'confirm']);
});
