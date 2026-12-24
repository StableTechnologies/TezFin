const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { TezosToolkit } = require('@taquito/taquito');
const { validateContractAddress, validateKeyHash, validateOperation, ValidationResult } = require('@taquito/utils');
const {
    config, createTezosClient, michelineScriptEqual, micheline_equal, verifyExistingContract,
    decodeTezosAddressBytes, transactionLimits, canonicalizeMicheline, BeforeBroadcastError,
} = require('./util.js');
const { getNetworkProfile, checkNetworkExpectation } = require('./network_profiles.js');
const { checkRpcPair, evmRpc, rpcJson } = require('./rpc_pair.js');
const { assertState } = require('./check_deployment.js');

const TARGETS = ['TezFinOracle', 'Governance', 'Comptroller', 'ERC20NacHelper',
    'CXTZ_IRM', 'CERC20_IRM', 'CXTZ', 'CERC20'];
const DEPENDENCIES = {
    Comptroller: ['Governance', 'TezFinOracle'],
    CXTZ: ['Governance', 'Comptroller', 'CXTZ_IRM'],
    CERC20: ['Governance', 'Comptroller', 'CERC20_IRM', 'ERC20NacHelper'],
};
const TOKENS = {
    'etherlink-mainnet': '0x2C03058C8AFC06713be23e58D2febC8337dbfE6A',
    'etherlink-shadownet': '0xcaF86109F34d74DE0e554FD5E652C412517374fb',
};
const GATEWAY = 'KT18oDJJKXMKhfE1bSuAPGp92pYcwVDiqsPw';
// ERC-1967 implementation slot; Pyth Core is an upgradeable proxy, so the proxy bytecode alone does not pin its logic.
const IMPLEMENTATION_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const SCALE = 10n ** 18n;
const SEIZE_SHARE = '4761904761904761';
const digest = (value) => crypto.createHash('sha256').update(JSON.stringify(canonicalizeMicheline(value))).digest('hex');
const codeHash = (code) => crypto.createHash('sha256').update(Buffer.from(code.slice(2), 'hex')).digest('hex');
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const equal = (path, equals) => ({ path, equals });
const SECONDS_PER_YEAR = 31536000n;
const KINK = '880000000000000000';
// Historical USDt curve: L1 per-block slopes at 6 s/block, expressed per year (6.00% borrow APR at the 88% kink).
const USDT_ANNUAL_SLOPES = { multiplier: 12970000000n * 5256000n, jump: 697500000000n * 5256000n };

// IRM accrues per Michelson level, so per-block slopes must follow the network's block time.
function irmForBlockTime(symbol, blockTimeMs) {
    if (!Number.isSafeInteger(blockTimeMs) || blockTimeMs <= 0) throw new Error('Network profile requires a positive integer blockTimeMs');
    if (symbol === 'XTZ') return { baseRatePerBlock: '0', multiplierPerBlock: '0', jumpMultiplierPerBlock: '0', kink: KINK };
    const divisor = SECONDS_PER_YEAR * 1000n;
    const perBlock = (annual) => ((annual * BigInt(blockTimeMs) * 2n + divisor) / (2n * divisor)).toString();
    return { baseRatePerBlock: '0', multiplierPerBlock: perBlock(USDT_ANNUAL_SLOPES.multiplier),
        jumpMultiplierPerBlock: perBlock(USDT_ANNUAL_SLOPES.jump), kink: KINK };
}

function annualRates(market, blockTimeMs) {
    const blocksPerYear = Number(SECONDS_PER_YEAR) * 1000 / blockTimeMs;
    const { baseRatePerBlock, multiplierPerBlock, jumpMultiplierPerBlock, kink } = market.irm;
    const k = Number(kink) / 1e18;
    const rows = {};
    for (const utilization of [0.5, 0.8, k, 0.95, 1]) {
        const perBlock = (Number(baseRatePerBlock) + Math.min(utilization, k) * Number(multiplierPerBlock) +
            Math.max(utilization - k, 0) * Number(jumpMultiplierPerBlock)) / 1e18;
        const borrow = perBlock * blocksPerYear;
        const supply = borrow * utilization * (1 - Number(market.reserveFactorMantissa) / 1e18);
        rows[`${Math.round(utilization * 100)}%`] = { borrowAprPercent: +(borrow * 100).toFixed(2), supplyAprPercent: +(supply * 100).toFixed(2) };
    }
    return { blockTimeMs, blocksPerYear: Math.round(blocksPerYear), utilization: rows };
}

function template(blockTimeMs) {
    const market = (symbol, collateralFactorMantissa, reserveFactorMantissa) => ({
        collateralFactorMantissa, reserveFactorMantissa, supplyCap: null, borrowCap: null,
        initialExchangeRateMantissa: SCALE.toString(),
        irm: blockTimeMs === undefined
            ? { baseRatePerBlock: null, multiplierPerBlock: null, jumpMultiplierPerBlock: null, kink: null }
            : irmForBlockTime(symbol, blockTimeMs),
        priceBounds: { minPrice: null, maxPrice: null, maxChangeBps: null },
    });
    const parameters = {
        maxPriceAgeSeconds: 300, protocolSeizeShareMantissa: SEIZE_SHARE,
        feeds: { XTZ: { feedId: null, maxConfidenceBps: 50 }, USDT: { feedId: null, maxConfidenceBps: 10 },
            BTC: { feedId: null, maxConfidenceBps: 25 } },
        markets: { XTZ: market('XTZ', '400000000000000000', '50000000000000000'), USDT: market('USDT', '0', '100000000000000000') },
        externalCodeHashes: { PythCore: null, PythCoreImplementation: null, USDt: null },
        externalImplementations: { PythCore: null },
        writeLimits: { maxFeeMutez: null, maxStorageBytes: null },
    };
    parameters.markets.XTZ.borrowCap = '0';
    return parameters;
}

