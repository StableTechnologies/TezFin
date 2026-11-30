"""Cheap, static (no SmartPy, no network) sanity checks for the deployment pipeline
wiring itself, as opposed to the compiled contracts. These catch a class of bug where
a shell script or config references a file/attribute that doesn't actually exist, or
where the JS and Python sides of manifest-path resolution silently disagree - the kind
of mistake that's easy to introduce when editing deploy_previewnet.sh/deploy_mainnet.sh
or Config.py/util.js without re-running an actual deployment.

Covers:
  1. Every `Compile*.py` target invoked from deploy_previewnet.sh/deploy_mainnet.sh
     actually exists on disk (catches a typo'd/renamed/deleted compile target being
     left dangling in a shell script).
  2. CompileCtzBTC_IRM.py reads its parameters from CFG.CtzBTC_IRM (its own,
     asset-specific IRM config block), not another market's IRM config block by
     mistake - mirrors the same class of bug test_irm_wiring.py catches for the
     ꜰToken market compile targets themselves.
  3. Config.py and deploy_script/network_profiles.js resolve to the same manifest
     for legacy and Etherlink profiles, including environment overrides, so they cannot silently
     read/write different manifests for the same run (this parity is already asserted
     in comments in both files; this test actually executes both and compares).

Run with: python3 deploy/compile_targets/tests/test_deploy_pipeline_wiring.py
"""
import json
import os
import re
import subprocess
import sys
import tempfile

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..'))
COMPILE_TARGETS_DIR = os.path.join(REPO_ROOT, 'deploy', 'compile_targets')
SHELL_SCRIPTS_DIR = os.path.join(REPO_ROOT, 'deploy', 'shell_scripts')
NETWORK_PROFILES_JS_PATH = os.path.join(REPO_ROOT, 'deploy', 'deploy_script', 'network_profiles.js')

SHELL_SCRIPTS_TO_CHECK = ['deploy_previewnet.sh', 'deploy_mainnet.sh']

COMPILE_TARGET_REFERENCE_PATTERN = re.compile(
    r'compile_and_deploy\s+\./deploy/compile_targets/(\S+\.py)'
)


def check_shell_script_compile_targets():
    """Every Compile*.py referenced from a deploy shell script must exist on disk."""
    failures = []
    for scriptName in SHELL_SCRIPTS_TO_CHECK:
        scriptPath = os.path.join(SHELL_SCRIPTS_DIR, scriptName)
        if not os.path.exists(scriptPath):
            failures.append(f'{scriptName}: shell script not found at {scriptPath}')
            continue

        with open(scriptPath) as f:
            source = f.read()

        referencedFiles = COMPILE_TARGET_REFERENCE_PATTERN.findall(source)
        if not referencedFiles:
            failures.append(f'{scriptName}: no "compile_and_deploy ./deploy/compile_targets/*.py" calls found at all')
            continue

        for fileName in referencedFiles:
            targetPath = os.path.join(COMPILE_TARGETS_DIR, fileName)
            if not os.path.exists(targetPath):
                failures.append(
                    f'{scriptName}: references {fileName}, but no such file exists at '
                    f'{targetPath} (typo, renamed, or deleted compile target left dangling in the script).'
                )
    return failures


def check_ctzbtc_irm_config_source():
    """CompileCtzBTC_IRM.py must read its parameters from CFG.CtzBTC_IRM, not another
    market's IRM config block (e.g. CFG.CFA12_IRM) by mistake."""
    filePath = os.path.join(COMPILE_TARGETS_DIR, 'CompileCtzBTC_IRM.py')
    if not os.path.exists(filePath):
        return [f'CompileCtzBTC_IRM.py not found at {filePath}']

    with open(filePath) as f:
        source = f.read()

    referencedConfigKeys = set(re.findall(r'CFG\.(\w*_IRM)\.', source))
    if referencedConfigKeys != {'CtzBTC_IRM'}:
        return [
            f'CompileCtzBTC_IRM.py: expected it to read parameters only from CFG.CtzBTC_IRM, '
            f'but found references to {sorted(referencedConfigKeys) or "no IRM config at all"} instead.'
        ]
    return []


def profile_test_environment(profile_override=None, manifest_override=None, rpc_overrides=None):
    env = os.environ.copy()
    for key in ('TEZFIN_NETWORK_PROFILE', 'DEPLOY_MANIFEST', 'E2E', 'TEZFIN_MICHELSON_RPC', 'TEZFIN_EVM_RPC'):
        env.pop(key, None)
    if profile_override is not None:
        env['TEZFIN_NETWORK_PROFILE'] = profile_override
    if manifest_override is not None:
        env['DEPLOY_MANIFEST'] = manifest_override
    env.update(rpc_overrides or {})
    return env


