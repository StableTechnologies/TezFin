// Verify the JSONPath override through the same dependency paths used by
// the dashboards, the linked SDK, and the operator tools. No RPC or signing.
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const path = require('node:path');

const storage = { args: [{}, {}, { int: '1234567890123456789' }] };

function check(caller, expected) {
    const sdk = createRequire(caller.resolve('conseiljs'));
    assert.equal(sdk.resolve('jsonpath-plus'), expected);
    const { JSONPath } = sdk('jsonpath-plus');
    assert.deepEqual(JSONPath({ path: '$.args[2].int', json: storage }), [storage.args[2].int]);
}

const util = createRequire(path.resolve(__dirname, '../src/util/package.json'));
for (const dir of ['src/util', 'src/ui', 'postdeploy', 'deploy/deploy_script']) {
    const local = createRequire(path.resolve(__dirname, '..', dir, 'package.json'));
    const parser = local.resolve('jsonpath-plus');
    check(local, parser);
    if (dir === 'src/ui' || dir === 'postdeploy') {
        const linked = createRequire(local.resolve('tezoslendingplatformjs'));
        check(linked, util.resolve('jsonpath-plus'));
    }
    if (dir === 'postdeploy' || dir === 'deploy/deploy_script') {
        check(createRequire(local.resolve('conseiljs-softsigner')), parser);
    }
}
