import smartpy as sp

CERC20 = sp.io.import_script_from_url("file:contracts/CERC20.py")
CXTZ = sp.io.import_script_from_url("file:contracts/CXTZ.py")
NAC = sp.io.import_script_from_url("file:contracts/tests/mock/NacERC20Mock.py")
CMPT = sp.io.import_script_from_url("file:contracts/tests/mock/ComptrollerMock.py")
REAL_CMPT = sp.io.import_script_from_url("file:contracts/Comptroller.py")
IRM = sp.io.import_script_from_url("file:contracts/tests/mock/InterestRateModelMock.py")
HELPER = sp.io.import_script_from_url("file:contracts/ERC20NacHelper.py")

TOKEN = "0xcaF86109F34d74DE0e554FD5E652C412517374fb"
ALICE = "tz1XTWbfhyWK9xmPAa6TyQUSv437JFgZDzgA"
BOB = "tz1MCGdC9qYbSjtWEbup9i17WkohvzwCm2HV"
ALICE_EVM = "0x" + "11" * 20
BOB_EVM = "0x" + "22" * 20
MARKET_EVM = sp.bytes("0x" + "33" * 20)
ALICE_BYTES = sp.bytes(ALICE_EVM)
BOB_BYTES = sp.bytes(BOB_EVM)


class TestHelper(HELPER.ERC20NacHelper):
    def __init__(self, gateway):
        self.init(testGateway=gateway)

    def nacGateway(self):
        return self.data.testGateway


class TestMarket(CERC20.CERC20):
    def __init__(self, gateway, helper, comptroller, irm, admin):
        self.testGateway = gateway
        CERC20.CERC20.__init__(
            self, comptroller, irm, sp.nat(10 ** 18), admin,
            sp.big_map(tkey=sp.TString, tvalue=sp.TBytes),
            {"decimals": sp.bytes("0x36")}, TOKEN, helper)

    def nacGateway(self):
        return self.testGateway

    @sp.entry_point
    def setMarketAliasForTest(self):
        self.data.evmAliases[sp.self_address] = MARKET_EVM


class TestStateComptroller(REAL_CMPT.EtherlinkComptroller):
    def __init__(self):
        REAL_CMPT.EtherlinkComptroller.__init__(
            self, sp.address(BOB), sp.address(BOB), sp.nat(5 * 10 ** 17), sp.nat(105 * 10 ** 16))

    @sp.entry_point
    def seedPrice(self, market):
        sp.set_type(market, sp.TAddress)
        self.data.markets[market].price.mantissa = sp.nat(10 ** 18)
        self.data.markets[market].updateLevel = sp.level

    @sp.entry_point
    def seedLiquidity(self, user):
        sp.set_type(user, sp.TAddress)
        self.data.account_liquidity[user] = sp.record(
            liquidity=sp.int(10 ** 30), updateLevel=sp.level, valid=True)


def setup(scenario, production_comptroller=False):
    gateway = NAC.NacERC20Mock(TOKEN)
    comptroller = TestStateComptroller() if production_comptroller else CMPT.ComptrollerMock()
    irm = IRM.InterestRateModelMock(sp.nat(0), sp.nat(0))
    scenario += gateway
    scenario += comptroller
    scenario += irm
    helper = TestHelper(gateway.address)
    scenario += helper
    market = TestMarket(gateway.address, helper.address, comptroller.address, irm.address, sp.address(BOB))
    scenario += market
    market.setMarketAliasForTest()
    gateway.setOwner(owner=market.address, alias=MARKET_EVM)
    for text, alias in [(ALICE, ALICE_EVM), (BOB, BOB_EVM)]:
        gateway.setAlias(text=text, alias=alias)
        gateway.setOwner(owner=sp.address(text), alias=sp.bytes(alias))
        market.registerAlias(text)
    return market, gateway, comptroller


def cash(scenario, market, gateway):
    scenario.verify(market.data.currentCash == gateway.data.balances.get(MARKET_EVM, 0))
    scenario.verify(~market.data.pendingTransfer.is_some())


