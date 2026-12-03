import json
import os
from types import SimpleNamespace
from urllib.parse import urlsplit

PATH_COMPILE_CONFIG = "deploy/compile_targets/Config.json"
PATH_DEPLOY_SCRIPT_CONFIG = "deploy/deploy_script/config.json"
PATH_NETWORK_PROFILES = "deploy/network_profiles.json"

class JsonDeserializer:
    # order to formulate correct path, execution must be started from root directory "TezFin"
    _scriptDir = os.path.dirname(os.path.abspath("__file__"))
    
    @staticmethod
    def Deserialize(relativePath):
        with open(os.path.join(JsonDeserializer._scriptDir, relativePath)) as file:
            # parse JSON into an object with attributes corresponding to dict keys
            return json.loads(file.read(), object_hook=lambda d: SimpleNamespace(**d))

compileConfig = JsonDeserializer.Deserialize(PATH_COMPILE_CONFIG)
deployScriptConfig = JsonDeserializer.Deserialize(PATH_DEPLOY_SCRIPT_CONFIG)
networkProfiles = JsonDeserializer.Deserialize(PATH_NETWORK_PROFILES)
_configuredNetworkProfile = getattr(deployScriptConfig, 'networkProfile', None)
_selectedNetworkProfile = (
    os.getenv('TEZFIN_NETWORK_PROFILE')
    or _configuredNetworkProfile
)
_profileName = _selectedNetworkProfile if _selectedNetworkProfile is not None else 'previewnet'
if _profileName not in vars(networkProfiles):
    raise ValueError('Unknown network profile: ' + str(_profileName))
_networkProfile = getattr(networkProfiles, _profileName)
if _selectedNetworkProfile is not None:
    deployScriptConfig.networkProfile = _profileName
if _profileName.startswith('etherlink-'):
    _baseConfig = vars(deployScriptConfig)
    _sameProfile = _configuredNetworkProfile == _profileName
    _endpoints = {}
    for _field, _env in [('tezosNode', 'TEZFIN_MICHELSON_RPC'), ('evmNode', 'TEZFIN_EVM_RPC')]:
        _value = os.getenv(_env)
        if _value is None:
            _value = _baseConfig.get(_field) if _sameProfile else None
        if _value is None:
            _value = getattr(_networkProfile, _field)
        _url = urlsplit(_value)
        if (any(c.isspace() or c in '\\?#' for c in _value) or _url.scheme != 'https' or not _url.hostname
                or _url.username or _url.password or _url.query or _url.fragment):
            raise ValueError(_env + ' must be a public HTTPS RPC URL without embedded credentials, query or fragment')
        _url.port  # urlsplit validates port format/range only when this property is read.
        _endpoints[_field] = _value.rstrip('/')
    deployScriptConfig = SimpleNamespace(
        **{**vars(deployScriptConfig), **vars(_networkProfile), **_endpoints})
elif 'TEZFIN_MICHELSON_RPC' in os.environ or 'TEZFIN_EVM_RPC' in os.environ:
    raise ValueError('TEZFIN_MICHELSON_RPC and TEZFIN_EVM_RPC require an explicit Etherlink profile')

# Manifest path resolution must match resolveDeployResultPath() in deploy_script/util.js
# exactly, otherwise prepare/deploy (JS) and compile targets (this file) can silently
# read/write different manifests for the same run:
#   1. DEPLOY_MANIFEST env var, if set (explicit override always wins).
#   2. TEZFIN_NETWORK_PROFILE overrides deploy_script/config.json's profile.
#   3. A profile-specific default derived from deploy/network_profiles.json.
_defaultDeployResultPath = "TezFinBuild/deploy_result/" + _networkProfile.manifestFile
deployResultPath = os.getenv('DEPLOY_MANIFEST', os.getenv('E2E', _defaultDeployResultPath))
deployResult = JsonDeserializer.Deserialize(deployResultPath)
if _profileName.startswith('etherlink-'):
    if getattr(deployResult, 'chainId', None) != _networkProfile.chainId:
        raise ValueError(
            'Etherlink manifest must declare chainId ' + _networkProfile.chainId
            + ' for profile ' + _profileName)

CUSDt_IRM = compileConfig.CUSDt_IRM
CUSDtz_IRM = compileConfig.CUSDtz_IRM
CtzBTC_IRM = compileConfig.CtzBTC_IRM
CstXTZ_IRM = compileConfig.CstXTZ_IRM
CXTZ_IRM = compileConfig.CXTZ_IRM

Governance = compileConfig.Governance
Comptroller = compileConfig.Comptroller
TezFinOracle = compileConfig.TezFinOracle
CFA2 = compileConfig.CFA2
CFA12 = compileConfig.CFA12
CXTZ = compileConfig.CXTZ
FA12 = compileConfig.FA12
FA2 = compileConfig.FA2
