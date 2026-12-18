const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { TezosToolkit } = require('@taquito/taquito');
const { validateContractAddress, validateKeyHash, validateOperation, ValidationResult } = require('@taquito/utils');
const { verifyExistingContract, canonicalizeMicheline, withDeploymentLock } = require('./util.js');
const { getNetworkProfile, checkNetworkExpectation, validateRpcUrl } = require('./network_profiles.js');
const { checkRpcPair, evmRpc, rpcJson, michelsonBlock } = require('./rpc_pair.js');

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const HASH = /^[0-9a-f]{64}$/;
const OPERATORS = ['equals', 'min', 'max', 'sizeEquals', 'maxAgeSeconds'];
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const same = (left, right) => JSON.stringify(canonicalizeMicheline(left)) === JSON.stringify(canonicalizeMicheline(right));
const isContract = (value) => typeof value === 'string' &&
    (EVM_ADDRESS.test(value) || validateContractAddress(value) === ValidationResult.VALID);
const identity = (address) => EVM_ADDRESS.test(address) ? address.toLowerCase() : address;

function keys(value, allowed, label) {
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        Object.keys(value).some((key) => !allowed.includes(key))) {
        throw new Error(`Invalid or unsupported ${label}`);
    }
}

function evidence(file) {
    const bytes = fs.readFileSync(file);
    return { value: JSON.parse(bytes.toString('utf8')), sha256: sha256(bytes) };
}

function resolve(value, manifest) {
    if (value && typeof value === 'object') {
        if (Object.hasOwn(value, '$ref')) {
            keys(value, ['$ref'], 'manifest reference');
            if (typeof value.$ref !== 'string' || !Object.hasOwn(manifest, value.$ref)) {
                throw new Error(`Missing manifest reference ${value.$ref}`);
            }
            return manifest[value.$ref];
        }
        return Array.isArray(value) ? value.map((item) => resolve(item, manifest))
            : Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolve(item, manifest)]));
    }
    return value;
}

function normalize(value) {
    if (value === undefined) throw new Error('Expected state path returned no value');
    if (typeof value === 'number' || typeof value === 'bigint') return value.toString();
    if (value && typeof value.toFixed === 'function') return value.toFixed();
    if (value && typeof value.get === 'function') throw new Error('Use map key selectors or sizeEquals for maps');
    if (Array.isArray(value)) return value.map(normalize);
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalize(item)]));
    }
    return value;
}

function assertions(items) {
    if (!Array.isArray(items) || !items.length) throw new Error('A nonempty assertions array is required');
    for (const item of items) {
        keys(item, ['path', ...OPERATORS], 'state assertion');
        if (!Array.isArray(item.path) || OPERATORS.filter((key) => Object.hasOwn(item, key)).length !== 1) {
            throw new Error('Each assertion requires a path and exactly one supported operator');
        }
        for (const segment of item.path) {
            if (typeof segment === 'string' && !['__proto__', 'prototype', 'constructor'].includes(segment)) continue;
            if (segment && Object.hasOwn(segment, 'word')) {
                keys(segment, ['word', 'signed'], 'ABI word selector');
                if (!Number.isSafeInteger(segment.word) || segment.word < 0 ||
                    (segment.signed !== undefined && typeof segment.signed !== 'boolean')) throw new Error('Invalid ABI word selector');
                continue;
            }
            keys(segment, ['key'], 'map selector');
            if (!Object.hasOwn(segment, 'key')) throw new Error('Map selectors require key');
        }
    }
}

