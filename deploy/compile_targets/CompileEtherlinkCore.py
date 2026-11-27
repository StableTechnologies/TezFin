import json
import os

import smartpy as sp

with open(os.environ["DEPLOY_MANIFEST"], encoding="utf-8") as source:
    manifest = json.load(source)
with open("deploy/network_profiles.json", encoding="utf-8") as source:
    profiles = json.load(source)

profile = os.environ["TEZFIN_NETWORK_PROFILE"]
if profile not in ("etherlink-mainnet", "etherlink-shadownet"):
    raise ValueError("Etherlink core compilation requires an explicit Etherlink profile")
if manifest.get("chainId") != profiles[profile]["chainId"]:
    raise ValueError("Etherlink core manifest chainId does not match the selected profile")
if manifest.get("DeploymentScope") != "CORE_ONLY":
    raise ValueError("This compile target accepts only a CORE_ONLY manifest")

target = os.environ["TEZFIN_CORE_TARGET"]
admin = sp.address(manifest["OriginatorAddress"])
if target == "TezFinOracle":
    Oracle = sp.io.import_script_from_url("file:contracts/TezFinOracle.py")
    # The unused legacy oracle slot is explicit, not a copied L1 oracle dependency.
    contract = Oracle.TezFinOracle(admin=admin, oracle=admin)
elif target == "Governance":
    Governance = sp.io.import_script_from_url("file:contracts/Governance.py")
    contract = Governance.Governance(admin)
elif target == "Comptroller":
    Comptroller = sp.io.import_script_from_url("file:contracts/Comptroller.py")
    risk = manifest["CoreRiskParameters"]
    contract = Comptroller.Comptroller(
        administrator_=sp.address(manifest["Governance"]),
        oracleAddress_=sp.address(manifest["TezFinOracle"]),
        closeFactorMantissa_=sp.nat(int(risk["closeFactorMantissa"])),
        liquidationIncentiveMantissa_=sp.nat(int(risk["liquidationIncentiveMantissa"])),
    )
else:
    raise ValueError("Unknown Etherlink core target: " + target)

sp.add_compilation_target(target, contract)
