import smartpy as sp

CTErrors = sp.io.import_script_from_url(
    "file:contracts/errors/CTokenErrors.py")
EC = CTErrors.ErrorCodes

CToken = sp.io.import_script_from_url("file:contracts/CToken.py")

"""
    CXTZ: CToken that wraps XTZ 
"""


class CXTZ(CToken.CToken):
    def __init__(self, comptroller_, interestRateModel_, administrator_, metadata_, token_metadata_, **extra_storage):
        initialExchangeRateMantissa = sp.nat(int(1e18))
        CToken.CToken.__init__(self, comptroller_, interestRateModel_,
                               initialExchangeRateMantissa, administrator_, metadata_, token_metadata_, **extra_storage)

    def getCashImpl(self):
        return sp.utils.mutez_to_nat(sp.balance)

    def doTransferOut(self, to_, amount, isContract=False):
        sp.if isContract:
            sp.transfer(sp.unit, sp.utils.nat_to_mutez(amount), sp.contract(
                sp.TUnit, to_, "receive").open_some(message="bad contract destination"))
        sp.else:
            sp.send(to_, sp.utils.nat_to_mutez(amount))

    def doTransferIn(self, from_, amount):
        sp.if sp.utils.mutez_to_nat(sp.amount) > amount:
            sp.send(from_, sp.utils.nat_to_mutez(sp.as_nat(sp.utils.mutez_to_nat(sp.amount) - amount)))
        sp.else:
            sp.verify(sp.utils.mutez_to_nat(sp.amount)
                    == amount, EC.CT_INVALID_MUTEZ)

    def getMintTokens(self, mintAmount):
        # add adjustment by mintAmount due to balance being updated from the start of transaction
        return self.getActualAmount(mintAmount, True, mintAmount)

    def verifySweepMutez(self):
        sp.verify(False, EC.CT_SWEEP_XTZ)


class EtherlinkCXTZ(CXTZ):
    def __init__(self, **arguments):
        CXTZ.__init__(self, **arguments, currentCash=sp.nat(0))

    def getCashImpl(self):
        return self.data.currentCash

    def getMintTokens(self, mintAmount):
        return self.getActualAmount(mintAmount, True, sp.nat(0))

    def doTransferIn(self, from_, amount):
        CXTZ.doTransferIn(self, from_, amount)
        self.data.currentCash += amount

    def doTransferOut(self, to_, amount, isContract=False):
        self.data.currentCash = sp.as_nat(self.data.currentCash - amount, "XTZ_INSUFFICIENT_CASH")
        CXTZ.doTransferOut(self, to_, amount, isContract)

    @sp.entry_point
    def mint(self, params):
        sp.set_type(params, sp.TRecord(amount=sp.TNat, minShares=sp.TNat).layout(("amount", "minShares")))
        self.verifyNotInternal()
        sp.verify(params.minShares > 0, "XTZ_MIN_SHARES_REQUIRED")
        self.verifyMintAllowed(sp.sender, params.amount)
        self.verifyAccruedInterestRelevance()
        mintTokens = self.getMintTokens(params.amount)
        sp.verify(mintTokens >= params.minShares, "XTZ_MIN_SHARES_NOT_MET")
        self.doTransferIn(sp.sender, params.amount)
        self.data.totalSupply += mintTokens
        self.data.ledger[sp.sender].balance += mintTokens

    def verifyliquidateBorrowAllowed(self, cTokenCollateral, borrower, liquidator, repayAmount):
        self.verifyEtherlinkLiquidation(cTokenCollateral, borrower, liquidator, repayAmount)