def resolve_python_default_manifest_path(networkProfile, profile_override=None, manifest_override=None, manifest_fields=None,
                                        rpc_overrides=None, config_result=False):
    """Execute actual profile resolution with fake config objects, without opening either config.json."""
    configPyPath = os.path.join(COMPILE_TARGETS_DIR, 'Config.py')
    runnerSource = (
        "import ast, sys, json\n"
        "from types import SimpleNamespace\n"
        f"with open({configPyPath!r}) as f:\n"
        "    tree = ast.parse(f.read())\n"
        "nodes = []\n"
        "for node in tree.body:\n"
        "    if isinstance(node, ast.Assign):\n"
        "        name = node.targets[0].id if isinstance(node.targets[0], ast.Name) else None\n"
        "        if name == 'compileConfig':\n"
        "            continue\n"
        "        if name == 'deployResult':\n"
        f"            if {manifest_fields is None!r}:\n"
        "                break\n"
        f"            node.value = ast.parse('SimpleNamespace(**' + repr({manifest_fields!r}) + ')').body[0].value\n"
        "        if name == 'CUSDt_IRM':\n"
        "            break\n"
        "        if name == 'deployScriptConfig':\n"
        "            if isinstance(node.value, ast.Call) and isinstance(node.value.func, ast.Attribute):\n"
        f"                node.value = ast.parse('SimpleNamespace(networkProfile=' + repr({networkProfile!r}) + ')').body[0].value\n"
        "    nodes.append(node)\n"
        "tree.body = nodes\n"
        "namespace = {'__name__': 'Config', 'SimpleNamespace': SimpleNamespace}\n"
        "exec(compile(ast.fix_missing_locations(tree), 'Config.py', 'exec'), namespace)\n"
        f"if {config_result!r}:\n"
        "    config = namespace['deployScriptConfig']\n"
        "    print(json.dumps({'manifestPath': namespace['deployResultPath'],\n"
        "        'tezosNode': getattr(config, 'tezosNode', None), 'evmNode': getattr(config, 'evmNode', None)}))\n"
        "else:\n"
        "    print(namespace['deployResultPath'])\n"
    )
    with tempfile.NamedTemporaryFile(mode='w', suffix='.py', delete=False) as runnerFile:
        runnerFile.write(runnerSource)
        runnerPath = runnerFile.name
    try:
        result = subprocess.run(
            [sys.executable, runnerPath], cwd=REPO_ROOT, capture_output=True, text=True,
            env=profile_test_environment(profile_override, manifest_override, rpc_overrides),
        )
    finally:
        os.unlink(runnerPath)
    if result.returncode != 0:
        raise RuntimeError(f'Failed to evaluate Config.py default path for networkProfile={networkProfile!r}: {result.stderr}')
    return json.loads(result.stdout) if config_result else result.stdout.strip()


def resolve_js_default_manifest_path(networkProfile, profile_override=None, manifest_override=None,
                                    rpc_overrides=None, config_result=False):
    """Run the same pure resolver used by util.js, without reading or changing config.json."""
    script = (
        f"const {{ resolveNetworkConfig, resolveManifestPath }} = require({json.dumps(NETWORK_PROFILES_JS_PATH)});"
        f"const config = resolveNetworkConfig({{networkProfile: {json.dumps(networkProfile)}}});"
        + ("console.log(JSON.stringify({manifestPath: resolveManifestPath(config.networkProfile), tezosNode: config.tezosNode ?? null, evmNode: config.evmNode ?? null}));"
           if config_result else "console.log(resolveManifestPath(config.networkProfile));")
    )
    result = subprocess.run(
        ['node', '-e', script], cwd=REPO_ROOT, capture_output=True, text=True,
        env=profile_test_environment(profile_override, manifest_override, rpc_overrides),
    )
    if result.returncode != 0:
        raise RuntimeError(f'Failed to evaluate JS default path for networkProfile={networkProfile!r}: {result.stderr}')
    return json.loads(result.stdout) if config_result else result.stdout.strip()


