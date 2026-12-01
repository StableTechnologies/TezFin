import smartpy as sp

ABI = sp.io.import_script_from_url("file:contracts/utils/EvmABI.py")
TRUE_WORD = sp.bytes("0x" + (1).to_bytes(32, "big").hex())


class NacERC20Mock(ABI.EvmABI):
    def __init__(self, token):
        self.init(
            token=token, owners=sp.big_map(tkey=sp.TAddress, tvalue=sp.TBytes),
            aliases=sp.big_map(tkey=sp.TString, tvalue=sp.TString),
            balances=sp.big_map(tkey=sp.TBytes, tvalue=sp.TNat),
            allowances=sp.big_map(tkey=sp.TPair(sp.TBytes, sp.TBytes), tvalue=sp.TNat),
            mode=sp.nat(0), originMode=sp.nat(0))

    @sp.entry_point
    def setOwner(self, params):
        sp.set_type(params, sp.TRecord(owner=sp.TAddress, alias=sp.TBytes))
        self.data.owners[params.owner] = params.alias

    @sp.entry_point
    def setAlias(self, params):
        sp.set_type(params, sp.TRecord(text=sp.TString, alias=sp.TString))
        self.data.aliases[params.text] = params.alias

    @sp.onchain_view()
    def originOf(self, params):
        sp.set_type(params, sp.TPair(sp.TString, sp.TNat))
        origin = sp.local("mockOrigin", sp.set_type_expr(sp.right(sp.left(sp.nat(0))), ABI.TOrigin))
        with sp.if_(self.data.originMode == 1):
            origin.value = sp.left(sp.unit)
        with sp.if_(self.data.originMode == 2):
            origin.value = sp.right(sp.right(sp.pair(sp.nat(1), "0x" + "44" * 20)))
        sp.result(origin.value)

    @sp.entry_point
    def setOriginMode(self, mode):
        sp.set_type(mode, sp.TNat)
        self.data.originMode = mode

    @sp.onchain_view()
    def resolveAddress(self, params):
        sp.set_type(params, sp.TPair(sp.TString, sp.TPair(sp.TNat, sp.TNat)))
        sp.result(sp.some(sp.pair(sp.nat(1), self.data.aliases[sp.fst(params)])))

    @sp.entry_point
    def fund(self, params):
        sp.set_type(params, sp.TRecord(owner=sp.TBytes, amount=sp.TNat))
        self.data.balances[params.owner] = self.data.balances.get(params.owner, 0) + params.amount

    @sp.entry_point
    def approve(self, params):
        sp.set_type(params, sp.TRecord(spender=sp.TBytes, amount=sp.TNat))
        self.data.allowances[sp.pair(self.data.owners[sp.sender], params.spender)] = params.amount

    @sp.entry_point
    def setMode(self, mode):
        sp.set_type(mode, sp.TNat)
        self.data.mode = mode

    @sp.onchain_view()
    def staticcall_evm(self, params):
        sp.set_type(params, sp.TPair(sp.TString, sp.TBytes))
        sp.verify(sp.fst(params) == self.data.token)
        calldata = sp.snd(params)
        sp.verify((sp.len(calldata) == 36) &
                  (sp.slice(calldata, 0, 4).open_some() == sp.bytes("0x70a08231")))
        owner = sp.slice(calldata, 16, 20).open_some()
        sp.result(self.encodeUint(self.data.balances.get(owner, 0)))

    @sp.entry_point
    def call_evm(self, params):
        sp.set_type(params, ABI.TCallEvm)
        sp.verify(params.destination == self.data.token)
        sp.verify(self.data.mode != 2, "MOCK_EVM_REVERT")
        spender = sp.compute(self.data.owners[sp.sender])
        sender = sp.local("mockSender", spender)
        recipient = sp.local("mockRecipient", sp.bytes("0x"))
        amount = sp.local("mockAmount", sp.nat(0))
        with sp.if_(params.method_signature == "transferFrom(address,address,uint256)"):
            sp.verify(sp.len(params.abi_params) == 96)
            sender.value = sp.slice(params.abi_params, 12, 20).open_some()
            recipient.value = sp.slice(params.abi_params, 44, 20).open_some()
            amount.value = self.abiDecodeUint(sp.slice(params.abi_params, 64, 32).open_some())
            allowanceKey = sp.compute(sp.pair(sender.value, spender))
            self.data.allowances[allowanceKey] = sp.as_nat(
                self.data.allowances.get(allowanceKey, 0) - amount.value, "MOCK_INSUFFICIENT_ALLOWANCE")
        with sp.else_():
            sp.verify(params.method_signature == "transfer(address,uint256)")
            sp.verify(sp.len(params.abi_params) == 64)
            recipient.value = sp.slice(params.abi_params, 12, 20).open_some()
            amount.value = self.abiDecodeUint(sp.slice(params.abi_params, 32, 32).open_some())
        self.data.balances[sender.value] = sp.as_nat(
            self.data.balances.get(sender.value, 0) - amount.value, "MOCK_INSUFFICIENT_BALANCE")
        with sp.if_(self.data.mode == 9):
            self.data.balances[sender.value] = sp.as_nat(self.data.balances[sender.value] - 1)
        credited = sp.local("mockCredit", amount.value)
        with sp.if_(self.data.mode == 6):
            credited.value = sp.as_nat(amount.value - 1)
        self.data.balances[recipient.value] = self.data.balances.get(recipient.value, 0) + credited.value
        with sp.if_(self.data.mode == 7):
            target = sp.contract(sp.TNat, sp.sender, "mint").open_some()
            sp.transfer(sp.nat(1), sp.mutez(0), target)
        with sp.if_(self.data.mode == 8):
            target = sp.contract(sp.TUnit, sp.sender, "accrueInterest").open_some()
            sp.transfer(sp.unit, sp.mutez(0), target)
        result = sp.local("mockResult", TRUE_WORD)
        with sp.if_(self.data.mode == 1):
            result.value = sp.bytes("0x" + "00" * 32)
        with sp.if_(self.data.mode == 3):
            result.value = sp.bytes("0x01")
        with sp.if_(self.data.mode == 10):
            result.value = sp.bytes("0x")
        with sp.if_(self.data.mode != 4):
            sp.transfer(result.value, sp.mutez(0), params.callback.open_some())
            with sp.if_(self.data.mode == 5):
                sp.transfer(result.value, sp.mutez(0), params.callback.open_some())