async function assertState(root, items, manifest, timestamp) {
    for (const item of items) {
        let value = root;
        for (const segment of item.path) {
            if (typeof segment === 'string') {
                if (value == null || !Object.hasOwn(value, segment)) throw new Error(`Missing state path ${JSON.stringify(item.path)}`);
                value = value[segment];
            } else if (Object.hasOwn(segment, 'word')) {
                if (typeof value !== 'string' || !/^0x(?:[0-9a-fA-F]{64})+$/.test(value) ||
                    segment.word >= (value.length - 2) / 64) throw new Error('ABI word selector requires a complete ABI response');
                let word = BigInt(`0x${value.slice(2 + segment.word * 64, 2 + (segment.word + 1) * 64)}`);
                if (segment.signed && word >= (1n << 255n)) word -= 1n << 256n;
                value = word.toString();
            } else {
                if (typeof value?.get !== 'function') throw new Error('Map selector applied to a non-map value');
                value = await value.get(resolve(segment.key, manifest));
            }
        }
        const operator = OPERATORS.find((key) => Object.hasOwn(item, key));
        const expected = resolve(item[operator], manifest);
        let matches;
        if (operator === 'equals') matches = same(normalize(value), normalize(expected));
        else if (operator === 'sizeEquals') {
            if (!Number.isSafeInteger(expected) || expected < 0 || !Number.isSafeInteger(value?.size)) {
                throw new Error('sizeEquals requires a finite enumerable map and nonnegative integer');
            }
            matches = value.size === expected;
        } else if (operator === 'maxAgeSeconds') {
            if (!Number.isSafeInteger(expected) || expected < 0) throw new Error('Invalid maxAgeSeconds');
            const published = typeof value === 'string' && !/^[0-9]+$/.test(value)
                ? Date.parse(value) / 1000 : Number(value);
            matches = Number.isSafeInteger(published) && timestamp >= published && timestamp - published <= expected;
        } else {
            const actualInteger = BigInt(normalize(value));
            const expectedInteger = BigInt(expected);
            matches = operator === 'min' ? actualInteger >= expectedInteger : actualInteger <= expectedInteger;
        }
        if (!matches) throw new Error(`State assertion ${operator} failed at ${JSON.stringify(item.path)}`);
    }
}

function hashedJson(description, base) {
    keys(description, ['path', 'sha256'], 'expected storage file');
    if (typeof description.path !== 'string' || !HASH.test(description.sha256)) throw new Error('File path and SHA-256 are required');
    const loaded = evidence(path.resolve(base, description.path));
    if (loaded.sha256 !== description.sha256) throw new Error(`File hash changed: ${description.path}`);
    return loaded;
}

function artifactFiles(description, name, manifest, base) {
    const artifactFile = typeof description === 'string' ? path.resolve(base, description) : undefined;
    const artifact = artifactFile ? evidence(artifactFile).value : description;
    if (!artifact || artifact.preview === true || (artifact.target !== undefined && artifact.target !== name)) {
        throw new Error(`${name} requires a matching non-preview artifact`);
    }
    for (const [key, value] of Object.entries(artifact.binding ?? {})) {
        if (!Object.hasOwn(manifest, key) || !same(value, manifest[key])) throw new Error(`${name} artifact binding differs: ${key}`);
    }
    const directory = artifactFile ? path.dirname(artifactFile) : base;
    const code = hashedJson({ path: artifact.contractPath, sha256: artifact.contractSha256 }, directory);
    const storage = hashedJson({ path: artifact.storagePath, sha256: artifact.storageSha256 }, directory);
    return { code: code.value, storage: storage.value, contractSha256: code.sha256, storageSha256: storage.sha256 };
}