@sp.add_test(name="erc20_market_lifecycle")
def lifecycle():
    scenario = sp.test_scenario()
    market, gateway, comptroller = setup(scenario)
    alice = sp.address(ALICE)
    bob = sp.address(BOB)
    gateway.fund(owner=ALICE_BYTES, amount=1000)
    market.accrueInterest().run(sender=alice, level=1)
    market.mint(amount=100, minShares=100).run(sender=alice, level=1, valid=False, exception="MOCK_INSUFFICIENT_ALLOWANCE")
    gateway.approve(spender=ALICE_BYTES, amount=1000).run(sender=alice)
    market.mint(amount=100, minShares=100).run(sender=alice, level=1, valid=False, exception="MOCK_INSUFFICIENT_ALLOWANCE")
    gateway.approve(spender=MARKET_EVM, amount=1000).run(sender=alice)
    market.mint(amount=100, minShares=100).run(sender=alice, level=1)
    market.mint(amount=100, minShares=100).run(sender=alice, level=1)
    scenario.verify(market.data.ledger[alice].balance == 200)
    scenario.verify(gateway.data.allowances[sp.pair(ALICE_BYTES, MARKET_EVM)] == 800)
    market.borrow(20).run(sender=alice, level=1)
    scenario.verify(market.data.totalBorrows == 20)
    scenario.verify(gateway.data.balances[ALICE_BYTES] == 820)
    market.repayBorrow(5).run(sender=alice, level=1)
    scenario.verify(market.data.borrows[alice].principal == 15)
    gateway.fund(owner=BOB_BYTES, amount=100)
    gateway.approve(spender=MARKET_EVM, amount=100).run(sender=bob)
    market.repayBorrowBehalf(borrower=alice, repayAmount=5).run(sender=bob, level=1)
    market.liquidateBorrow(borrower=alice, cTokenCollateral=market.address, repayAmount=1).run(sender=bob, level=1)
    scenario.verify(market.data.totalBorrows == 9)
    market.repayBorrow(100).run(sender=alice, level=1)
    scenario.verify(market.data.totalBorrows == 0)
    market.redeem(10).run(sender=alice, level=1)
    market.redeemUnderlying(10).run(sender=alice, level=1)
    market.addReserves(5).run(sender=alice, level=2)
    market.reduceReserves(2).run(sender=bob, level=2)
    cash(scenario, market, gateway)
    scenario.verify(market.data.totalReserves == 3)
    accountedCash = scenario.compute(market.data.currentCash)
    gateway.fund(owner=MARKET_EVM, amount=7)
    market.accrueInterest().run(sender=alice, level=3)
    scenario.verify(market.data.currentCash == accountedCash)
    market.mint(amount=10, minShares=0).run(sender=alice, level=3, valid=False,
                                            exception="ERC20_MIN_SHARES_REQUIRED")
    market.mint(amount=10, minShares=11).run(sender=alice, level=3, valid=False,
                                             exception="ERC20_MIN_SHARES_NOT_MET")
    market.mint(amount=10, minShares=10).run(sender=alice, level=3)
    market.redeem(10).run(sender=alice, level=3)
    scenario.verify(gateway.data.balances[MARKET_EVM] == market.data.currentCash + 7)
    scenario.verify(market.data.currentCash == accountedCash)
    market.borrow(1).run(sender=alice, level=3, amount=sp.mutez(1),
                         valid=False, exception="ERC20_TEZ")


