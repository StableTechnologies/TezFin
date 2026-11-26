import json
import os
from types import SimpleNamespace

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
_selectedNetworkProfile = (
    os.getenv('TEZFIN_NETWORK_PROFILE')
    or getattr(deployScriptConfig, 'networkProfile', None)
)
_profileName = _selectedNetworkProfile if _selectedNetworkProfile is not None else 'previewnet'
if _profileName not in vars(networkProfiles):
    raise ValueError('Unknown network profile: ' + str(_profileName))
_networkProfile = getattr(networkProfiles, _profileName)
if _selectedNetworkProfile is not None:
    deployScriptConfig.networkProfile = _profileName
if _profileName.startswith('etherlink-'):
    deployScriptConfig = SimpleNamespace(
        **{**vars(deployScriptConfig), **vars(_networkProfile)})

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