function inventory(manifest, plan, base, network) {
    keys(plan, ['schemaVersion', 'contracts', 'accounts'], 'deployment checks document');
    if (plan.schemaVersion !== 1 || !plan.contracts || Array.isArray(plan.contracts) ||
        !Object.keys(plan.contracts).length) throw new Error('An explicit nonempty expected contract inventory is required');
    const specs = new Map();
    for (const [name, descriptor] of Object.entries(plan.contracts)) {
        if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(name)) throw new Error(`Invalid contract name ${name}`);
        keys(descriptor, ['kind', 'address', 'artifact', 'codeSha256', 'expectedStorage', 'fullStorage', 'storage', 'views', 'calls', 'slots'], `${name} contract checks`);
        const address = resolve(descriptor.address ?? { $ref: name }, manifest);
        if (!['michelson', 'evm'].includes(descriptor.kind) || !isContract(address) ||
            (descriptor.kind === 'evm') !== EVM_ADDRESS.test(address)) throw new Error(`Invalid kind/address for ${name}`);
        if (descriptor.fullStorage !== undefined && typeof descriptor.fullStorage !== 'boolean') throw new Error('fullStorage must be boolean');
        const spec = { ...descriptor, address };
        if (descriptor.kind === 'michelson') {
            if (descriptor.calls !== undefined || descriptor.slots !== undefined ||
                Boolean(descriptor.artifact) === Boolean(descriptor.codeSha256)) throw new Error(`${name} needs either an artifact or reviewed codeSha256`);
            if (descriptor.artifact) spec.files = artifactFiles(descriptor.artifact, name, manifest, base);
            if (descriptor.expectedStorage) {
                if (!spec.files) throw new Error('expectedStorage requires an artifact');
                spec.files.storage = hashedJson(descriptor.expectedStorage, base).value;
            }
            if (descriptor.fullStorage && !spec.files) throw new Error('fullStorage requires an artifact');
            if (descriptor.storage !== undefined) assertions(descriptor.storage);
            if (descriptor.views !== undefined) {
                if (!Array.isArray(descriptor.views) || !descriptor.views.length) throw new Error('views must be nonempty');
                for (const view of descriptor.views) {
                    keys(view, ['name', 'input', 'source', 'assertions'], 'Michelson view');
                    if (typeof view.name !== 'string' || !view.name || !view.input || typeof view.input !== 'object') throw new Error('View name and Micheline input required');
                    assertions(view.assertions);
                }
            }
        } else {
            if (!network.evmChainId || descriptor.artifact !== undefined || descriptor.expectedStorage !== undefined ||
                descriptor.fullStorage !== undefined || descriptor.storage !== undefined || descriptor.views !== undefined) {
                throw new Error(`Unsupported EVM configuration for ${name}`);
            }
            for (const [collection, field] of [['calls', 'data'], ['slots', 'slot']]) {
                if (descriptor[collection] === undefined) continue;
                if (!Array.isArray(descriptor[collection]) || !descriptor[collection].length) throw new Error(`${collection} must be nonempty`);
                for (const entry of descriptor[collection]) {
                    keys(entry, [field, 'assertions'], `EVM ${collection}`);
                    if (typeof entry[field] !== 'string' || !/^0x[0-9a-fA-F]+$/.test(entry[field]) ||
                        (field === 'data' && (entry.data.length < 10 || entry.data.length % 2))) throw new Error(`Invalid EVM ${field}`);
                    assertions(entry.assertions);
                }
            }
        }
        if (descriptor.codeSha256 !== undefined && !HASH.test(descriptor.codeSha256)) throw new Error(`Invalid codeSha256 for ${name}`);
        if (descriptor.kind === 'evm' && !descriptor.codeSha256) throw new Error(`${name} requires reviewed EVM codeSha256`);
        specs.set(name, spec);
    }
    if (plan.accounts !== undefined && !Array.isArray(plan.accounts)) throw new Error('accounts must be an array of manifest keys');
    const accounts = (plan.accounts ?? []).map((name) => {
        const address = resolve({ $ref: name }, manifest);
        if (typeof address !== 'string' || !(EVM_ADDRESS.test(address) || validateKeyHash(address) === ValidationResult.VALID)) {
            throw new Error(`Invalid public account reference ${name}`);
        }
        if (EVM_ADDRESS.test(address) && !network.evmChainId) throw new Error('EVM accounts require an EVM network profile');
        return address;
    });
    const covered = new Set([...specs.values()].map((item) => identity(item.address)).concat(accounts.map(identity)));
    const visit = (value, location) => {
        if (typeof value === 'string' && (value.startsWith('KT1') || (value.startsWith('0x') && value.length === 42)) &&
            !isContract(value)) throw new Error(`Invalid manifest contract address: ${location}`);
        if (isContract(value) && !covered.has(identity(value))) throw new Error(`Manifest contract is not covered: ${location}`);
        if (value && typeof value === 'object') {
            for (const [key, child] of Object.entries(value)) visit(child, `${location}.${key}`);
        }
    };
    visit(manifest, '$');
    return { specs, accounts };
}

