const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { TezosToolkit } = require('@taquito/taquito');
const { getNetworkProfile } = require('../network_profiles.js');
const { canonicalizeMicheline } = require('../util.js');
const { checkDeployment, main } = require('../check_deployment.js');

const SOURCE = 'tz1XTWbfhyWK9xmPAa6TyQUSv437JFgZDzgA';
const ADMIN = 'tz1burnburnburnburnburnburnburjAYjjX';
const BLOCK = 'BPostdeploymentSnapshot';
const ADDRESSES = {
    Governance: 'KT1QScMEtDpXSuj7z2if1EMSqaXaXPnWCxqv',
    TezFinOracle: 'KT1StW5tmRTZxJY72CLXiv1FKRFdVa3hsvsX',
    Comptroller: 'KT1TqVTu1tj5srznevEZtN7141oje5Fdf7gh',
    CXTZ: 'KT18oDJJKXMKhfE1bSuAPGp92pYcwVDiqsPw',
    CUSDt: 'KT1Wq7uJeiXXociunW4LqQZzdNvM7QYbtVEN',
    SharedRate: 'KT1N8XU2pe51z22aMbRQya9YhPmCytyX2Met',
    USDt: 'KT1WWKLMc2aAanNxvYR3GcLpArTnYG6sbzzp',
    PythCore: `0x${'22'.repeat(20)}`, PythImplementation: `0x${'33'.repeat(20)}`,
};
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const ref = (name) => ({ $ref: name });
const equal = (path, equals) => ({ path, equals });
const word = (value) => BigInt.asUintN(256, BigInt(value)).toString(16).padStart(64, '0');
const EVM_HASH = `0x${'a'.repeat(64)}`;

function fa2Parameter() {
    const request = { prim: 'pair', args: [
        { prim: 'address', annots: ['%owner'] }, { prim: 'nat', annots: ['%token_id'] },
    ] };
    const operator = (entrypoint) => ({ prim: 'pair', annots: [`%${entrypoint}`], args: [
        { prim: 'address', annots: ['%owner'] }, { prim: 'address', annots: ['%operator'] },
        { prim: 'nat', annots: ['%token_id'] },
    ] });
    return { prim: 'or', args: [
        { prim: 'list', annots: ['%transfer'], args: [{ prim: 'pair', args: [
            { prim: 'address', annots: ['%from_'] },
            { prim: 'list', annots: ['%txs'], args: [{ prim: 'pair', args: [
                { prim: 'address', annots: ['%to_'] }, { prim: 'nat', annots: ['%token_id'] },
                { prim: 'nat', annots: ['%amount'] },
            ] }] },
        ] }] },
        { prim: 'or', args: [
            { prim: 'pair', annots: ['%balance_of'], args: [
                { prim: 'list', annots: ['%requests'], args: [request] },
                { prim: 'contract', annots: ['%callback'], args: [{ prim: 'list', args: [
                    { prim: 'pair', args: [{ ...request, annots: ['%request'] }, { prim: 'nat', annots: ['%balance'] }] },
                ] }] },
            ] },
            { prim: 'list', annots: ['%update_operators'], args: [
                { prim: 'or', args: [operator('add_operator'), operator('remove_operator')] },
            ] },
        ] },
    ] };
}