function mergeParameters(base, supplied, location = 'ProtocolParameters') {
    if (!supplied || typeof supplied !== 'object' || Array.isArray(supplied)) throw new Error(`Invalid ${location}`);
    for (const [key, value] of Object.entries(supplied)) {
        if (!Object.hasOwn(base, key)) throw new Error(`Unsupported parameter ${location}.${key}`);
        if (base[key] && typeof base[key] === 'object') mergeParameters(base[key], value, `${location}.${key}`);
        else base[key] = value;
    }
    return base;
}

function extendManifest(manifest, parameters = {}) {
    return {
        ...manifest, DeploymentScope: 'FULL_PROTOCOL', Markets: ['XTZ', 'USDT'],
        CoreRiskParameters: { closeFactorMantissa: '500000000000000000', liquidationIncentiveMantissa: '1050000000000000000' },
        PythCore: getNetworkProfile(manifest.networkProfile).pythCore,
        USDt: TOKENS[manifest.networkProfile],
        ProtocolParameters: mergeParameters(template(getNetworkProfile(manifest.networkProfile).blockTimeMs), parameters),
    };
}

function missing(value, prefix = 'ProtocolParameters') {
    return Object.entries(value).flatMap(([key, item]) => item === null ? [`${prefix}.${key}`]
        : item && typeof item === 'object' ? missing(item, `${prefix}.${key}`) : []);
}

function nat(value, label, maximum = 2n ** 256n - 1n, minimum = 0n) {
    if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/.test(value) ||
        BigInt(value) < minimum || BigInt(value) > maximum) throw new Error(`Invalid decimal ${label}`);
}

function validateParameters(parameters, blockTimeMs, profile) {
    if (!micheline_equal(mergeParameters(template(), parameters), parameters)) throw new Error('ProtocolParameters must include the complete parameter schema');
    if (parameters.maxPriceAgeSeconds !== 300 || parameters.protocolSeizeShareMantissa !== SEIZE_SHARE) {
        throw new Error('Protocol age/seize policy differs from the agreed network policy');
    }
    for (const [symbol, market] of Object.entries(parameters.markets)) {
        const expected = template().markets[symbol];
        if (market.collateralFactorMantissa !== expected.collateralFactorMantissa ||
            market.reserveFactorMantissa !== expected.reserveFactorMantissa ||
            market.initialExchangeRateMantissa !== SCALE.toString() ||
            (symbol === 'XTZ' && market.borrowCap !== '0')) throw new Error(`Invalid ${symbol} market policy`);
        if (!micheline_equal(market.irm, irmForBlockTime(symbol, blockTimeMs))) {
            throw new Error(`${symbol} IRM must match the agreed annual curve at the ${blockTimeMs} ms network block time`);
        }
        for (const key of ['supplyCap', 'borrowCap']) {
            if (market[key] === null) continue;
            nat(market[key], `${symbol}.${key}`);
            if (profile === 'etherlink-mainnet' && market[key] !== '0') {
                throw new Error(`Mainnet initial ${symbol}.${key} must be zero; set opening caps through governance`);
            }
        }
        for (const [key, value] of Object.entries(market.irm)) {
            if (value !== null) nat(value, `${symbol}.irm.${key}`, key === 'kink' ? SCALE : undefined);
        }
        if (!missing(market.irm).length) {
            const rate = (SCALE - BigInt(market.irm.kink)) * BigInt(market.irm.jumpMultiplierPerBlock) / SCALE +
                BigInt(market.irm.kink) * BigInt(market.irm.multiplierPerBlock) / SCALE + BigInt(market.irm.baseRatePerBlock);
            if (rate > 800000000000n) throw new Error(`${symbol} IRM exceeds CToken maximum borrow rate`);
        }
        for (const [key, value] of Object.entries(market.priceBounds)) {
            if (value !== null) nat(value, `${symbol}.${key}`, key === 'maxChangeBps' ? 10000n : undefined, 1n);
        }
        if (market.priceBounds.minPrice !== null && market.priceBounds.maxPrice !== null &&
            BigInt(market.priceBounds.minPrice) > BigInt(market.priceBounds.maxPrice)) throw new Error('Price bounds are reversed');
    }
    for (const [symbol, feed] of Object.entries(parameters.feeds)) {
        if (feed.maxConfidenceBps !== { XTZ: 50, USDT: 10, BTC: 25 }[symbol] ||
            (feed.feedId !== null && (!/^0x[0-9a-fA-F]{64}$/.test(feed.feedId) || /^0x0+$/.test(feed.feedId)))) throw new Error(`Invalid ${symbol} Pyth feed`);
    }
    for (const hash of Object.values(parameters.externalCodeHashes)) {
        if (hash !== null && !/^[0-9a-f]{64}$/.test(hash)) throw new Error('Expected reviewed external bytecode SHA-256');
    }
    for (const address of Object.values(parameters.externalImplementations)) {
        if (address !== null && (!/^0x[0-9a-f]{40}$/.test(address) || /^0x0+$/.test(address))) {
            throw new Error('Expected a reviewed lowercase nonzero EVM implementation address');
        }
    }
    for (const [key, value] of Object.entries(parameters.writeLimits)) {
        if (value !== null) nat(value, key, BigInt(Number.MAX_SAFE_INTEGER), 1n);
    }
}

