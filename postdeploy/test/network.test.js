const test = require('node:test');
const assert = require('node:assert/strict');
const { getToolkit } = require('tezoslendingplatformjs');
const { assertLegacyPostdeployNetwork } = require('../build/src/network.js');

test('an explicit Etherlink profile is rejected without querying RPC', async () => {
    for (const profile of ['etherlink-mainnet', 'etherlink-shadownet']) {
        await assert.rejects(assertLegacyPostdeployNetwork('', profile), /Legacy postdeploy.*cannot run on Etherlink/);
    }
});

test('the actual Etherlink chain is rejected even through a custom endpoint or legacy profile', async () => {
    const rpc = 'https://postdeploy-test.example';
    const client = getToolkit(rpc);
    for (const chainId of ['NetXohUVN5QWR4f', 'NetXtLrzvQDobza']) {
        client.rpc.getChainId = async () => chainId;
        await assert.rejects(assertLegacyPostdeployNetwork(rpc, 'shadownet'), /cannot run on Etherlink/);
    }
    client.rpc.getChainId = async () => 'NetX-legacy-test';
    await assertLegacyPostdeployNetwork(rpc, 'previewnet');
    client.rpc.getChainId = async () => { throw new Error('RPC unavailable'); };
    await assert.rejects(assertLegacyPostdeployNetwork(rpc, 'previewnet'), /RPC unavailable/);
});