function script(name) {
    const address = (key, value) => [key, { prim: 'address' }, { string: value }];
    const nat = (key, value) => [key, { prim: 'nat' }, { int: value }];
    const fields = name === 'Governance'
        ? [address('administrator', SOURCE), ['pendingAdministrator', { prim: 'option', args: [{ prim: 'address' }] }, { prim: 'None' }]]
        : name === 'TezFinOracle' ? [address('admin', SOURCE), address('oracle', SOURCE)]
            : name === 'Comptroller' ? [
                address('administrator', ADDRESSES.Governance), address('oracleAddress', ADDRESSES.TezFinOracle),
                ['transferPaused', { prim: 'bool' }, { prim: 'True' }],
                ['marketNameToAddress', { prim: 'map', args: [{ prim: 'string' }, { prim: 'address' }] }, []],
                ['markets', { prim: 'big_map', args: [{ prim: 'address' }, { prim: 'pair', args: [
                    { prim: 'bool', annots: ['%borrowPaused'] }, { prim: 'nat', annots: ['%collateralFactor'] },
                ] }] }, { int: '12' }],
                nat('closeFactorMantissa', '500000000000000000'),
            ] : name === 'SharedRate' ? [nat('multiplier', '12970000000'), nat('kink', '880000000000000000')]
                : name === 'USDt' ? [
                    address('administrator', SOURCE),
                    ['token_metadata', { prim: 'big_map', args: [{ prim: 'nat' }, { prim: 'pair', args: [
                        { prim: 'nat', annots: ['%token_id'] },
                        { prim: 'map', annots: ['%token_info'], args: [{ prim: 'string' }, { prim: 'bytes' }] },
                    ] }] }, { int: '13' }],
                ]
                : [
                    address('administrator', ADDRESSES.Governance), address('comptrollerAddress', ADDRESSES.Comptroller),
                    address('interestRateModel', ADDRESSES.SharedRate), nat('reserveFactorMantissa', '100000000000000000'),
                    ...(name === 'CUSDt' ? [address('fa2_TokenAddress', ADDRESSES.USDt), nat('tokenId', '0')] : []),
                ];
    return {
        code: [
            { prim: 'parameter', args: [name === 'USDt' ? fa2Parameter() : { prim: 'unit' }] },
            { prim: 'storage', args: [{ prim: 'pair', args: fields.map(([key, type]) => ({ ...type, annots: [`%${key}`] })) }] },
            { prim: 'code', args: [[{ prim: 'FAILWITH' }]] },
        ],
        storage: { prim: 'Pair', args: fields.map(([, , value]) => value) },
    };
}