function validateManifest(manifest) {
    if (!['etherlink-mainnet', 'etherlink-shadownet'].includes(manifest.networkProfile)) throw new Error('Select an Etherlink profile');
    const network = getNetworkProfile(manifest.networkProfile);
    if (manifest.DeploymentScope !== 'FULL_PROTOCOL' || manifest.chainId !== network.chainId ||
        manifest.evmChainId !== network.evmChainId ||
        validateKeyHash(manifest.OriginatorAddress) !== ValidationResult.VALID) throw new Error('Full protocol manifest network/admin binding mismatch');
    const allowed = ['networkProfile', 'chainId', 'evmChainId', 'network', 'evmNode', 'OriginatorAddress',
        'DeploymentScope', 'MarketActivationApproved', 'CoreRiskParametersApproved', 'CoreRiskParameters',
        'Markets', 'PythCore', 'USDt', 'ProtocolParameters', ...TARGETS];
    if (Object.keys(manifest).some((key) => !allowed.includes(key)) ||
        JSON.stringify(manifest.Markets) !== JSON.stringify(['XTZ', 'USDT']) ||
        manifest.MarketActivationApproved !== false || typeof manifest.CoreRiskParametersApproved !== 'boolean') {
        throw new Error('Full deployment supports exactly XTZ/USDT and leaves every market paused');
    }
    if (!micheline_equal(manifest.CoreRiskParameters, {
        closeFactorMantissa: '500000000000000000', liquidationIncentiveMantissa: '1050000000000000000',
    })) throw new Error('Full protocol liquidation policy differs from the agreed policy');
    if (manifest.USDt !== TOKENS[manifest.networkProfile] || manifest.PythCore !== network.pythCore) {
        throw new Error('External token/Pyth addresses do not match the selected network; never use a test token on Mainnet');
    }
    const { validateRpcUrl } = require('./network_profiles.js');
    for (const [key, label] of [['network', 'Michelson'], ['evmNode', 'EVM']]) {
        if (validateRpcUrl(manifest[key], label) !== manifest[key]) throw new Error('Manifest RPC endpoints must be normalized');
    }
    for (const target of TARGETS) {
        if (manifest[target] !== undefined && validateContractAddress(manifest[target]) !== ValidationResult.VALID) throw new Error(`Invalid ${target} address`);
    }
    const addresses = TARGETS.map((target) => manifest[target]).filter(Boolean);
    if (new Set(addresses).size !== addresses.length) throw new Error('Protocol contract addresses must be distinct');
    validateParameters(manifest.ProtocolParameters, network.blockTimeMs, manifest.networkProfile);
    return network;
}

function approvalDigest(manifest) {
    return digest([manifest.networkProfile, manifest.chainId, manifest.evmChainId, manifest.network, manifest.evmNode,
        manifest.OriginatorAddress, manifest.PythCore, manifest.USDt, manifest.CoreRiskParameters, manifest.ProtocolParameters]);
}

function configurationDigest(manifest) {
    return digest([approvalDigest(manifest), TARGETS.map((target) => manifest[target])]);
}

function requireReady(manifest) {
    validateManifest(manifest);
    const fields = missing(manifest.ProtocolParameters);
    if (fields.length) throw new Error(`Missing explicit protocol inputs: ${fields.join(', ')}`);
    if (!manifest.CoreRiskParametersApproved) throw new Error('Review the complete parameters and set CoreRiskParametersApproved=true before writes');
}

function requireWrite(manifest, configuration = config, env = process.env) {
    requireReady(manifest);
    if (env.L2_DEPLOY_CONFIRM !== manifest.networkProfile) throw new Error(`Writes require L2_DEPLOY_CONFIRM=${manifest.networkProfile}`);
    if (manifest.networkProfile === 'etherlink-mainnet' && env.L2_MAINNET_DEPLOY_CONFIRM !== approvalDigest(manifest)) {
        throw new Error('Mainnet writes require L2_MAINNET_DEPLOY_CONFIRM equal to the reviewed plan approvalDigest');
    }
    checkNetworkExpectation(manifest.networkProfile, configuration.networkProfile, configuration.chainId, configuration.tezosNode);
    if (configuration.tezosNode !== manifest.network || configuration.evmNode !== manifest.evmNode) throw new Error('Selected deployment RPC pair differs from the manifest');
}

function selectedTargets(target) {
    if (target === undefined || target === 'all') return TARGETS;
    if (target === 'core') return TARGETS.slice(0, 3);
    if (!TARGETS.includes(target)) throw new Error(`Unknown protocol target: ${target}`);
    return [target];
}

function requireCompileInputs(manifest, target) {
    if (['CXTZ_IRM', 'CERC20_IRM'].includes(target)) {
        const symbol = target === 'CXTZ_IRM' ? 'XTZ' : 'USDT';
        const fields = missing(manifest.ProtocolParameters.markets[symbol].irm);
        if (fields.length) throw new Error(`${target} requires explicit per-block IRM parameters`);
    }
}

function binding(manifest, target) {
    return {
        networkProfile: manifest.networkProfile, chainId: manifest.chainId, OriginatorAddress: manifest.OriginatorAddress,
        ProtocolParameters: manifest.ProtocolParameters, CoreRiskParameters: manifest.CoreRiskParameters,
        USDt: manifest.USDt, PythCore: manifest.PythCore,
        ...Object.fromEntries((DEPENDENCIES[target] ?? []).map((name) => [name, manifest[name]])),
    };
}

