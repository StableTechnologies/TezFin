import smartpy as sp

HELPER = sp.io.import_script_from_url("file:contracts/ERC20NacHelper.py")

sp.add_compilation_target("ERC20NacHelper", HELPER.ERC20NacHelper())