function fixture(t, profile = 'etherlink-shadownet') {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tezfin-deployment-check-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'error', () => {});
    const network = getNetworkProfile(profile);
    const now = Math.floor(Date.now() / 1000);
    const manifest = {
        networkProfile: profile, chainId: network.chainId, evmChainId: network.evmChainId,
        network: network.tezosNode ?? 'https://l1-fixture.invalid',
        ...(network.evmNode ? { evmNode: network.evmNode } : {}),
        OriginatorAddress: SOURCE, AdminAddress: ADMIN, USDtTokenId: '0',
        DeploymentScope: 'FULL_DEPLOYMENT', Markets: ['XTZ', 'USDt'], MarketActivationApproved: true,
        ...ADDRESSES,
    };
    const plan = { schemaVersion: 1, contracts: {} };
    const contracts = {};
    const state = {};
    for (const [name, address] of Object.entries(ADDRESSES)) {
        if (address.startsWith('0x')) {
            const code = name === 'PythCore' ? '60016000' : '60026000';
            contracts[address] = { code: `0x${code}` };
            plan.contracts[name] = { kind: 'evm', codeSha256: sha256(Buffer.from(code, 'hex')) };
            continue;
        }
        const folder = path.join(directory, name);
        fs.mkdirSync(folder);
        const compiled = script(name);
        const contractPath = path.join(folder, 'contract.json');
        const storagePath = path.join(folder, 'storage.json');
        write(contractPath, compiled.code);
        write(storagePath, compiled.storage);
        const artifact = {
            target: name, preview: false, contractPath, storagePath,
            contractSha256: sha256(fs.readFileSync(contractPath)), storageSha256: sha256(fs.readFileSync(storagePath)),
            binding: { networkProfile: profile, chainId: manifest.chainId },
        };
        write(path.join(folder, 'artifact.json'), artifact);
        state[name] = { status: 'deployed', address, artifact };
        contracts[address] = structuredClone(compiled);
        plan.contracts[name] = { kind: 'michelson', artifact: `${name}/artifact.json` };
    }
    for (const name of ['Governance', 'TezFinOracle']) contracts[ADDRESSES[name]].storage.args[0].string = ADMIN;
    const comptroller = contracts[ADDRESSES.Comptroller].storage;
    comptroller.args[2].prim = 'False';
    comptroller.args[3] = ['USDt', 'XTZ'].map((asset) => ({
        prim: 'Elt', args: [{ string: `${asset}-USD` }, { string: ADDRESSES[asset === 'XTZ' ? 'CXTZ' : 'CUSDt'] }],
    }));
    for (const name of ['Governance', 'TezFinOracle', 'Comptroller']) {
        const file = `${name}/configured-storage.json`;
        write(path.join(directory, file), contracts[ADDRESSES[name]].storage);
        plan.contracts[name].expectedStorage = { path: file, sha256: sha256(fs.readFileSync(path.join(directory, file))) };
    }
    plan.contracts.Governance.storage = [equal(['administrator'], ref('AdminAddress')), equal(['pendingAdministrator'], null)];
    plan.contracts.TezFinOracle.storage = [equal(['admin'], ref('AdminAddress'))];
    plan.contracts.Comptroller.storage = [
        equal(['administrator'], ref('Governance')), equal(['oracleAddress'], ref('TezFinOracle')),
        equal(['transferPaused'], false), { path: ['marketNameToAddress'], sizeEquals: 2 },
        equal(['marketNameToAddress', { key: 'XTZ-USD' }], ref('CXTZ')),
        equal(['markets', { key: ref('CUSDt') }, 'borrowPaused'], false),
        equal(['closeFactorMantissa'], '500000000000000000'),
    ];
    for (const name of ['CXTZ', 'CUSDt']) plan.contracts[name].storage = [
        equal(['administrator'], ref('Governance')), equal(['comptrollerAddress'], ref('Comptroller')),
        equal(['interestRateModel'], ref('SharedRate')), equal(['reserveFactorMantissa'], '100000000000000000'),
    ];
    plan.contracts.CUSDt.storage.push(
        equal(['fa2_TokenAddress'], ref('USDt')), equal(['tokenId'], ref('USDtTokenId')),
    );
    plan.contracts.USDt.storage = [
        equal(['token_metadata', { key: ref('USDtTokenId') }, 'token_info', { key: 'decimals' }], '36'),
    ];
    plan.contracts.SharedRate.fullStorage = true;
    plan.contracts.TezFinOracle.views = [{
        name: 'getPrice', input: { string: 'XTZ-USD' },
        assertions: [{ path: ['args', '0', 'string'], maxAgeSeconds: 300 }, { path: ['args', '1', 'int'], min: '1' }],
    }];
    plan.contracts.PythCore.slots = [{ slot: `0x${'00'.repeat(32)}`, assertions: [equal([], `0x${'0'.repeat(24)}${ADDRESSES.PythImplementation.slice(2)}`)] }];
    plan.contracts.PythCore.calls = [{
        data: `0x96834ad3${'01'.repeat(32)}`,
        assertions: [{ path: [{ word: 0, signed: true }], min: '1' }, { path: [{ word: 3 }], maxAgeSeconds: 300 }],
    }];
    const manifestPath = path.join(directory, 'manifest.json');
    const checksPath = path.join(directory, 'checks.json');
    const journalPath = path.join(directory, 'deployment-state.json');
    const save = () => { write(manifestPath, manifest); write(checksPath, plan); write(journalPath, state); };
    save();
    const rpc = { chainId: network.chainId, publishTime: now - 30, price: 100n, fa2Decimals: '36', reorg: false, implementation: ADDRESSES.PythImplementation };
    const calls = [];
    t.mock.method(global, 'fetch', async (url, options) => {
        assert.ok(options.signal);
        const body = options.body ? JSON.parse(options.body) : undefined;
        calls.push({ url, body });
        if (url.includes('run_script_view')) {
            assert.ok(url.includes(`/blocks/${BLOCK}/`));
            if (rpc.viewError) return { ok: true, json: async () => ({ error: 'oracle validation failed' }) };
            return { ok: true, json: async () => ({ data: { prim: 'Pair', args: [
                { string: new Date(rpc.publishTime * 1000).toISOString() }, { int: rpc.price.toString() },
            ] } }) };
        }
        let value;
        if (url.endsWith('/chain_id')) value = rpc.chainId;
        else if (url.endsWith('/header')) value = { level: 100, timestamp: new Date(now * 1000).toISOString(), hash: BLOCK };
        else {
            assert.ok(['eth_chainId', 'eth_getBlockByNumber', 'eth_getCode', 'eth_call', 'eth_getStorageAt'].includes(body.method));
            let result;
            if (body.method === 'eth_chainId') result = `0x${network.evmChainId.toString(16)}`;
            else if (body.method === 'eth_getBlockByNumber') result = {
                number: '0x64', timestamp: `0x${now.toString(16)}`,
                hash: rpc.reorg && body.params[0] !== 'latest' ? `0x${'b'.repeat(64)}` : EVM_HASH,
            };
            else {
                assert.equal(body.params.at(-1), '0x64');
                if (body.method === 'eth_getCode') result = contracts[body.params[0]]?.code ?? '0x';
                else if (body.method === 'eth_getStorageAt') {
                    assert.equal(body.params[0], ADDRESSES.PythCore);
                    result = `0x${'0'.repeat(24)}${rpc.implementation.slice(2)}`;
                } else {
                    assert.equal(body.params[0].to, ADDRESSES.PythCore, 'only Pyth oracle calls cross into EVM');
                    result = `0x${[rpc.price, 1, -8, rpc.publishTime].map(word).join('')}`;
                }
            }
            value = { result };
        }
        return { ok: true, json: async () => value };
    });
    const reads = [];
    const toolkit = new TezosToolkit(manifest.network);
    for (const method of ['getScript', 'getStorage', 'getContract']) {
        t.mock.method(toolkit.rpc, method, async (address, options) => {
            reads.push({ method, address, block: options.block });
            assert.equal(options.block, BLOCK);
            if (rpc.missingSnapshot && method === 'getContract') throw new Error('RPC 404: snapshot unavailable');
            const data = contracts[address];
            if (!data) throw new Error('RPC 404: missing contract');
            return method === 'getScript' ? data : method === 'getStorage' ? data.storage : { script: data };
        });
    }
    t.mock.method(toolkit.contract, 'getBigMapKeyByID', async (id, key, schema, block) => {
        assert.equal(block, BLOCK);
        reads.push({ method: 'big-map', block });
        if (id.toString() === '13') {
            assert.equal(key, '0');
            return { token_id: '0', token_info: new Map([['decimals', rpc.fa2Decimals]]) };
        }
        return { borrowPaused: key === ADDRESSES.CXTZ, collateralFactor: key === ADDRESSES.CXTZ ? '400000000000000000' : '0' };
    });
    const services = { createToolkit: (endpoint) => { assert.equal(endpoint, manifest.network); return toolkit; } };
    return {
        directory, manifest, plan, manifestPath, checksPath, journalPath, state, contracts, rpc, calls, reads, save, services,
        run: () => checkDeployment(profile, manifestPath, checksPath, services),
    };
}