def check_manifest_path_resolution_parity():
    """Config.py (Python) and util.js (JS) must resolve to the same default manifest
    file for a given networkProfile, otherwise compile targets and deploy scripts can
    silently read/write different files for what's meant to be the same run."""
    failures = []
    cases = [(name, None, None) for name in [
        'previewnet', 'mainnet', 'shadownet', 'etherlink-mainnet', 'etherlink-shadownet', None,
    ]]
    cases += [
        ('mainnet', 'etherlink-mainnet', None),
        ('shadownet', 'etherlink-shadownet', None),
        ('previewnet', 'etherlink-mainnet', '/tmp/explicit etherlink manifest.json'),
    ]
    for networkProfile, profile_override, manifest_override in cases:
        try:
            pyPath = resolve_python_default_manifest_path(networkProfile, profile_override, manifest_override)
            jsPath = resolve_js_default_manifest_path(networkProfile, profile_override, manifest_override)
        except RuntimeError as error:
            failures.append(str(error))
            continue

        if os.path.abspath(pyPath) != os.path.abspath(jsPath):
            failures.append(
                f'networkProfile={networkProfile!r}, override={profile_override!r}: Config.py resolves '
                f'to "{pyPath}", but JS resolves to "{jsPath}". These must match or the deploy '
                f'pipeline can silently disagree about which manifest file to use.'
            )
    for resolver in (resolve_python_default_manifest_path, resolve_js_default_manifest_path):
        try:
            resolver('unknown-network')
        except RuntimeError:
            continue
        failures.append(f'{resolver.__name__} accepted an unknown profile instead of rejecting it')
    for profile, chain_id in [
        ('etherlink-mainnet', 'NetXohUVN5QWR4f'),
        ('etherlink-shadownet', 'NetXtLrzvQDobza'),
    ]:
        try:
            resolve_python_default_manifest_path('previewnet', profile, manifest_fields={'chainId': chain_id})
        except RuntimeError as error:
            failures.append(str(error))
        for manifest_fields in [{}, {'chainId': 'NetXdQprcVkpaWU'}]:
            try:
                resolve_python_default_manifest_path('previewnet', profile, manifest_fields=manifest_fields)
            except RuntimeError as error:
                if 'Etherlink manifest must declare chainId' not in str(error):
                    failures.append(str(error))
                continue
            failures.append(f'Config.py accepted a missing/wrong Etherlink manifest chain for {profile}')
    for profile in ('etherlink-mainnet', 'etherlink-shadownet'):
        for rpc_overrides in [
            {},
            {'TEZFIN_MICHELSON_RPC': 'https://michelson.example.invalid/rpc/'},
            {'TEZFIN_MICHELSON_RPC': 'https://michelson.example.invalid/rpc/', 'TEZFIN_EVM_RPC': 'https://evm.example.invalid/rpc/'},
        ]:
            results = []
            for resolver in (resolve_python_default_manifest_path, resolve_js_default_manifest_path):
                result = resolver('mainnet', profile, rpc_overrides=rpc_overrides, config_result=True)
                result['manifestPath'] = os.path.abspath(result['manifestPath'])
                results.append(result)
            if results[0] != results[1]:
                failures.append(f'JS/Python RPC selection differs for {profile}: {results}')
    for overrides in [
        {'TEZFIN_MICHELSON_RPC': ''},
        {'TEZFIN_EVM_RPC': 'http://example.invalid'},
        {'TEZFIN_EVM_RPC': 'https://example.invalid?key=not-a-real-key'},
        {'TEZFIN_MICHELSON_RPC': 'https://user:dummy@example.invalid'},
        {'TEZFIN_EVM_RPC': 'https://example.invalid?'},
        {'TEZFIN_EVM_RPC': 'https://bad host.invalid'},
        {'TEZFIN_EVM_RPC': 'https://example.invalid:bad'},
    ]:
        for resolver in (resolve_python_default_manifest_path, resolve_js_default_manifest_path):
            try:
                resolver('mainnet', 'etherlink-shadownet', rpc_overrides=overrides, config_result=True)
            except RuntimeError:
                continue
            failures.append(f'{resolver.__name__} accepted an invalid RPC override')
    for resolver in (resolve_python_default_manifest_path, resolve_js_default_manifest_path):
        try:
            resolver('mainnet', rpc_overrides={'TEZFIN_EVM_RPC': 'https://evm.example.invalid'}, config_result=True)
        except RuntimeError:
            continue
        failures.append(f'{resolver.__name__} allowed an Etherlink RPC override on a legacy profile')
    return failures


def main():
    failures = []
    failures += check_shell_script_compile_targets()
    failures += check_ctzbtc_irm_config_source()
    failures += check_manifest_path_resolution_parity()

    if failures:
        print('Deploy pipeline wiring check FAILED:')
        for failure in failures:
            print(f'  - {failure}')
        sys.exit(1)

    print('Deploy pipeline wiring check passed:')
    print('  - All Compile*.py targets referenced from deploy_previewnet.sh/deploy_mainnet.sh exist.')
    print('  - CompileCtzBTC_IRM.py reads parameters only from CFG.CtzBTC_IRM.')
    print('  - Python/JS manifest paths agree for legacy and Etherlink profiles, environment overrides and explicit manifests.')
    print('  - Python/JS select the same RPC pair and reject invalid or misplaced endpoint overrides.')


if __name__ == '__main__':
    main()
