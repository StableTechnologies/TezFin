// Build an exact list so the worker never handles navigation, wallet or RPC requests.
const fs = require('node:fs');
const crypto = require('node:crypto');
const manifest = require('../build/asset-manifest.json');
const assets = {};
for (const path of Object.values(manifest.files)) {
    if (path.endsWith('.map')) throw new Error('Unexpected production source map');
    if (!/^\/static\/(js|css|media)\/.+\.[0-9a-f]{8,}\.(chunk\.)?(js|css|svg|png|gif|woff2?)$/.test(path)) continue;
    const data = fs.readFileSync('build' + path);
    assets[path] = 'sha384-' + crypto.createHash('sha384').update(data).digest('base64');
}
if (!assets['/' + manifest.entrypoints.find((name) => name.endsWith('.js'))]) {
    throw new Error('Missing hashed JavaScript entry point');
}
const worker = fs.readFileSync('scripts/asset-cache.js', 'utf8');
fs.writeFileSync('build/asset-cache.js', 'const assets = ' + JSON.stringify(assets) + ';\n' + worker);