test('complete L2 deployments pass with Michelson FA2 USDt and EVM only for Pyth oracle dependencies', async (t) => {
    for (const profile of ['etherlink-shadownet', 'etherlink-mainnet']) {
        const f = fixture(t, profile);
        const before = [f.manifestPath, f.checksPath, f.journalPath].map((file) => sha256(fs.readFileSync(file)));
        const report = await f.run();
        assert.equal(report.status, 'PASS', JSON.stringify(report.checks));
        assert.equal(report.scope, 'DEPLOYMENT');
        for (const name of Object.keys(ADDRESSES)) assert.equal(report.checks.find((item) => item.name === name).status, 'PASS');
        assert.ok(f.reads.some((item) => item.method === 'big-map'));
        assert.ok(f.reads.some((item) => item.address === ADDRESSES.USDt && item.method === 'getScript'));
        assert.ok(f.calls.filter((item) => item.body?.method === 'eth_call').every((item) => item.body.params[0].to === ADDRESSES.PythCore));
        const implicitView = f.calls.find((item) => item.url.includes('run_script_view')).body;
        assert.equal(implicitView.payer, implicitView.source);
        assert.deepEqual([f.manifestPath, f.checksPath, f.journalPath].map((file) => sha256(fs.readFileSync(file))), before);
        assert.equal(fs.existsSync(path.join(f.directory, 'pipeline.lock')), false);
    }
});

test('a contract view caller is sent as source only, never as the implicit-only payer', async (t) => {
    const f = fixture(t, 'etherlink-shadownet');
    f.plan.contracts.TezFinOracle.views[0].source = { $ref: 'Comptroller' };
    f.save();
    const report = await f.run();
    assert.equal(report.status, 'PASS', JSON.stringify(report.checks));
    const view = f.calls.find((item) => item.url.includes('run_script_view')).body;
    assert.equal(view.source, f.manifest.Comptroller);
    assert.equal(Object.hasOwn(view, 'payer'), false);
});