async function rpcSnapshot(profile, manifest) {
    const network = getNetworkProfile(profile);
    const endpoints = { networkProfile: profile, tezosNode: manifest.network, evmNode: manifest.evmNode ?? network.evmNode };
    if (network.evmChainId) return { endpoints, ...await checkRpcPair(profile, endpoints) };
    const chainId = await rpcJson(`${endpoints.tezosNode}/chains/main/chain_id`, 'Michelson chain ID');
    checkNetworkExpectation(profile, manifest.networkProfile, chainId, endpoints.tezosNode);
    if (chainId !== manifest.chainId) throw new Error('Manifest/RPC chain mismatch');
    const header = michelsonBlock(await rpcJson(`${endpoints.tezosNode}/chains/main/blocks/head/header`, 'Michelson head'));
    const age = Math.floor(Date.now() / 1000) - header.timestamp;
    if (age > 120 || age < -30) throw new Error('Michelson head is stale or in the future');
    return { endpoints, chainId, commonBlock: { ...header, michelsonHash: header.hash } };
}

async function verifyMichelson(tezos, manifest, name, spec, snapshot) {
    const block = snapshot.commonBlock.michelsonHash;
    if (spec.files) {
        await verifyExistingContract(tezos, spec.address, spec.files.code, spec.files.storage, name, block, spec.fullStorage);
    } else {
        const script = await tezos.rpc.getScript(spec.address, { block });
        if (sha256(JSON.stringify(canonicalizeMicheline(script.code))) !== spec.codeSha256) throw new Error('Michelson code hash mismatch');
    }
    if (spec.storage) {
        const storage = await tezos.contract.getStorage(spec.address, undefined, block);
        await assertState(storage, spec.storage, manifest, snapshot.commonBlock.timestamp);
    }
    for (const view of spec.views ?? []) {
        const source = resolve(view.source ?? { $ref: 'OriginatorAddress' }, manifest);
        if (!(typeof source === 'string' && (validateContractAddress(source) === ValidationResult.VALID ||
            validateKeyHash(source) === ValidationResult.VALID))) throw new Error('A valid public Michelson view source is required');
        const response = await rpcJson(`${snapshot.endpoints.tezosNode}/chains/main/blocks/${block}/helpers/scripts/run_script_view`, 'Michelson view', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                contract: spec.address, view: view.name, input: resolve(view.input, manifest),
                chain_id: snapshot.chainId, source, gas: '1040000', unparsing_mode: 'Readable',
                // The node only accepts implicit payers; a contract caller is passed as source alone.
                ...(validateKeyHash(source) === ValidationResult.VALID ? { payer: source } : {}),
            }),
        });
        if (response.error || response.data === undefined) throw new Error(`View ${view.name} failed: ${JSON.stringify(response)}`);
        await assertState(response.data, view.assertions, manifest, snapshot.commonBlock.timestamp);
    }
}

async function verifyEvm(manifest, spec, snapshot) {
    const block = `0x${snapshot.commonBlock.level.toString(16)}`;
    const rpc = snapshot.endpoints.evmNode;
    const code = await evmRpc(rpc, 'eth_getCode', [spec.address, block]);
    if (typeof code !== 'string' || !/^0x(?:[0-9a-fA-F]{2})+$/.test(code) ||
        sha256(Buffer.from(code.slice(2), 'hex')) !== spec.codeSha256) throw new Error('EVM bytecode missing or hash mismatch');
    for (const call of spec.calls ?? []) {
        const result = await evmRpc(rpc, 'eth_call', [{ to: spec.address, data: call.data }, block]);
        await assertState(result, call.assertions, manifest, snapshot.commonBlock.timestamp);
    }
    for (const slot of spec.slots ?? []) {
        const result = await evmRpc(rpc, 'eth_getStorageAt', [spec.address, slot.slot, block]);
        await assertState(result, slot.assertions, manifest, snapshot.commonBlock.timestamp);
    }
}

