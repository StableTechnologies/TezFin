import json
import os
import smartpy as sp

CERC20 = sp.io.import_script_from_url("file:contracts/CERC20.py")

with open(os.environ["DEPLOY_MANIFEST"], encoding="utf-8") as source:
    manifest = json.load(source)
with open("deploy/network_profiles.json", encoding="utf-8") as source:
    profiles = json.load(source)

profile = manifest["networkProfile"]
if profile not in ("etherlink-mainnet", "etherlink-shadownet"):
    raise ValueError("CERC20 requires an explicit Etherlink profile")
if manifest["chainId"] != profiles[profile]["chainId"]:
    raise ValueError("CERC20 manifest chainId does not match the selected profile")

market = manifest["ERC20Market"]
sp.add_compilation_target("CERC20", CERC20.CERC20(
    comptroller_=sp.address(manifest["Comptroller"]),
    interestRateModel_=sp.address(market["interestRateModel"]),
    initialExchangeRateMantissa_=sp.nat(int(market["initialExchangeRateMantissa"])),
    administrator_=sp.address(manifest["Governance"]),
    metadata_=sp.big_map(tkey=sp.TString, tvalue=sp.TBytes),
    token_metadata_={key: sp.utils.bytes_of_string(market[key])
                     for key in ("name", "symbol", "decimals")},
    erc20Address_=market["underlying"],
    nacHelper_=sp.address(manifest["ERC20NacHelper"]),
))