async function inspect(manifest) {
    validateManifest(manifest);
    const pair = await checkRpcPair(manifest.networkProfile, {
        networkProfile: manifest.networkProfile, tezosNode: manifest.network, evmNode: manifest.evmNode,
    });
    const block = `0x${pair.commonBlock.level.toString(16)}`;
    const hashes = {};
    for (const name of ['USDt', 'PythCore']) {
        const code = await evmRpc(manifest.evmNode, 'eth_getCode', [manifest[name], block]);
        if (typeof code !== 'string' || !/^0x(?:[0-9a-fA-F]{2})+$/.test(code)) throw new Error(`${name} has no EVM bytecode`);
        hashes[name] = codeHash(code);
    }
    const slot = await evmRpc(manifest.evmNode, 'eth_getStorageAt', [manifest.PythCore, IMPLEMENTATION_SLOT, block]);
    if (typeof slot !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(slot) || BigInt(slot) === 0n || BigInt(slot) >> 160n !== 0n) {
        throw new Error('PythCore has no ERC-1967 implementation');
    }
    const implementation = `0x${slot.slice(-40).toLowerCase()}`;
    const implementationCode = await evmRpc(manifest.evmNode, 'eth_getCode', [implementation, block]);
    if (typeof implementationCode !== 'string' || !/^0x(?:[0-9a-fA-F]{2})+$/.test(implementationCode)) {
        throw new Error('PythCore implementation has no EVM bytecode');
    }
    hashes.PythCoreImplementation = codeHash(implementationCode);
    const decimals = await evmRpc(manifest.evmNode, 'eth_call', [{ to: manifest.USDt, data: '0x313ce567' }, block]);
    if (!/^0x[0-9a-fA-F]{64}$/.test(decimals) || BigInt(decimals) !== 6n) throw new Error('USDt must have 6 decimals');
    const root = `${manifest.network}/chains/main/blocks/${pair.commonBlock.michelsonHash}`;
    const gateway = await rpcJson(`${root}/context/contracts/${GATEWAY}/entrypoints`, 'NAC gateway');
    const stripAnnotations = (node) => Object.fromEntries(Object.entries(node).filter(([key]) => key !== 'annots')
        .map(([key, value]) => [key, Array.isArray(value) ? value.map(stripAnnotations) : value]));
    const flattenPair = (node) => node?.prim === 'pair' ? node.args.flatMap(flattenPair) : [node];
    const expected = [{ prim: 'string' }, { prim: 'string' }, { prim: 'bytes' },
        { prim: 'option', args: [{ prim: 'contract', args: [{ prim: 'bytes' }] }] }];
    const callType = gateway.entrypoints?.call_evm;
    if (!callType || !micheline_equal(flattenPair(stripAnnotations(callType)), expected)) throw new Error('NAC call_evm ABI mismatch');
    const viaNac = await rpcJson(`${root}/helpers/scripts/run_script_view`, 'NAC token view', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ contract: GATEWAY, view: 'staticcall_evm', chain_id: manifest.chainId,
            input: { prim: 'Pair', args: [{ string: manifest.USDt }, { bytes: '313ce567' }] },
            unparsing_mode: 'Readable' }),
    });
    if (typeof viaNac.data?.bytes !== 'string' ||
        viaNac.data.bytes.toLowerCase() !== decimals.slice(2).toLowerCase()) throw new Error('NAC token read differs from EVM at the common block');
    return { rpcPair: pair, externalCodeHashes: hashes, externalImplementations: { PythCore: implementation },
        decimals: 6, nacTokenRead: 'MATCHED', approval: 'INSPECTION_ONLY' };
}

async function preflight(manifest) {
    requireReady(manifest);
    const report = await inspect(manifest);
    for (const name of ['USDt', 'PythCore', 'PythCoreImplementation']) {
        if (report.externalCodeHashes[name] !== manifest.ProtocolParameters.externalCodeHashes[name]) throw new Error(`${name} bytecode differs from its reviewed hash`);
    }
    if (report.externalImplementations.PythCore !== manifest.ProtocolParameters.externalImplementations.PythCore) {
        throw new Error('PythCore proxy implementation differs from the reviewed implementation');
    }
    return report;
}