test('inventory rejects missing expected contracts, uncovered manifest dependencies, unsupported checks and changed artifacts before RPC', async (t) => {
    for (const change of [
        (f) => { delete f.manifest.CUSDt; },
        (f) => { delete f.plan.contracts.CUSDt; },
        (f) => { f.manifest.nested = { dependency: `0x${'44'.repeat(20)}` }; },
        (f) => { f.manifest.BadMarket = 'KT1-invalid-checksum'; },
        (f) => { f.plan.contracts.CUSDt.kind = 'unsupported'; },
        (f) => { f.plan.contracts.USDt.kind = 'evm'; },
        (f) => { f.plan.contracts.CUSDt.storage = [{ path: ['administrator'], eq: ref('Governance') }]; },
        (f) => { fs.appendFileSync(f.state.CUSDt.artifact.contractPath, '\n'); },
        (f) => { f.state.CUSDt.status = 'injected'; },
    ]) {
        const f = fixture(t);
        change(f);
        f.save();
        const report = await f.run();
        assert.equal(report.status, 'FAIL');
        assert.ok(report.checks.some((item) => ['inventory-artifacts', 'deployment-journal'].includes(item.name) && item.status === 'FAIL'));
        assert.equal(f.calls.length, 0);
        assert.equal(f.reads.length, 0);
    }
});

test('market code, relationships, risk settings and immutable IRM parameters are verified rather than just core', async (t) => {
    for (const [target, change] of [
        ['CUSDt', (f) => { delete f.contracts[ADDRESSES.CUSDt]; }],
        ['CUSDt', (f) => { f.contracts[ADDRESSES.CUSDt].code[0].args[0].prim = 'string'; }],
        ['CUSDt', (f) => { f.contracts[ADDRESSES.CUSDt].storage.args[2].string = ADDRESSES.Governance; }],
        ['CUSDt', (f) => { f.contracts[ADDRESSES.CUSDt].storage.args[3].int = '0'; }],
        ['CUSDt', (f) => { f.contracts[ADDRESSES.CUSDt].storage.args[4].string = ADDRESSES.Governance; }],
        ['CUSDt', (f) => { f.contracts[ADDRESSES.CUSDt].storage.args[5].int = '1'; }],
        ['Comptroller', (f) => { f.contracts[ADDRESSES.Comptroller].storage.args[2].prim = 'True'; }],
        ['SharedRate', (f) => { f.contracts[ADDRESSES.SharedRate].storage.args[0].int = '1'; }],
    ]) {
        const f = fixture(t);
        change(f);
        const report = await f.run();
        assert.equal(report.status, 'FAIL');
        assert.equal(report.checks.find((item) => item.name === target).status, 'FAIL');
    }
});

test('oracle prices, FA2 decimals, Pyth bytecode and snapshot stability fail explicitly', async (t) => {
    for (const [target, change] of [
        ['PythCore', (f) => { f.rpc.publishTime -= 400; }],
        ['TezFinOracle', (f) => { f.rpc.publishTime += 100; }],
        ['PythCore', (f) => { f.rpc.price = -1n; }],
        ['USDt', (f) => { f.rpc.fa2Decimals = '3138'; }],
        ['PythCore', (f) => { f.rpc.implementation = ADDRESSES.PythCore; }],
        ['TezFinOracle', (f) => { f.rpc.viewError = true; }],
        ['PythImplementation', (f) => { delete f.contracts[ADDRESSES.PythImplementation]; }],
        ['evm-snapshot', (f) => { f.rpc.reorg = true; }],
    ]) {
        const f = fixture(t);
        change(f);
        const report = await f.run();
        assert.equal(report.status, 'FAIL', JSON.stringify(report.checks));
        assert.equal(report.checks.find((item) => item.name === target).status, 'FAIL');
    }
});

test('wrong networks stop reads and missing pinned storage never falls back to head', async (t) => {
    const f = fixture(t);
    f.rpc.chainId = 'NetXdQprcVkpaWU';
    let report = await f.run();
    assert.equal(report.checks.find((item) => item.name === 'rpc').status, 'FAIL');
    assert.equal(f.reads.length, 0);
    f.rpc.chainId = f.manifest.chainId;
    f.rpc.missingSnapshot = true;
    report = await f.run();
    assert.equal(report.status, 'FAIL');
    assert.ok(f.reads.every((item) => item.block === BLOCK));
});

