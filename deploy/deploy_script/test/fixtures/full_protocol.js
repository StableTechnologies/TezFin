const { createManifest } = require('../../etherlink_core.js');
const { getNetworkProfile } = require('../../network_profiles.js');

const SOURCE = 'tz1XTWbfhyWK9xmPAa6TyQUSv437JFgZDzgA';
const ADDRESSES = {
    TezFinOracle: 'KT1StW5tmRTZxJY72CLXiv1FKRFdVa3hsvsX',
    Governance: 'KT1QScMEtDpXSuj7z2if1EMSqaXaXPnWCxqv',
    Comptroller: 'KT1TqVTu1tj5srznevEZtN7141oje5Fdf7gh',
    ERC20NacHelper: 'KT1ENe4jbDE1QVG1euryp23GsAeWuEwJutQX',
    CXTZ_IRM: 'KT1N8XU2pe51z22aMbRQya9YhPmCytyX2Met',
    CERC20_IRM: 'KT1WWKLMc2aAanNxvYR3GcLpArTnYG6sbzzp',
    CXTZ: 'KT1Wq7uJeiXXociunW4LqQZzdNvM7QYbtVEN',
    CERC20: 'KT1QT1P8rHnoirQquBV1cmTaWivgGXFxhYax',
};

function manifest(profile = 'etherlink-shadownet', deployed = false) {
    const result = createManifest(profile, SOURCE, { scope: 'full' });
    result.network = getNetworkProfile(profile).tezosNode;
    result.evmNode = getNetworkProfile(profile).evmNode;
    const p = result.ProtocolParameters;
    for (const [index, feed] of Object.values(p.feeds).entries()) feed.feedId = `0x${String(index + 1).repeat(64)}`;
    for (const [symbol, market] of Object.entries(p.markets)) {
        market.supplyCap = profile === 'etherlink-mainnet' ? '0' : '1000000000';
        market.borrowCap = profile === 'etherlink-mainnet' || symbol === 'XTZ' ? '0' : '500000000';
        market.priceBounds = { minPrice: '1', maxPrice: '1000000000000', maxChangeBps: '2000' };
    }
    p.externalCodeHashes = { PythCore: 'a'.repeat(64), PythCoreImplementation: 'c'.repeat(64), USDt: 'b'.repeat(64) };
    p.externalImplementations = { PythCore: `0x${'7d'.repeat(20)}` };
    p.writeLimits = { maxFeeMutez: '1000000', maxStorageBytes: '60000' };
    result.CoreRiskParametersApproved = true;
    return deployed ? { ...result, ...ADDRESSES } : result;
}

module.exports = { manifest, SOURCE, ADDRESSES };