@sp.add_test(name="erc20_production_comptroller")
def production_comptroller():
    scenario = sp.test_scenario()
    market, gateway, comptroller = setup(scenario, production_comptroller=True)
    alice = sp.address(ALICE)
    bob = sp.address(BOB)
    comptroller.supportMarket(cToken=market.address, name="USDT", priceExp=1).run(sender=bob, level=1)
    comptroller.setMintPaused(cToken=market.address, state=False).run(sender=bob, level=1)
    comptroller.setBorrowPaused(cToken=market.address, state=False).run(sender=bob, level=1)
    comptroller.setRedeemPaused(cToken=market.address, state=False).run(sender=bob, level=1)
    comptroller.setMarketCaps(cToken=market.address, supplyCap=200, borrowCap=50).run(sender=bob, level=1)
    gateway.fund(owner=ALICE_BYTES, amount=1000)
    gateway.approve(spender=MARKET_EVM, amount=1000).run(sender=alice)
    market.accrueInterest().run(sender=alice, level=1)
    market.mint(amount=100, minShares=100).run(sender=alice, level=1)
    market.mint(amount=100, minShares=100).run(sender=alice, level=1)
    market.mint(amount=1, minShares=1).run(sender=alice, level=1, valid=False, exception=REAL_CMPT.EC.CMPT_SUPPLY_CAP_EXCEEDED)
    comptroller.seedPrice(market.address).run(level=1)
    comptroller.seedLiquidity(alice).run(level=1)
    market.borrow(10).run(sender=alice, level=1)
    xtz = CXTZ.EtherlinkCXTZ(comptroller_=comptroller.address, interestRateModel_=market.data.interestRateModel,
                            administrator_=bob, metadata_=sp.big_map(tkey=sp.TString, tvalue=sp.TBytes),
                            token_metadata_={"decimals": sp.bytes("0x36")})
    scenario += xtz
    xtz.accrueInterest().run(level=1)
    collateral = xtz.address
    comptroller.supportMarket(cToken=collateral, name="XTZ", priceExp=1).run(sender=bob, level=1)
    comptroller.seedPrice(collateral).run(level=1)
    for token in [market.address, collateral]:
        comptroller.setLiquidatePaused(cToken=token, state=False).run(sender=bob, level=1)
    comptroller.setSeizeEligibility(cToken=collateral, state=True).run(sender=alice, level=1, valid=False)
    comptroller.setCollateralFactor(cToken=collateral, newCollateralFactor=1).run(
        sender=bob, level=1, valid=False, exception="CMPT_COLLATERAL_NOT_SEIZE_ELIGIBLE")
    comptroller.setSeizeEligibility(cToken=collateral, state=True).run(sender=bob, level=1)
    comptroller.enterMarkets([market.address]).run(sender=alice, level=1)
    market.liquidateBorrow(borrower=alice, cTokenCollateral=market.address, repayAmount=1).run(
        sender=bob, level=1, valid=False)
    market.liquidateBorrow(borrower=alice, cTokenCollateral=collateral, repayAmount=1).run(
        sender=bob, level=1, valid=False)
    comptroller.setCollateralFactor(cToken=collateral, newCollateralFactor=4 * 10 ** 17).run(sender=bob, level=1)
    comptroller.setSeizeEligibility(cToken=collateral, state=False).run(
        sender=bob, level=1, valid=False, exception="CMPT_COLLATERAL_FACTOR_NOT_ZERO")
    comptroller.enterMarkets([collateral]).run(sender=alice, level=1)
    comptroller.setMintPaused(cToken=collateral, state=False).run(sender=bob, level=1)
    comptroller.setMarketCaps(cToken=collateral, supplyCap=100, borrowCap=0).run(sender=bob, level=1)
    xtz.mint(amount=20, minShares=20).run(sender=alice, amount=sp.mutez(20), level=1)
    xtz.accrueInterest().run(sender=bob, amount=sp.mutez(50), level=1)
    scenario.verify(xtz.balance == sp.mutez(70))
    scenario.verify(xtz.data.currentCash == 20)
    xtz.mint(amount=10, minShares=11).run(sender=alice, amount=sp.mutez(10), level=1, valid=False,
                                         exception="XTZ_MIN_SHARES_NOT_MET")
    xtz.mint(amount=10, minShares=10).run(sender=bob, amount=sp.mutez(10), level=1)
    scenario.verify(xtz.data.currentCash == 30)
    gateway.fund(owner=BOB_BYTES, amount=20)
    gateway.approve(spender=MARKET_EVM, amount=20).run(sender=bob)
    market.liquidateBorrow(borrower=alice, cTokenCollateral=collateral, repayAmount=6).run(
        sender=bob, level=1, valid=False, exception="LIQUIDATION_NOT_ALLOWED")
    market.liquidateBorrow(borrower=alice, cTokenCollateral=collateral, repayAmount=5).run(sender=bob, level=1)
    scenario.verify(market.data.borrows[alice].principal == 5)
    scenario.verify(xtz.data.ledger[bob].balance == 15)
    comptroller.setRedeemPaused(cToken=collateral, state=False).run(sender=bob, level=1)
    xtz.redeemUnderlying(5).run(sender=bob, level=1)
    scenario.verify(xtz.data.currentCash == 25)
    scenario.verify(xtz.balance == sp.mutez(75))
    market.repayBorrow(5).run(sender=alice, level=1)
    market.redeem(10).run(sender=alice, level=1)
    gateway.setMode(1)
    market.redeem(1).run(sender=alice, level=1, valid=False)
    scenario.verify(market.data.totalSupply == 190)
    scenario.verify(market.data.totalBorrows == 0)
    cash(scenario, market, gateway)


