import smartpy as sp

ABI = sp.io.import_script_from_url("file:contracts/utils/EvmABI.py")
TBalance = sp.TRecord(token=sp.TString, owner=sp.TBytes).layout(("owner", "token"))
TTransfer = sp.TRecord(owner=sp.TBytes, recipient=sp.TBytes,
                       amount=sp.TNat, incoming=sp.TBool).layout(
                           (("amount", "incoming"), ("owner", "recipient")))


class ERC20NacHelper(ABI.EvmABI):
    """Immutable ABI/NAC reader; no transfer instructions or administration."""

    def __init__(self):
        self.init()

    def nacGateway(self):
        return ABI.GATEWAY

    @sp.onchain_view()
    def resolveAlias(self, text):
        sp.set_type(text, sp.TString)
        address = sp.compute(sp.unpack(sp.pack(text), sp.TAddress).open_some(
            "ERC20_INVALID_MICHELSON_ADDRESS"))
        origin = sp.view("originOf", self.nacGateway(), sp.pair(text, sp.nat(0)),
                         t=ABI.TOrigin).open_some("ERC20_ORIGIN_UNAVAILABLE")
        native = origin.open_variant("Right", "ERC20_UNKNOWN_ORIGIN").open_variant(
            "Left", "ERC20_ALIAS_NOT_NATIVE")
        sp.verify(native == 0, "ERC20_ALIAS_NOT_NATIVE")
        resolved = sp.view("resolveAddress", self.nacGateway(),
                           sp.pair(text, sp.pair(sp.nat(0), sp.nat(1))),
                           t=sp.TOption(sp.TPair(sp.TNat, sp.TString))).open_some(
                               "ERC20_RESOLVE_UNAVAILABLE").open_some("ERC20_UNKNOWN_ALIAS")
        sp.result(sp.pair(address, self.abiAddressBytes(sp.snd(resolved))))

    @sp.onchain_view()
    def balanceOf(self, params):
        sp.set_type(params, TBalance)
        sp.verify(sp.len(params.owner) == 20, "ERC20_INVALID_EVM_ADDRESS")
        response = sp.view("staticcall_evm", self.nacGateway(),
                           sp.pair(params.token, sp.concat([
                               sp.bytes("0x70a08231"), self.addressWord(params.owner)])),
                           t=sp.TBytes).open_some("ERC20_BALANCE_FAILED")
        sp.result(self.abiDecodeUint(response))

    @sp.onchain_view()
    def transferArguments(self, params):
        sp.set_type(params, TTransfer)
        sp.verify((sp.len(params.owner) == 20) & (sp.len(params.recipient) == 20),
                  "ERC20_INVALID_EVM_ADDRESS")
        amount = sp.compute(self.abiEncodeUint(params.amount))
        encoded = sp.local("encodedTransferArguments", sp.concat([
            self.addressWord(params.recipient), amount]))
        with sp.if_(params.incoming):
            encoded.value = sp.concat([self.addressWord(params.owner), encoded.value])
        sp.result(encoded.value)