async function verifyTarget(tezos, manifest, target, files, configured = false) {
    if (target.endsWith('_IRM')) {
        await verifyExistingContract(tezos, manifest[target], files.code, files.storage, target);
        return;
    }
    const script = await tezos.rpc.getScript(manifest[target]);
    if (!michelineScriptEqual(script.code, files.code)) throw new Error(`${target} code differs from the compiled target`);
    if (target === 'ERC20NacHelper') return;
    const storage = await tezos.contract.getStorage(manifest[target]);
    const administrator = target === 'TezFinOracle' ? storage.admin : storage.administrator;
    const expected = ['TezFinOracle', 'Governance'].includes(target) ? manifest.OriginatorAddress : manifest.Governance;
    if (administrator !== expected || (target === 'TezFinOracle' ? storage.pendingAdmin : storage.pendingAdministrator) != null) {
        throw new Error(`${target} does not have the recorded single-admin governance`);
    }
    if (target === 'TezFinOracle' && (storage.oracle !== manifest.OriginatorAddress ||
        (storage.pythCore !== '' && storage.pythCore !== manifest.PythCore) ||
        (configured && storage.pythCore !== manifest.PythCore))) throw new Error('Oracle dependency wiring mismatch');
    if (target === 'Comptroller') {
        if (storage.oracleAddress !== manifest.TezFinOracle || storage.transferPaused !== true ||
            storage.closeFactorMantissa.toString() !== manifest.CoreRiskParameters.closeFactorMantissa ||
            storage.liquidationIncentiveMantissa.toString() !== manifest.CoreRiskParameters.liquidationIncentiveMantissa) throw new Error('Comptroller wiring/risk/pause mismatch');
        if (configured && storage.marketNameToAddress.size !== 2) throw new Error('Configured protocol must list exactly XTZ and USDT');
        for (const [name, address] of storage.marketNameToAddress.entries()) {
            if (!['XTZ-USD', 'USDT-USD'].includes(name) || address !== manifest[name === 'XTZ-USD' ? 'CXTZ' : 'CERC20']) throw new Error('Unexpected listed market');
            const market = await storage.markets.get(address);
            if (![market.mintPaused, market.borrowPaused, market.redeemPaused, market.liquidatePaused].every((value) => value === true)) throw new Error('Protocol markets must remain paused');
        }
    } else if (['CXTZ', 'CERC20'].includes(target)) {
        const symbol = target === 'CXTZ' ? 'XTZ' : 'USDT';
        if (storage.comptroller !== manifest.Comptroller || storage.interestRateModel !== manifest[`${target}_IRM`] ||
            storage.reserveFactorMantissa.toString() !== manifest.ProtocolParameters.markets[symbol].reserveFactorMantissa ||
            storage.protocolSeizeShareMantissa.toString() !== SEIZE_SHARE ||
            storage.initialExchangeRateMantissa.toString() !== manifest.ProtocolParameters.markets[symbol].initialExchangeRateMantissa) throw new Error(`${target} market wiring/risk mismatch`);
        if (target === 'CERC20' && (storage.erc20Address !== manifest.USDt || storage.nacHelper !== manifest.ERC20NacHelper ||
            storage.pendingTransfer != null)) throw new Error('CERC20 underlying/helper/pending transfer mismatch');
    }
}

async function resolveAlias(manifest, address) {
    const response = await rpcJson(`${manifest.network}/chains/main/blocks/head/helpers/scripts/run_script_view`, 'NAC alias', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ contract: GATEWAY, view: 'resolveAddress',
            input: { prim: 'Pair', args: [{ string: address }, { prim: 'Pair', args: [{ int: '0' }, { int: '1' }] }] },
            chain_id: manifest.chainId, unparsing_mode: 'Readable' }),
    });
    const alias = response.data?.prim === 'Some' ? response.data.args?.[0]?.args?.[1]?.string : undefined;
    if (!/^0x[0-9a-fA-F]{40}$/.test(alias ?? '')) throw new Error(`Cannot resolve native Michelson alias for ${address}`);
    return alias.slice(2).toLowerCase();
}

async function configurationStages(manifest, services = {}) {
    const p = manifest.ProtocolParameters;
    const stages = [];
    const add = (id, contract, entrypoint, args, checks) => stages.push({ id, contract, entrypoint, args, checks });
    const oracle = (assertions) => [{ contract: 'TezFinOracle', assertions }];
    const comptroller = (assertions) => [{ contract: 'Comptroller', assertions }];
    add('pyth-core', 'TezFinOracle', 'setPythCore', manifest.PythCore, oracle([equal(['pythCore'], manifest.PythCore)]));
    const ageWord = BigInt(p.maxPriceAgeSeconds).toString(16).padStart(64, '0');
    add('pyth-age', 'TezFinOracle', 'setPythMaxAge', ageWord, oracle([equal(['pythMaxAgeWord'], ageWord)]));
    const feeds = Object.entries(p.feeds).map(([asset, feed]) => ({ asset, feedId: feed.feedId.slice(2).toLowerCase(), targetDecimals: asset === 'BTC' ? 8 : 6, maxConfidenceBps: feed.maxConfidenceBps }));
    add('pyth-feeds', 'TezFinOracle', 'setFeedIds', feeds, oracle(feeds.flatMap((feed) =>
        ['feedId', 'targetDecimals', 'maxConfidenceBps'].map((key) => equal(['feedIds', { key: feed.asset }, key], feed[key])))));
    add('oracle-controller-age', 'Governance', 'setPriceOracleAndTimeDiff', {
        comptroller: manifest.Comptroller, priceOracle: manifest.TezFinOracle, timeDiff: p.maxPriceAgeSeconds,
    }, [...oracle([equal(['maxPriceAge', { key: manifest.Comptroller }], p.maxPriceAgeSeconds)]),
        ...comptroller([equal(['oracleAddress'], manifest.TezFinOracle)])]);
    for (const [symbol, target] of [['XTZ', 'CXTZ'], ['USDT', 'CERC20']]) {
        const cToken = manifest[target];
        const market = p.markets[symbol];
        const mapPath = ['markets', { key: cToken }];
        add(`list-${symbol}`, 'Governance', 'supportMarket', { comptroller: manifest.Comptroller, market: { cToken, name: symbol, priceExp: '1000000000000' } },
            comptroller([equal([...mapPath, 'isListed'], true), equal([...mapPath, 'name'], symbol), equal([...mapPath, 'priceExp'], '1000000000000')]));
        add(`seize-${symbol}`, 'Governance', 'setSeizeEligibility', {
            comptroller: manifest.Comptroller, tokenState: { cToken, state: symbol === 'XTZ' },
        }, comptroller([equal(['seizeEligible', { key: cToken }], symbol === 'XTZ')]));
        add(`collateral-${symbol}`, 'Governance', 'setCollateralFactor', {
            comptroller: manifest.Comptroller, collateralFactor: { cToken, newCollateralFactor: market.collateralFactorMantissa },
        }, comptroller([equal([...mapPath, 'collateralFactor'], market.collateralFactorMantissa)]));
        add(`caps-${symbol}`, 'Governance', 'setMarketCaps', {
            comptroller: manifest.Comptroller, caps: { cToken, supplyCap: market.supplyCap, borrowCap: market.borrowCap },
        }, comptroller([equal([...mapPath, 'supplyCap'], market.supplyCap), equal([...mapPath, 'borrowCap'], market.borrowCap)]));
        add(`bounds-${symbol}`, 'Governance', 'setPriceBounds', { comptroller: manifest.Comptroller, bounds: { cToken, ...market.priceBounds } },
            oracle(Object.entries({ cToken, ...market.priceBounds }).map(([key, value]) =>
                equal(['priceBounds', { key: { 0: manifest.Comptroller, 1: cToken } }, key], value))));
    }
    for (const [name, address] of [['market', manifest.CERC20], ['admin', manifest.OriginatorAddress], ['governance', manifest.Governance]]) {
        const alias = await (services.resolveAlias ?? resolveAlias)(manifest, address);
        add(`alias-${name}`, 'CERC20', 'registerAlias', address,
            [{ contract: 'CERC20', assertions: [equal(['evmAliases', { key: address }], alias)] }]);
    }
    return stages;
}