@sp.add_test(name="erc20_failed_transfers_are_atomic")
def failures():
    scenario = sp.test_scenario()
    market, gateway, comptroller = setup(scenario)
    alice = sp.address(ALICE)
    gateway.fund(owner=ALICE_BYTES, amount=1000)
    gateway.approve(spender=MARKET_EVM, amount=1000).run(sender=alice)
    market.accrueInterest().run(sender=alice, level=1)
    market.mint(amount=200, minShares=200).run(sender=alice, level=1)
    market.borrow(20).run(sender=alice, level=1)
    for mode, error in [
        (1, "ERC20_TRANSFER_FAILED"), (2, "MOCK_EVM_REVERT"),
        (3, "ERC20_TRANSFER_FAILED"), (4, "ERC20_MISSING_CALLBACK"),
        (5, "ERC20_DUPLICATE_CALLBACK"), (6, "ERC20_INEXACT_TRANSFER"),
        (7, "ERC20_BUSY"), (8, "ERC20_BUSY"),
        (9, "ERC20_INEXACT_TRANSFER"), (10, "ERC20_TRANSFER_FAILED"),
    ]:
        gateway.setMode(mode)
        market.mint(amount=10, minShares=10).run(sender=alice, level=1, valid=False, exception=error)
        market.borrow(1).run(sender=alice, level=1, valid=False, exception=error)
        market.repayBorrow(1).run(sender=alice, level=1, valid=False, exception=error)
        market.redeem(1).run(sender=alice, level=1, valid=False, exception=error)
        scenario.verify(market.data.totalSupply == 200)
        scenario.verify(market.data.totalBorrows == 20)
        scenario.verify(market.data.borrows[alice].principal == 20)
        scenario.verify(market.data.ledger[alice].balance == 200)
        scenario.verify(gateway.data.balances[ALICE_BYTES] == 820)
        scenario.verify(gateway.data.allowances[sp.pair(ALICE_BYTES, MARKET_EVM)] == 800)
        cash(scenario, market, gateway)
    gateway.setMode(0)
    market.mint(amount=10000, minShares=10000).run(sender=alice, level=1, valid=False, exception="ERC20_INSUFFICIENT_BALANCE")
    market.receiveErc20Result(CERC20.TRUE_WORD).run(
        sender=alice, valid=False, exception="ERC20_INVALID_CALLBACK_SENDER")
    market.receiveErc20Result(CERC20.TRUE_WORD).run(
        sender=gateway.address, valid=False, exception="ERC20_NO_PENDING_TRANSFER")
    market.finishErc20Transfer().run(sender=alice, valid=False, exception="ERC20_NOT_INTERNAL")
    market.executeErc20Transfer().run(sender=alice, valid=False, exception="ERC20_NOT_INTERNAL")
    comptroller.setMintAllowed(False)
    market.mint(amount=1, minShares=1).run(sender=alice, level=1, valid=False)
    cash(scenario, market, gateway)


@sp.add_test(name="erc20_aliases_are_kernel_bound")
def aliases():
    scenario = sp.test_scenario()
    market, gateway, comptroller = setup(scenario)
    alice = sp.address(ALICE)
    # Permissionless registration cannot supply a different EVM owner or spender.
    market.registerAlias(BOB).run(sender=alice)
    scenario.verify(market.data.evmAliases[sp.address(BOB)] == BOB_BYTES)
    market.registerAlias("not-an-address").run(sender=alice, valid=False)
    market.registerAlias(ALICE_EVM).run(sender=alice, valid=False)
    for mode in [1, 2]:
        gateway.setOriginMode(mode)
        market.registerAlias(ALICE).run(sender=alice, valid=False)
        scenario.verify(market.data.evmAliases[alice] == ALICE_BYTES)
    gateway.setOriginMode(0)
    for alias in ["0x" + "00" * 20, "0x1234", "0x" + "gg" * 20]:
        gateway.setAlias(text=ALICE, alias=alias)
        market.registerAlias(ALICE).run(sender=alice, valid=False)
        scenario.verify(market.data.evmAliases[alice] == ALICE_BYTES)


class HelperConsumer(sp.Contract):
    def __init__(self, helper):
        self.init(helper=helper)

    @sp.entry_point
    def verifyEncoding(self, params):
        sp.set_type(params, sp.TRecord(amount=sp.TNat, expected=sp.TBytes))
        encoded = sp.view("transferArguments", self.data.helper,
                          sp.record(owner=ALICE_BYTES, recipient=MARKET_EVM,
                                    amount=params.amount, incoming=True),
                          t=sp.TBytes).open_some()
        sp.verify(encoded == params.expected, "ABI_ENCODING_MISMATCH")

    @sp.entry_point
    def verifyBalance(self, expected):
        sp.set_type(expected, sp.TNat)
        balance = sp.view("balanceOf", self.data.helper,
                          sp.record(owner=ALICE_BYTES, token=TOKEN),
                          t=sp.TNat).open_some()
        sp.verify(balance == expected, "ABI_DECODING_MISMATCH")


@sp.add_test(name="erc20_abi_boundaries")
def abi_boundaries():
    scenario = sp.test_scenario()
    gateway = NAC.NacERC20Mock(TOKEN)
    scenario += gateway
    helper = TestHelper(gateway.address)
    scenario += helper
    consumer = HelperConsumer(helper.address)
    scenario += consumer
    previous = 0
    for amount in [0, 1, 255, 256, 2 ** 64 + 1, 2 ** 255, 2 ** 256 - 1]:
        expected = "0x" + "00" * 12 + "11" * 20 + "00" * 12 + "33" * 20 + amount.to_bytes(32, "big").hex()
        consumer.verifyEncoding(amount=amount, expected=sp.bytes(expected))
        gateway.fund(owner=ALICE_BYTES, amount=amount - previous)
        consumer.verifyBalance(amount)
        previous = amount
    consumer.verifyEncoding(amount=2 ** 256, expected=sp.bytes("0x")).run(valid=False)
