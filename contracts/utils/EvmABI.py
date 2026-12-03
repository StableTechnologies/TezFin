import smartpy as sp

GATEWAY = sp.address("KT18oDJJKXMKhfE1bSuAPGp92pYcwVDiqsPw")
TCallEvm = sp.TRecord(
    destination=sp.TString, method_signature=sp.TString,
    abi_params=sp.TBytes, callback=sp.TOption(sp.TContract(sp.TBytes))
).layout(("destination", ("method_signature", ("abi_params", "callback"))))
TOrigin = sp.TOr(sp.TUnit, sp.TOr(sp.TNat, sp.TPair(sp.TNat, sp.TString)))
BYTE_TABLE = sp.bytes("0x" + bytes(range(256)).hex())
HEX_DIGITS = sp.map(
    l={c: i for i, c in enumerate("0123456789abcdef")} |
      {c: i + 10 for i, c in enumerate("ABCDEF")},
    tkey=sp.TString, tvalue=sp.TNat)


class EvmABI(sp.Contract):
    def encodeUint(self, value):
        sp.set_type(value, sp.TNat)
        sp.verify(value < 2 ** 256, "ERC20_UINT256_OVERFLOW")
        remaining = sp.local("wordRemaining", value)
        encoded = sp.local("wordEncoded", sp.bytes("0x"))
        with sp.for_("unused", sp.range(0, 32)) as unused:
            encoded.value = sp.concat([
                sp.slice(BYTE_TABLE, remaining.value % 256, 1).open_some(),
                encoded.value])
            remaining.value //= 256
        return encoded.value

    def abiEncodeUint(self, value):
        return self.encodeUint(value)

    def abiDecodeUint(self, word):
        sp.set_type(word, sp.TBytes)
        sp.verify(sp.len(word) == 32, "ERC20_MALFORMED_WORD")
        decoded = sp.local("wordDecoded", sp.nat(0))
        with sp.for_("index", sp.range(0, 32)) as index:
            currentByte = sp.compute(sp.slice(word, index, 1).open_some())
            byteValue = sp.local("wordByteValue", sp.nat(0))
            with sp.for_("bit", sp.list([128, 64, 32, 16, 8, 4, 2, 1])) as bit:
                with sp.if_(currentByte >= sp.slice(BYTE_TABLE, byteValue.value + bit, 1).open_some()):
                    byteValue.value += bit
            decoded.value = decoded.value * 256 + byteValue.value
        return decoded.value

    def abiAddressBytes(self, text):
        sp.set_type(text, sp.TString)
        sp.verify((sp.len(text) == 42) &
                  (sp.slice(text, 0, 2).open_some() == "0x"),
                  "ERC20_INVALID_EVM_ADDRESS")
        decoded = sp.local("evmAddressBytes", sp.bytes("0x"))
        with sp.for_("index", sp.range(0, 20)) as index:
            high = sp.compute(HEX_DIGITS.get(
                sp.slice(text, 2 + index * 2, 1).open_some(),
                message="ERC20_INVALID_EVM_ADDRESS"))
            low = sp.compute(HEX_DIGITS.get(
                sp.slice(text, 3 + index * 2, 1).open_some(),
                message="ERC20_INVALID_EVM_ADDRESS"))
            decoded.value = sp.concat([
                decoded.value, sp.slice(BYTE_TABLE, high * 16 + low, 1).open_some()])
        sp.verify(decoded.value != sp.bytes("0x" + "00" * 20),
                  "ERC20_ZERO_ADDRESS")
        return decoded.value

    def addressWord(self, address):
        return sp.concat([sp.bytes("0x" + "00" * 12), address])