async function verifyStage(tezos, manifest, stage) {
    for (const check of stage.checks) {
        const storage = await tezos.contract.getStorage(manifest[check.contract]);
        await assertState(storage, check.assertions, manifest, 0);
    }
}

function assertNoPendingConfiguration(runDir, manifest) {
    const file = path.join(runDir, 'configuration-state.json');
    if (!fs.existsSync(file)) return;
    const state = read(file);
    if (!state?.stages || typeof state.stages !== 'object' || Array.isArray(state.stages) ||
        typeof state.intent !== 'string' || (manifest && state.intent !== configurationDigest(manifest))) {
        throw new Error('Invalid or changed configuration journal');
    }
    if (Object.values(state.stages).some((stage) => !['confirmed', 'prepared'].includes(stage.status))) {
        throw new Error('A configuration transaction may be submitted; use recover-config before any new write');
    }
    if (Object.values(state.stages).some((stage) => stage.status === 'confirmed' && validateOperation(stage.operationHash ?? '') !== ValidationResult.VALID)) {
        throw new Error('Confirmed configuration stages require recorded operation hashes');
    }
}

async function sendTransaction(tezos, params, limits, onInjected, source) {
    let bounded;
    try {
        bounded = transactionLimits(await tezos.estimate.transfer(params), limits);
    } catch (error) {
        throw new BeforeBroadcastError(error);
    }
    const operation = await tezos.contract.transfer({ ...params, ...bounded });
    await onInjected(operation.hash);
    await operation.confirmation(1, 180);
    verifyTransactionReceipt(await operation.getInclusionBlock(), operation.hash, source, params);
}

async function configure(manifest, runDir, writeJson, overrides = {}) {
    const services = { createTezosClient, preflight, sendTransaction, configurationStages, verifyStage, verifyTarget,
        createToolkit: (rpc) => new TezosToolkit(rpc), ...overrides };
    requireWrite(manifest);
    if (TARGETS.some((target) => !manifest[target])) throw new Error('Deploy all protocol contracts before configuration');
    assertNoPendingConfiguration(runDir, manifest);
    const deployment = read(path.join(runDir, 'deployment-state.json'));
    const { artifactFiles, configurationApprovalDigest } = require('./etherlink_core.js');
    if (manifest.networkProfile === 'etherlink-mainnet' &&
        process.env.L2_MAINNET_ARTIFACT_CONFIRM !== configurationApprovalDigest(manifest, runDir, deployment)) {
        throw new Error('Mainnet configuration requires L2_MAINNET_ARTIFACT_CONFIRM equal to configurationApprovalDigest');
    }
    const preflightReport = await services.preflight(manifest);
    writeJson(path.join(runDir, 'rpc-preflight.json'), preflightReport);
    if (Object.keys(deployment).some((target) => !TARGETS.includes(target))) throw new Error('Unexpected deployment journal stage');
    const reader = services.createToolkit(manifest.network);
    for (const target of TARGETS) {
        if (deployment[target]?.status !== 'deployed' || deployment[target].address !== manifest[target]) throw new Error(`${target} deployment journal mismatch`);
        await services.verifyTarget(reader, manifest, target, artifactFiles(deployment[target].artifact, target, runDir, manifest));
    }
    const { tezos, publicKeyHash, chainId } = await services.createTezosClient();
    checkNetworkExpectation(manifest.networkProfile, manifest.networkProfile, chainId, manifest.network);
    if (publicKeyHash !== manifest.OriginatorAddress) throw new Error('Signing account does not match the single administrator');
    const file = path.join(runDir, 'configuration-state.json');
    const state = fs.existsSync(file) ? read(file) : { intent: configurationDigest(manifest), stages: {} };
    if (state.intent !== configurationDigest(manifest)) throw new Error('Configuration intent changed; refusing resume');
    const stages = await services.configurationStages(manifest);
    if (Object.keys(state.stages).some((id) => !stages.some((stage) => stage.id === id))) throw new Error('Unknown configuration journal stage');
    for (const stage of stages) {
        const contract = await tezos.contract.at(manifest[stage.contract]);
        const params = contract.methodsObject[stage.entrypoint](stage.args).toTransferParams();
        const intentHash = digest([state.intent, params]);
        if (state.stages[stage.id] && state.stages[stage.id].status !== 'prepared') {
            if (state.stages[stage.id].intentHash !== intentHash ||
                validateOperation(state.stages[stage.id].operationHash ?? '') !== ValidationResult.VALID) throw new Error(`Configuration payload/hash changed: ${stage.id}`);
            await services.verifyStage(tezos, manifest, stage);
            continue;
        }
        const failedAttempts = state.stages[stage.id]?.failedAttempts;
        state.stages[stage.id] = { status: 'submitting', intentHash, params, checks: stage.checks,
            ...(failedAttempts ? { failedAttempts } : {}) };
        writeJson(file, state);
        try {
            await services.sendTransaction(tezos, params, manifest.ProtocolParameters.writeLimits, async (hash) => {
                if (validateOperation(hash) !== ValidationResult.VALID) throw new Error('Invalid configuration operation hash');
                state.stages[stage.id] = { ...state.stages[stage.id], status: 'injected', operationHash: hash };
                writeJson(file, state);
            }, manifest.OriginatorAddress);
        } catch (error) {
            if (error instanceof BeforeBroadcastError) {
                state.stages[stage.id].status = 'prepared';
                writeJson(file, state);
            }
            throw error;
        }
        await services.verifyStage(tezos, manifest, stage);
        state.stages[stage.id].status = 'confirmed';
        writeJson(file, state);
    }
    for (const target of TARGETS) await services.verifyTarget(reader, manifest, target, artifactFiles(deployment[target].artifact, target, runDir, manifest), true);
    return state;
}