test('L1 manifests and inline legacy artifacts do not require a core journal or a fixed target count', async (t) => {
    const f = fixture(t, 'mainnet');
    const selected = Object.fromEntries(['networkProfile', 'chainId', 'network', 'OriginatorAddress', 'AdminAddress', 'Governance'].map((key) => [key, f.manifest[key]]));
    write(f.manifestPath, selected);
    f.plan.contracts = { Governance: { ...f.plan.contracts.Governance, artifact: f.state.Governance.artifact } };
    write(f.checksPath, f.plan);
    fs.unlinkSync(f.journalPath);
    const report = await f.run();
    assert.equal(report.status, 'PASS', JSON.stringify(report.checks));
    assert.equal(report.checks.find((item) => item.name === 'deployment-journal').details.present, false);
    delete f.plan.contracts.Governance.artifact;
    delete f.plan.contracts.Governance.expectedStorage;
    f.plan.contracts.Governance.codeSha256 = sha256(JSON.stringify(canonicalizeMicheline(f.contracts[ADDRESSES.Governance].code)));
    write(f.checksPath, f.plan);
    assert.equal((await f.run()).status, 'PASS');
    f.contracts[ADDRESSES.Governance].code[0].args[0].prim = 'string';
    assert.equal((await f.run()).checks.find((item) => item.name === 'Governance').status, 'FAIL');
});

test('public EVM account references cannot hide contracts from deployment coverage', async (t) => {
    const f = fixture(t);
    f.manifest.UpdaterAddress = `0x${'44'.repeat(20)}`;
    f.plan.accounts = ['UpdaterAddress'];
    f.save();
    assert.equal((await f.run()).status, 'PASS');
    f.manifest.UpdaterAddress = ADDRESSES.PythCore;
    f.save();
    const report = await f.run();
    assert.equal(report.checks.find((item) => item.name === 'accounts').status, 'FAIL');
});
test('a configuration journal cannot be ignored while an operation is unresolved', async (t) => {
    const f = fixture(t);
    const file = path.join(f.directory, 'configuration-state.json');
    write(file, { intent: 'test-intent', stages: { setting: { status: 'injected' } } });
    const report = await f.run();
    assert.equal(report.status, 'FAIL');
    assert.match(report.checks.find((item) => item.name === 'deployment-journal').error, /configuration journal/);
    assert.equal(f.calls.length, 0);
    assert.equal(f.reads.length, 0);
    write(file, { intent: 'test-intent', stages: { setting: {
        status: 'confirmed', operationHash: 'op4Jv8xz8HwhCdbHsM1sWEAihGTS2jHGFkp6Mj1mvb1FD2zUB3U',
    } } });
    assert.equal((await f.run()).status, 'PASS');
});

test('reports persist results, protect inputs and locks, and the CLI exits nonzero without signing credentials', async (t) => {
    const f = fixture(t);
    const output = path.join(f.directory, 'result.json');
    const args = ['--profile', 'etherlink-shadownet', '--manifest', f.manifestPath, '--checks', f.checksPath, '--output', output];
    assert.equal((await main(args, f.services)).status, 'PASS');
    assert.equal(JSON.parse(fs.readFileSync(output)).status, 'PASS');
    await assert.rejects(main(args, f.services), /EEXIST/);
    for (const name of ['manifest.json', 'checks.json', 'pipeline.lock']) {
        await assert.rejects(main([...args.slice(0, -1), path.join(f.directory, name)], f.services), /Report output cannot/);
    }
    const lock = path.join(f.directory, 'pipeline.lock');
    fs.writeFileSync(lock, 'existing-operator-pid\n');
    const failure = path.join(f.directory, 'failure.json');
    assert.equal((await main([...args.slice(0, -1), failure], f.services)).status, 'FAIL');
    assert.equal(fs.readFileSync(lock, 'utf8'), 'existing-operator-pid\n');
    fs.unlinkSync(lock);
    delete f.manifest.CUSDt;
    f.save();
    const env = { ...process.env };
    for (const key of ['TEZOS_PRIVATE_KEY', 'TEZOS_MNEMONIC', 'L2_CORE_DEPLOY_CONFIRM']) delete env[key];
    const result = spawnSync(process.execPath, [
        path.join(__dirname, '../check_deployment.js'), ...args.slice(0, -1), path.join(f.directory, 'cli.json'),
    ], { env, encoding: 'utf8', timeout: 10000 });
    assert.equal(result.status, 1, result.stderr);
    assert.equal(JSON.parse(fs.readFileSync(path.join(f.directory, 'cli.json'))).status, 'FAIL');
});
