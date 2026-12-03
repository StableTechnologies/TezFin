import re
import smartpy as sp

CToken = sp.io.import_script_from_url("file:contracts/CToken.py")
ABI = sp.io.import_script_from_url("file:contracts/utils/EvmABI.py")

TPendingTransfer = sp.TRecord(
    party=sp.TBytes, expectedPartyBalance=sp.TNat, expectedMarketBalance=sp.TNat,
    amount=sp.TNat, incoming=sp.TBool, received=sp.TBool)
TRUE_WORD = sp.bytes("0x" + (1).to_bytes(32, "big").hex())


class CERC20(CToken.CToken):
    def __init__(self, comptroller_, interestRateModel_, initialExchangeRateMantissa_,
                 administrator_, metadata_, token_metadata_, erc20Address_, nacHelper_):
        if not re.fullmatch(r"0x[0-9a-fA-F]{40}", erc20Address_) or int(erc20Address_, 16) == 0:
            raise ValueError("A nonzero EVM underlying address is required")
        CToken.CToken.__init__(
            self, comptroller_, interestRateModel_, initialExchangeRateMantissa_,
            administrator_, metadata_, token_metadata_,
            erc20Address=sp.string(erc20Address_),
            nacHelper=nacHelper_,
            evmAliases=sp.big_map(tkey=sp.TAddress, tvalue=sp.TBytes),
            currentCash=sp.nat(0),
            pendingTransfer=sp.set_type_expr(sp.none, sp.TOption(TPendingTransfer)))
        # Only storage uses a comb layout; public CToken/Comptroller/IRM ABIs stay unchanged.
        self.init_type(sp.TRecord(
            ledger=sp.TBigMap(sp.TAddress, sp.TRecord(
                balance=sp.TNat, approvals=sp.TMap(sp.TAddress, sp.TNat))),
            borrows=sp.TBigMap(sp.TAddress, CToken.CTI.TBorrowSnapshot),
            metadata=sp.TBigMap(sp.TString, sp.TBytes),
            token_metadata=sp.TBigMap(sp.TNat, sp.TRecord(
                token_id=sp.TNat, token_info=sp.TMap(sp.TString, sp.TBytes))),
            comptroller=sp.TAddress, interestRateModel=sp.TAddress, administrator=sp.TAddress,
            pendingAdministrator=sp.TOption(sp.TAddress), activeOperations=sp.TSet(sp.TNat),
            expScale=sp.TNat, halfExpScale=sp.TNat, totalSupply=sp.TNat,
            borrowRateMaxMantissa=sp.TNat, reserveFactorMaxMantissa=sp.TNat,
            initialExchangeRateMantissa=sp.TNat, reserveFactorMantissa=sp.TNat,
            protocolSeizeShareMantissa=sp.TNat, accrualBlockNumber=sp.TNat, borrowIndex=sp.TNat,
            totalBorrows=sp.TNat, totalReserves=sp.TNat, borrowRatePerBlock=sp.TNat,
            supplyRatePerBlock=sp.TNat, erc20Address=sp.TString, nacHelper=sp.TAddress,
            evmAliases=sp.TBigMap(sp.TAddress, sp.TBytes), currentCash=sp.TNat,
            pendingTransfer=sp.TOption(TPendingTransfer)
        ).right_comb())
        for flag in ("no-lazy-entrypoints", "erase-comments", "erase-var-annots",
                     "initial-cast", "simplify-via-michel"):
            self.add_flag(flag)

    def nacGateway(self):
        return ABI.GATEWAY

    def verifyIdle(self):
        sp.verify(~self.data.pendingTransfer.is_some(), "ERC20_BUSY")

    @sp.entry_point
    def registerAlias(self, text):
        sp.set_type(text, sp.TString)
        self.verifyIdle()
        sp.verify(sp.amount == sp.mutez(0), "ERC20_TEZ")
        resolved = sp.view("resolveAlias", self.data.nacHelper, text,
                           t=sp.TPair(sp.TAddress, sp.TBytes)).open_some("ERC20_ALIAS_RESOLUTION_FAILED")
        self.data.evmAliases[sp.fst(resolved)] = sp.snd(resolved)

    def aliasOf(self, address):
        return self.data.evmAliases.get(address, message="ERC20_NO_ALIAS")

    def underlyingBalance(self, address):
        return sp.view("balanceOf", self.data.nacHelper,
                        sp.record(token=self.data.erc20Address, owner=address),
                        t=sp.TNat).open_some("ERC20_BALANCE_FAILED")

    def getCashImpl(self):
        return self.data.currentCash

    def updateCash(self):
        self.verifyIdle()
        sp.verify(self.underlyingBalance(self.aliasOf(sp.self_address)) >= self.data.currentCash,
                  "ERC20_CASH_DEFICIT")

    @sp.entry_point
    def mint(self, params):
        sp.set_type(params, sp.TRecord(amount=sp.TNat, minShares=sp.TNat).layout(("amount", "minShares")))
        self.verifyNotInternal()
        sp.verify(params.minShares > 0, "ERC20_MIN_SHARES_REQUIRED")
        self.verifyMintAllowed(sp.sender, params.amount)
        self.verifyAccruedInterestRelevance()
        mintTokens = self.getMintTokens(params.amount)
        sp.verify(mintTokens >= params.minShares, "ERC20_MIN_SHARES_NOT_MET")
        self.doTransferIn(sp.sender, params.amount)
        self.data.totalSupply += mintTokens
        self.data.ledger[sp.sender].balance += mintTokens

    def queueErc20Transfer(self, party, amount, incoming):
        self.verifyIdle()
        marketAlias = sp.compute(self.aliasOf(sp.self_address))
        partyAlias = sp.compute(self.aliasOf(party))
        sp.verify(marketAlias != partyAlias, "ERC20_SELF_TRANSFER")
        if incoming:
            self.data.currentCash += amount
        else:
            self.data.currentCash = sp.as_nat(self.data.currentCash - amount, "ERC20_INSUFFICIENT_CASH")
        self.data.pendingTransfer = sp.some(sp.record(
            party=partyAlias, expectedPartyBalance=sp.nat(0), expectedMarketBalance=sp.nat(0),
            amount=amount, incoming=incoming, received=False))
        executor = sp.contract(sp.TUnit, sp.self_address, "executeErc20Transfer").open_some()
        sp.transfer(sp.unit, sp.mutez(0), executor)

    @sp.entry_point
    def executeErc20Transfer(self, unit):
        sp.set_type(unit, sp.TUnit)
        sp.verify(sp.sender == sp.self_address, "ERC20_NOT_INTERNAL")
        pending = sp.compute(self.data.pendingTransfer.open_some("ERC20_NO_PENDING_TRANSFER"))
        marketAlias = sp.compute(self.aliasOf(sp.self_address))
        cashBefore = sp.compute(self.underlyingBalance(marketAlias))
        partyBefore = sp.compute(self.underlyingBalance(pending.party))
        expectedBefore = sp.local("expectedCashBefore", self.data.currentCash + pending.amount)
        pending.expectedMarketBalance = cashBefore + pending.amount
        pending.expectedPartyBalance = partyBefore + pending.amount
        signature = sp.local("erc20Signature", sp.string("transfer(address,uint256)"))
        with sp.if_(pending.incoming):
            expectedBefore.value = sp.as_nat(self.data.currentCash - pending.amount)
            pending.expectedPartyBalance = sp.as_nat(
                partyBefore - pending.amount, "ERC20_INSUFFICIENT_BALANCE")
            signature.value = "transferFrom(address,address,uint256)"
        with sp.else_():
            pending.expectedMarketBalance = sp.as_nat(cashBefore - pending.amount, "ERC20_CASH_DEFICIT")
        sp.verify(cashBefore >= expectedBefore.value, "ERC20_CASH_DEFICIT")
        arguments = sp.view("transferArguments", self.data.nacHelper,
                            sp.record(owner=pending.party,
                                      recipient=sp.eif(pending.incoming, marketAlias, pending.party),
                                      amount=pending.amount, incoming=pending.incoming),
                            t=sp.TBytes).open_some("ERC20_ENCODING_FAILED")
        self.data.pendingTransfer = sp.some(pending)
        gateway = sp.contract(ABI.TCallEvm, self.nacGateway(), "call_evm").open_some(
            "ERC20_GATEWAY_UNAVAILABLE")
        callback = sp.contract(sp.TBytes, sp.self_address, "receiveErc20Result").open_some()
        finalizer = sp.contract(sp.TUnit, sp.self_address, "finishErc20Transfer").open_some()
        sp.transfer(sp.record(
            destination=self.data.erc20Address, method_signature=signature.value,
            abi_params=arguments, callback=sp.some(callback)),
            sp.mutez(0), gateway)
        # The named self-call also detects a missing callback; callback alone never unlocks.
        sp.transfer(sp.unit, sp.mutez(0), finalizer)

    def doTransferIn(self, from_, amount):
        self.queueErc20Transfer(from_, amount, True)

    def doTransferOut(self, to_, amount, isContract=False):
        self.queueErc20Transfer(to_, amount, False)

    @sp.entry_point
    def receiveErc20Result(self, result):
        sp.set_type(result, sp.TBytes)
        sp.verify(sp.sender == self.nacGateway(), "ERC20_INVALID_CALLBACK_SENDER")
        sp.verify(sp.amount == sp.mutez(0), "ERC20_TEZ")
        pending = sp.compute(self.data.pendingTransfer.open_some("ERC20_NO_PENDING_TRANSFER"))
        sp.verify(~pending.received, "ERC20_DUPLICATE_CALLBACK")
        # Only canonical bool true is supported; false, empty and malformed fail closed.
        sp.verify(result == TRUE_WORD, "ERC20_TRANSFER_FAILED")
        pending.received = True
        self.data.pendingTransfer = sp.some(pending)

    @sp.entry_point
    def finishErc20Transfer(self, unit):
        sp.set_type(unit, sp.TUnit)
        sp.verify(sp.sender == sp.self_address, "ERC20_NOT_INTERNAL")
        pending = sp.compute(self.data.pendingTransfer.open_some("ERC20_NO_PENDING_TRANSFER"))
        sp.verify(pending.received, "ERC20_MISSING_CALLBACK")
        cash = sp.compute(self.underlyingBalance(self.aliasOf(sp.self_address)))
        party = sp.compute(self.underlyingBalance(pending.party))
        sp.verify((cash == pending.expectedMarketBalance) &
                  (party == pending.expectedPartyBalance), "ERC20_INEXACT_TRANSFER")
        self.data.pendingTransfer = sp.none

    def verifyNotInternal(self):
        self.verifyIdle()
        sp.verify(sp.sender != sp.self_address, CToken.EC.CT_INTERNAL_CALL)
        sp.verify(sp.amount == sp.mutez(0), "ERC20_TEZ")

    def verifyliquidateBorrowAllowed(self, cTokenCollateral, borrower, liquidator, repayAmount):
        self.verifyIdle()
        CToken.CToken.verifyliquidateBorrowAllowed(
            self, cTokenCollateral, borrower, liquidator, repayAmount)

    def seizeInternal(self, seizerToken, liquidator, borrower, seizeTokens):
        self.verifyIdle()
        CToken.CToken.seizeInternal(self, seizerToken, liquidator, borrower, seizeTokens)

    def verifyAdministrator(self):
        self.verifyIdle()
        sp.verify(sp.sender == self.data.administrator, CToken.EC.CT_NOT_ADMIN)

    def verifyIRM(self):
        self.verifyIdle()
        sp.verify(sp.sender == self.data.interestRateModel, CToken.EC.CT_SENDER_NOT_IRM)

    @sp.entry_point
    def acceptGovernance(self, unusedArg):
        sp.set_type(unusedArg, sp.TUnit)
        self.verifyIdle()
        sp.verify(sp.sender == self.data.pendingAdministrator.open_some(
            CToken.EC.CT_NOT_SET_PENDING_ADMIN), CToken.EC.CT_NOT_PENDING_ADMIN)
        self.data.administrator = sp.sender
        self.data.pendingAdministrator = sp.none

    def verifySweepMutez(self):
        self.verifyIdle()

    def verifySweepFA12(self, tokenAddress):
        self.verifyIdle()

    def verifySweepFA2(self, tokenAddress, id):
        self.verifyIdle()