function writeExpected(file, value) {
    const content = `${JSON.stringify(value, null, 2)}\n`;
    if (fs.existsSync(file)) {
        if (fs.readFileSync(file, 'utf8') !== content) throw new Error(`Expected-state output already exists with different content: ${file}`);
    } else fs.writeFileSync(file, content, { flag: 'wx', mode: 0o600 });
}

async function exportChecks(manifest, runDir, overrides = {}) {
    requireReady(manifest);
    const state = read(path.join(runDir, 'deployment-state.json'));
    const configuration = read(path.join(runDir, 'configuration-state.json'));
    if (configuration.intent !== configurationDigest(manifest)) throw new Error('Configuration intent changed');
    assertNoPendingConfiguration(runDir, manifest);
    const { artifactFiles } = require('./etherlink_core.js');
    const tezos = (overrides.createToolkit ?? ((rpc) => new TezosToolkit(rpc)))(manifest.network);
    checkNetworkExpectation(manifest.networkProfile, manifest.networkProfile, await tezos.rpc.getChainId(), manifest.network);
    const stages = await configurationStages(manifest, overrides);
    if (stages.some((stage) => configuration.stages[stage.id]?.status !== 'confirmed')) throw new Error('Configuration is incomplete');
    const checks = { schemaVersion: 1, contracts: {} };
    for (const target of TARGETS) {
        if (state[target]?.status !== 'deployed' || state[target].address !== manifest[target]) throw new Error(`${target} journal mismatch`);
        const artifact = state[target].artifact;
        const files = artifactFiles(artifact, target, runDir, manifest);
        await verifyTarget(tezos, manifest, target, files, true);
        const descriptor = { kind: 'michelson', artifact };
        const assertions = stages.flatMap((stage) => stage.checks).filter((check) => check.contract === target)
            .flatMap((check) => check.assertions);
        if (target === 'Comptroller') {
            const contract = await tezos.contract.at(manifest[target]);
            // Decode the compiled baseline, not chain state; only declared listing addresses are added.
            const expected = contract.schema.Execute(files.storage);
            expected.marketNameToAddress.set('XTZ-USD', manifest.CXTZ);
            expected.marketNameToAddress.set('USDT-USD', manifest.CERC20);
            expected.seizeEligible.set(manifest.CXTZ, true);
            expected.seizeEligible.set(manifest.CERC20, false);
            const storage = contract.schema.Encode(expected);
            const storageFile = path.join(runDir, 'expected-comptroller.json');
            writeExpected(storageFile, storage);
            descriptor.expectedStorage = { path: storageFile,
                sha256: crypto.createHash('sha256').update(fs.readFileSync(storageFile)).digest('hex') };
            assertions.push(equal(['transferPaused'], true), { path: ['marketNameToAddress'], sizeEquals: 2 },
                equal(['closeFactorMantissa'], manifest.CoreRiskParameters.closeFactorMantissa),
                equal(['liquidationIncentiveMantissa'], manifest.CoreRiskParameters.liquidationIncentiveMantissa));
            for (const name of ['CXTZ', 'CERC20']) {
                for (const flag of ['mintPaused', 'borrowPaused', 'redeemPaused', 'liquidatePaused']) {
                    assertions.push(equal(['markets', { key: manifest[name] }, flag], true));
                }
            }
        } else if (['CXTZ', 'CERC20'].includes(target)) {
            const symbol = target === 'CXTZ' ? 'XTZ' : 'USDT';
            assertions.push(equal(['reserveFactorMantissa'], manifest.ProtocolParameters.markets[symbol].reserveFactorMantissa),
                equal(['protocolSeizeShareMantissa'], SEIZE_SHARE),
                equal(['initialExchangeRateMantissa'], manifest.ProtocolParameters.markets[symbol].initialExchangeRateMantissa),
                equal(['comptroller'], manifest.Comptroller), equal(['interestRateModel'], manifest[`${target}_IRM`]));
            if (target === 'CERC20') assertions.push(equal(['erc20Address'], manifest.USDt),
                equal(['nacHelper'], manifest.ERC20NacHelper), equal(['pendingTransfer'], null));
        }
        if (target === 'TezFinOracle') assertions.push(equal(['admin'], manifest.OriginatorAddress), equal(['pendingAdmin'], null));
        else if (!target.endsWith('_IRM') && target !== 'ERC20NacHelper') {
            assertions.push(equal(['administrator'], target === 'Governance' ? manifest.OriginatorAddress : manifest.Governance),
                equal(['pendingAdministrator'], null));
        }
        if (assertions.length) descriptor.storage = assertions;
        if (target.endsWith('_IRM')) descriptor.fullStorage = true;
        checks.contracts[target] = descriptor;
    }
    for (const target of ['USDt', 'PythCore']) {
        checks.contracts[target] = { kind: 'evm', codeSha256: manifest.ProtocolParameters.externalCodeHashes[target] };
    }
    const implementation = manifest.ProtocolParameters.externalImplementations.PythCore;
    checks.contracts.PythCore.slots = [{ slot: IMPLEMENTATION_SLOT, assertions: [equal([{ word: 0 }], BigInt(implementation).toString())] }];
    checks.contracts.PythCoreImplementation = { kind: 'evm', address: implementation,
        codeSha256: manifest.ProtocolParameters.externalCodeHashes.PythCoreImplementation };
    checks.contracts.USDt.calls = [{ data: '0x313ce567', assertions: [equal([{ word: 0 }], '6')] }];
    const file = path.join(runDir, 'postdeploy-checks.json');
    writeExpected(file, checks);
    return file;
}