async function checkDeployment(profile, manifestFile, checksFile, overrides = {}) {
    const manifestPath = path.resolve(manifestFile);
    const checksPath = path.resolve(checksFile);
    const report = {
        schemaVersion: 1, scope: 'DEPLOYMENT', networkProfile: profile, manifestPath, checksPath,
        checkedAt: new Date().toISOString(), status: 'FAIL', checks: [],
    };
    const check = async (name, action) => {
        try {
            const details = await action();
            report.checks.push({ name, status: 'PASS', details });
            return true;
        } catch (error) {
            report.checks.push({ name, status: 'FAIL', error: error.message });
            return false;
        }
    };
    try {
        await withDeploymentLock(path.dirname(manifestPath), async () => {
            let manifest;
            let specs;
            let accounts;
            if (!await check('inventory-artifacts', () => {
                const loadedManifest = evidence(manifestPath);
                const plan = evidence(checksPath);
                manifest = loadedManifest.value;
                const network = getNetworkProfile(profile);
                if ((manifest.networkProfile !== undefined && manifest.networkProfile !== profile) ||
                    !manifest.chainId || (network.chainId && manifest.chainId !== network.chainId) ||
                    (network.evmChainId && manifest.evmChainId !== network.evmChainId)) throw new Error('Manifest profile/chain binding mismatch');
                if (validateRpcUrl(manifest.network, 'Manifest Michelson RPC') !== manifest.network ||
                    (manifest.evmNode !== undefined && validateRpcUrl(manifest.evmNode, 'Manifest EVM RPC') !== manifest.evmNode)) throw new Error('Manifest RPC endpoints must be normalized');
                ({ specs, accounts } = inventory(manifest, plan.value, path.dirname(checksPath), network));
                return { manifestSha256: loadedManifest.sha256, checksSha256: plan.sha256, contracts: [...specs.keys()], accounts };
            })) return;
            if (!await check('deployment-journal', () => {
                const file = path.join(path.dirname(manifestPath), 'deployment-state.json');
                const details = { present: fs.existsSync(file) };
                if (details.present) {
                    const loaded = evidence(file);
                    details.sha256 = loaded.sha256;
                    for (const [name, stage] of Object.entries(loaded.value)) {
                        const spec = specs.get(name);
                        if (!spec || stage.status !== 'deployed' || stage.address !== spec.address || stage.artifact?.preview === true) {
                            throw new Error(`Unresolved or mismatched journal stage ${name}`);
                        }
                        if (stage.artifact && spec.files &&
                            (stage.artifact.contractSha256 !== spec.files.contractSha256 ||
                             stage.artifact.storageSha256 !== spec.files.storageSha256)) throw new Error(`${name} journal artifact hashes differ`);
                    }
                }
                const configurationFile = path.join(path.dirname(manifestPath), 'configuration-state.json');
                if (fs.existsSync(configurationFile)) {
                    const loaded = evidence(configurationFile);
                    const stages = loaded.value?.stages;
                    if (!stages || typeof stages !== 'object' || Array.isArray(stages) ||
                        Object.values(stages).some((stage) => stage.status !== 'confirmed' ||
                            validateOperation(stage.operationHash ?? '') !== ValidationResult.VALID)) {
                        throw new Error('Unresolved or invalid configuration journal');
                    }
                    details.configurationSha256 = loaded.sha256;
                }
                return details;
            })) return;
            let snapshot;
            if (!await check('rpc', async () => {
                snapshot = await rpcSnapshot(profile, manifest);
                return snapshot;
            })) return;
            const tezos = (overrides.createToolkit ?? ((rpc) => new TezosToolkit(rpc)))(manifest.network);
            const evmAccounts = accounts.filter((address) => EVM_ADDRESS.test(address));
            if (evmAccounts.length) {
                await check('accounts', async () => {
                    for (const address of evmAccounts) {
                        const code = await evmRpc(snapshot.endpoints.evmNode, 'eth_getCode', [address, `0x${snapshot.commonBlock.level.toString(16)}`]);
                        if (code !== '0x') throw new Error(`Public account ${address} has contract bytecode; describe it as a contract`);
                    }
                    return { addresses: evmAccounts };
                });
            }
            for (const [name, spec] of specs) {
                await check(name, async () => {
                    if (spec.kind === 'michelson') await verifyMichelson(tezos, manifest, name, spec, snapshot);
                    else await verifyEvm(manifest, spec, snapshot);
                    return { kind: spec.kind, address: spec.address, block: snapshot.commonBlock.level,
                        ...(spec.files ? { contractSha256: spec.files.contractSha256, storageSha256: spec.files.storageSha256 } : { codeSha256: spec.codeSha256 }) };
                });
            }
            if (evmAccounts.length || [...specs.values()].some((item) => item.kind === 'evm')) {
                await check('evm-snapshot', async () => {
                    const block = await evmRpc(snapshot.endpoints.evmNode, 'eth_getBlockByNumber', [`0x${snapshot.commonBlock.level.toString(16)}`, false]);
                    if (block?.hash !== snapshot.commonBlock.evmHash) throw new Error('EVM snapshot changed during verification');
                    return { hash: block.hash };
                });
            }
        });
    } catch (error) {
        report.checks.push({ name: 'run', status: 'FAIL', error: error.message });
    }
    report.status = report.checks.length > 0 && report.checks.every((item) => item.status === 'PASS') ? 'PASS' : 'FAIL';
    return report;
}

