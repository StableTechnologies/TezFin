import json
import os
import smartpy as sp

with open(os.environ["DEPLOY_MANIFEST"], encoding="utf-8") as source:
    manifest = json.load(source)
with open("deploy/network_profiles.json", encoding="utf-8") as source:
    profiles = json.load(source)

profile = os.environ["TEZFIN_NETWORK_PROFILE"]
if profile not in ("etherlink-mainnet", "etherlink-shadownet"):
    raise ValueError("Select an explicit Etherlink profile")
if (manifest["DeploymentScope"] != "FULL_PROTOCOL" or
        manifest["networkProfile"] != profile or
        manifest["chainId"] != profiles[profile]["chainId"] or
        manifest["evmChainId"] != profiles[profile]["evmChainId"]):
    raise ValueError("Full protocol manifest/profile binding mismatch")

target = os.environ["TEZFIN_CORE_TARGET"]
parameters = manifest["ProtocolParameters"]
admin = sp.address(manifest["OriginatorAddress"])

if target == "TezFinOracle":
    module = sp.io.import_script_from_url("file:contracts/TezFinOracle.py")
    contract = module.TezFinOracle(admin, admin)
elif target == "Governance":
    module = sp.io.import_script_from_url("file:contracts/Governance.py")
    contract = module.EtherlinkGovernance(admin)
elif target == "Comptroller":
    module = sp.io.import_script_from_url("file:contracts/Comptroller.py")
    contract = module.EtherlinkComptroller(
        administrator_=sp.address(manifest["Governance"]),
        oracleAddress_=sp.address(manifest["TezFinOracle"]),
        closeFactorMantissa_=sp.nat(int(manifest["CoreRiskParameters"]["closeFactorMantissa"])),
        liquidationIncentiveMantissa_=sp.nat(int(manifest["CoreRiskParameters"]["liquidationIncentiveMantissa"])))
elif target == "ERC20NacHelper":
    module = sp.io.import_script_from_url("file:contracts/ERC20NacHelper.py")
    contract = module.ERC20NacHelper()
elif target in ("CXTZ_IRM", "CERC20_IRM"):
    module = sp.io.import_script_from_url("file:contracts/InterestRateModel.py")
    irm = parameters["markets"]["XTZ" if target == "CXTZ_IRM" else "USDT"]["irm"]
    contract = module.InterestRateModel(
        baseRatePerBlock_=sp.nat(int(irm["baseRatePerBlock"])),
        multiplierPerBlock_=sp.nat(int(irm["multiplierPerBlock"])),
        jumpMultiplierPerBlock_=sp.nat(int(irm["jumpMultiplierPerBlock"])),
        kink_=sp.nat(int(irm["kink"])), scale_=sp.nat(10 ** 18))
elif target in ("CXTZ", "CERC20"):
    symbol = "XTZ" if target == "CXTZ" else "USDT"
    market = parameters["markets"][symbol]
    arguments = dict(
        comptroller_=sp.address(manifest["Comptroller"]),
        interestRateModel_=sp.address(manifest[target + "_IRM"]),
        administrator_=sp.address(manifest["Governance"]),
        metadata_=sp.big_map(tkey=sp.TString, tvalue=sp.TBytes),
        token_metadata_={
            "name": sp.utils.bytes_of_string("TezFin V3.1 Interest-Bearing " + ("XTZ" if symbol == "XTZ" else "USD Tether")),
            "symbol": sp.utils.bytes_of_string("\ua730XTZ" if symbol == "XTZ" else "\ua730USDt"),
            "decimals": sp.bytes("0x36")})
    if target == "CXTZ":
        module = sp.io.import_script_from_url("file:contracts/CXTZ.py")
        contract = module.EtherlinkCXTZ(**arguments)
    else:
        module = sp.io.import_script_from_url("file:contracts/CERC20.py")
        contract = module.CERC20(
            **arguments,
            initialExchangeRateMantissa_=sp.nat(int(market["initialExchangeRateMantissa"])),
            erc20Address_=manifest["USDt"],
            nacHelper_=sp.address(manifest["ERC20NacHelper"]))
    contract.update_initial_storage(
        reserveFactorMantissa=sp.nat(int(market["reserveFactorMantissa"])),
        protocolSeizeShareMantissa=sp.nat(int(parameters["protocolSeizeShareMantissa"])))
else:
    raise ValueError("Unknown full protocol target: " + target)

sp.add_compilation_target(target, contract)