function normalizeParameter(node) {
    if (Array.isArray(node)) return node.map(normalizeParameter);
    if (node && typeof node === 'object') {
        const decoded = typeof node.bytes === 'string' ? decodeTezosAddressBytes(node.bytes) : undefined;
        return decoded ? { string: decoded } : Object.fromEntries(Object.entries(node).map(([key, value]) => [key, normalizeParameter(value)]));
    }
    return node;
}

const FAILED_STATUSES = ['failed', 'backtracked', 'skipped'];

// Returns 'applied' or 'failed' for the exact included transaction; anything else is not proof of an outcome.
function transactionReceiptOutcome(block, hash, source, params) {
    const operation = block.operations.flat().find((item) => item.hash === hash);
    const transactions = operation?.contents.filter((item) => item.kind === 'transaction') ?? [];
    const tx = transactions[0];
    if (transactions.length !== 1 || operation.contents.some((item) =>
        !['reveal', 'transaction'].includes(item.kind) || item.source !== source) ||
        tx.destination !== params.to || tx.amount !== '0' ||
        !micheline_equal(normalizeParameter(tx.parameters), normalizeParameter(params.parameter))) {
        return undefined;
    }
    const statuses = operation.contents.map((item) => item.metadata?.operation_result?.status);
    if (statuses.every((status) => status === 'applied')) return 'applied';
    // A manager batch is atomic: a failed transaction leaves nothing applied.
    if (statuses.every((status) => FAILED_STATUSES.includes(status))) return 'failed';
    return undefined;
}

function verifyTransactionReceipt(block, hash, source, params) {
    if (transactionReceiptOutcome(block, hash, source, params) !== 'applied') {
        throw new Error('Block does not prove the exact applied configuration transaction');
    }
}

async function recoverConfiguration(manifest, runDir, options, writeJson, overrides = {}) {
    validateManifest(manifest);
    const file = path.join(runDir, 'configuration-state.json');
    const state = read(file);
    const stage = state.stages[options.stage];
    const hash = stage?.operationHash;
    if (stage?.status === 'submitting' && !hash) {
        throw new Error('Configuration attempt has no recorded operation hash; the stage remains blocked');
    }
    if (!stage || !['submitting', 'injected'].includes(stage.status) || state.intent !== configurationDigest(manifest) ||
        validateOperation(hash ?? '') !== ValidationResult.VALID || !/^[0-9]+$/.test(options.block ?? '') ||
        (stage.operationHash && options['operation-hash'] && stage.operationHash !== options['operation-hash']) ||
        stage.intentHash !== digest([state.intent, stage.params])) {
        throw new Error('recover-config requires one unresolved stage, unchanged intent, known operation hash and exact block');
    }
    const tezos = (overrides.createToolkit ?? ((rpc) => new TezosToolkit(rpc)))(manifest.network);
    checkNetworkExpectation(manifest.networkProfile, manifest.networkProfile, await tezos.rpc.getChainId(), manifest.network);
    const block = await tezos.rpc.getBlock({ block: options.block });
    const outcome = transactionReceiptOutcome(block, hash, manifest.OriginatorAddress, stage.params);
    if (outcome === 'failed') {
        // The exact transaction is included and had no effect, so the stage can be retried by configure.
        const failedAttempts = [...(stage.failedAttempts ?? []), { operationHash: hash, block: options.block }];
        state.stages[options.stage] = { status: 'prepared', intentHash: stage.intentHash, params: stage.params,
            checks: stage.checks, failedAttempts };
        writeJson(file, state);
        return state;
    }
    if (outcome !== 'applied') throw new Error('Block does not prove the exact applied or failed configuration transaction');
    await (overrides.verifyStage ?? verifyStage)(tezos, manifest, stage);
    state.stages[options.stage] = { ...stage, status: 'confirmed', operationHash: hash, recoveredBlock: options.block };
    writeJson(file, state);
    return state;
}

module.exports = {
    irmForBlockTime, annualRates,
    TARGETS, DEPENDENCIES, template, extendManifest, validateManifest, approvalDigest, configurationDigest, missing,
    requireReady, requireWrite, selectedTargets, requireCompileInputs, binding, inspect, preflight,
    verifyTarget, configurationStages, verifyStage, assertNoPendingConfiguration, sendTransaction, configure, recoverConfiguration, exportChecks,
};