async function main(argv = process.argv.slice(2), overrides = {}) {
    const options = {};
    for (let index = 0; index < argv.length; index += 2) {
        if (!['--profile', '--manifest', '--checks', '--output'].includes(argv[index]) ||
            !argv[index + 1] || argv[index + 1].startsWith('--') || options[argv[index]] !== undefined) throw new Error(`Invalid option ${argv[index]}`);
        options[argv[index]] = argv[index + 1];
    }
    if (!options['--profile'] || !options['--manifest'] || !options['--checks']) {
        throw new Error('Usage: check_deployment.js --profile PROFILE --manifest PATH --checks PATH [--output NEW_FILE]');
    }
    getNetworkProfile(options['--profile']);
    const manifest = path.resolve(options['--manifest']);
    const checks = path.resolve(options['--checks']);
    const output = options['--output'] ? path.resolve(options['--output'])
        : path.join(path.dirname(manifest), `postdeploy-check-${crypto.randomUUID()}.json`);
    if (['manifest.json', 'deployment-state.json', 'pipeline.lock', path.basename(manifest), path.basename(checks)].includes(path.basename(output))) {
        throw new Error('Report output cannot use a deployment input or pipeline lock filename');
    }
    const descriptor = fs.openSync(output, 'wx', 0o600);
    let report;
    try {
        report = await checkDeployment(options['--profile'], manifest, checks, overrides);
        fs.writeFileSync(descriptor, `${JSON.stringify(report, null, 2)}\n`);
        fs.fsyncSync(descriptor);
    } finally {
        fs.closeSync(descriptor);
    }
    console.log(`[INFO] Deployment checks: ${report.status}; report: ${output}`);
    for (const item of report.checks.filter((entry) => entry.status === 'FAIL')) console.error(`[ERROR] ${item.name}: ${item.error}`);
    return report;
}

if (require.main === module) {
    main().then((report) => { if (report.status !== 'PASS') process.exitCode = 1; }).catch((error) => {
        console.error(`[ERROR] Deployment check failed: ${error.message}`);
        process.exitCode = 1;
    });
}

module.exports = { checkDeployment, assertState, main };
