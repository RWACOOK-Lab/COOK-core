// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IPoolManager } from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import { StateLibrary } from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import { TickMath } from "@uniswap/v4-core/src/libraries/TickMath.sol";
import { Pool } from "@uniswap/v4-core/src/libraries/Pool.sol";
import { SqrtPriceMath } from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";
import { Actions } from "v4-periphery/src/libraries/Actions.sol";
import { Currency } from "@uniswap/v4-core/src/types/Currency.sol";
import { PoolId } from "@uniswap/v4-core/src/types/PoolId.sol";
import { MockSPCX } from "../../src/mocks/MockSPCX.sol";
import { CookV1Factory } from "../../src/v1/CookV1Factory.sol";
import { CookV1Token } from "../../src/v1/CookV1Token.sol";
import { CookV1Vault } from "../../src/v1/CookV1Vault.sol";
import { LaunchMath } from "../../src/v1/LaunchMath.sol";
import { CookV1Policy } from "../../src/v1/CookV1Policy.sol";
import { V1Fixture } from "./V1Fixture.sol";

contract TippingStock is MockSPCX {
    CookV1Token private tipAsset;
    address private vault;

    constructor() MockSPCX("Tipping Stock", "TIP", 18) { }

    function enableTip(CookV1Token asset, address recipient) external {
        tipAsset = asset;
        vault = recipient;
    }

    function transfer(address to, uint256 amount) public override returns (bool) {
        if (msg.sender == vault) tipAsset.transfer(vault, 23);
        return super.transfer(to, amount);
    }
}

contract BuybackBatch {
    function execute(
        CookV1Vault vault,
        CookV1Policy.BuybackPermit calldata first,
        CookV1Policy.BuybackPermit calldata second,
        bytes calldata sig1,
        bytes calldata sig2
    ) external returns (CookV1Vault.SkipReason reason, uint256 burned) {
        (CookV1Vault.SkipReason result, uint256 out) = vault.executeBuyback(first, sig1);
        require(result == CookV1Vault.SkipReason.None && out != 0, "first buyback failed");
        (reason, burned) = vault.executeBuyback(second, sig2);
    }
}

contract ExecutionTest is V1Fixture {
    using StateLibrary for IPoolManager;

    CookV1Vault internal vault;
    CookV1Token internal meme;
    LaunchMath.PoolPreview[] internal projects;
    uint256 internal created;

    function setUp() public override {
        super.setUp();
        vm.warp(100 days);
        created = block.timestamp;
        vault = factory.vault();
    }

    function test_ethersTypedDataVectorsRecoverInSolidity() external {
        vm.chainId(31_337);
        address verifying = address(0x100);
        PoolId id = PoolId.wrap(0xbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbc);
        CookV1Policy.BuybackPermit memory b = CookV1Policy.BuybackPermit(
            id, address(0x101), address(0x102), 12345, 1000, 500, 8_640_000, 8_640_060, 0, 1
        );
        CookV1Policy.CompoundPermit memory c = CookV1Policy.CompoundPermit(
            id, 827, 1200, 400, 8, (1 << 96) - 123, (1 << 96) + 123, 8_640_060, 0, 1
        );
        assertEq(
            policy.getBuybackDigest(verifying, b),
            0x5c0b752dea466a00aff5181f675f838e823580845cb560272b9ccce8e957295f
        );
        assertEq(
            policy.getCompoundDigest(verifying, c),
            0x11aeb6eabe645cb11b3c1fec234dfb424ad0953066435fded60503b96b5fd832
        );
        vm.prank(verifying);
        policy.verifyBuyback(
            b,
            hex"0469828408a4310f62e9bc53756130539fe42d57bc76ee9a35db5c85daaf22783f3005fbe74f9d003fdfff7de4ca3a6bcad9f8d077f00566f01ff912c06d7c281c"
        );
        vm.prank(verifying);
        policy.verifyCompound(
            c,
            hex"cc192bbb272d5491e80e9390bf7566180159a8106c6e2c54ce7dbed63261cfd73184e808cc653fb92c2ace24d5237f610c8a0f9ae40b1c5592eb56dfd2797d011c"
        );
    }

    function test_exactCompoundMinimumCanFitDespiteRoundedInverse() external view {
        uint160 lower = 4_300_000_000;
        uint160 spot = 4_400_000_000;
        uint160 upper = 5_000_000_000;
        uint128 minimum = 100;
        uint256 needed0 = SqrtPriceMath.getAmount0Delta(spot, upper, minimum, true);
        uint256 needed1 = SqrtPriceMath.getAmount1Delta(lower, spot, minimum, true);
        (uint256 added, uint256 amount0, uint256 amount1) =
            policy.liquidityForCompound(lower, spot, upper, needed0, needed1, 200, minimum);
        assertEq(added, minimum);
        assertEq(amount0, needed0);
        assertEq(amount1, needed1);
    }

    function test_firstCooldownCapExactSpendAndMemeBurn() external {
        _prepare(false);
        _fund(0, 0.01 ether, true);
        (uint256 budget, uint256 cap, uint256 nextAt) = _buybackBounds(projects[0].poolId);
        assertEq(nextAt, created + 21600);
        CookV1Policy.BuybackPermit memory p = _buyback(0, uint128(cap));

        vm.warp(created + 21599);
        (CookV1Vault.SkipReason reason, uint256 burned) = _submitBuyback(p);
        assertEq(uint8(reason), uint8(CookV1Vault.SkipReason.Cooldown));
        assertEq(burned, 0);
        _assertState(p.poolId, 0, 0, 0);
        vm.warp(created + 21600);
        ++p.amountIn;
        bytes memory sig = _sign(policy.getBuybackDigest(address(vault), p), SIGNER_KEY);
        vm.expectRevert(
            abi.encodeWithSelector(CookV1Vault.BuybackCapExceeded.selector, p.amountIn, cap)
        );
        vault.executeBuyback(p, sig);
        --p.amountIn;

        uint256 supply = meme.totalSupply();
        uint256 vaultMeme = meme.balanceOf(address(vault));
        uint256 vaultStock = MockSPCX(p.stock).balanceOf(address(vault));
        uint256 received = vault.feeLedger(p.poolId, p.stock).received;
        address executor = makeAddr("public non holder");
        sig = _sign(policy.getBuybackDigest(address(vault), p), SIGNER_KEY);
        vm.prank(executor);
        (reason, burned) = vault.executeBuyback(p, sig);
        assertEq(uint8(reason), uint8(CookV1Vault.SkipReason.None));
        assertGt(burned, 0);
        assertEq(meme.totalSupply(), supply - burned);
        assertEq(meme.balanceOf(address(vault)), vaultMeme);
        assertEq(MockSPCX(p.stock).balanceOf(address(vault)), vaultStock - cap);
        assertEq(vault.feeLedger(p.poolId, p.stock).buybackAvailable, budget - cap);
        assertEq(vault.feeLedger(p.poolId, p.stock).received, received);
        _assertState(p.poolId, 0, 1, block.timestamp);
        assertEq(MockSPCX(p.stock).allowance(address(vault), address(permit2)), 0);
        vm.expectRevert(CookV1Policy.InvalidPermit.selector);
        vault.executeBuyback(p, sig);
        vault.harvest(_ids(p.poolId));
        assertGt(vault.feeLedger(p.poolId, p.stock).received, received);
    }

    function test_exact1000UnitBuybackBudgetWithZeroDividend() external {
        CookV1Factory.LaunchParams memory params = this.paramsForLaunch(false);
        params.pools[0].stock = HIGH_STOCK;
        params.dividendBps = 0;
        params.devBps = 5000;
        LaunchMath.PoolPreview[] memory result;
        (meme, result) = _launch(factory, params);
        projects.push(result[0]);
        MockSPCX(HIGH_STOCK).mint(address(this), 5001);
        _donate(result[0], address(meme), 0, 5001);
        vault.harvest(_ids(result[0].poolId));
        (uint256 budget, uint256 cap,) = _buybackBounds(result[0].poolId);
        assertEq(budget, 1000);
        assertEq(cap, 100);
        vm.warp(created + 21600);
        CookV1Policy.BuybackPermit memory p = _buyback(0, 101);
        bytes memory sig = _sign(policy.getBuybackDigest(address(vault), p), SIGNER_KEY);
        vm.expectRevert(abi.encodeWithSelector(CookV1Vault.BuybackCapExceeded.selector, 101, 100));
        vault.executeBuyback(p, sig);
        p.amountIn = 100;
        (, uint256 burn) = _submitBuyback(p);
        assertGt(burn, 0);
        (budget,,) = _buybackBounds(result[0].poolId);
        assertEq(budget, 900);
    }

    function test_lpStockSpendCanExceedBuybackCapAfterBuyback() external {
        CookV1Factory.LaunchParams memory params = this.paramsForLaunch(false);
        params.dividendBps = 5999;
        params.buybackBps = 1;
        LaunchMath.PoolPreview[] memory result;
        (meme, result) = _launch(factory, params);
        projects.push(result[0]);
        _firstBuy(meme, result[0], LOW_STOCK);
        _donate(result[0], address(meme), 1000 ether, 1e12);
        vault.harvest(_ids(result[0].poolId));
        vm.warp(created + 21600);
        (, uint256 cap,) = _buybackBounds(result[0].poolId);
        (, uint256 burn) = _submitBuyback(_buyback(0, uint128(cap)));
        assertGt(burn, 0);
        (, cap,) = _buybackBounds(result[0].poolId);
        uint256 beforeStock = MockSPCX(LOW_STOCK).balanceOf(address(vault));
        CookV1Policy.CompoundPermit memory p = _compound(0);
        bytes memory signature = _sign(policy.getCompoundDigest(address(vault), p), SIGNER_KEY);
        (, uint128 added) = vault.compound(p, signature);
        assertGt(added, 0);
        assertGt(beforeStock - MockSPCX(LOW_STOCK).balanceOf(address(vault)), cap);
        _assertState(result[0].poolId, 1, 1, block.timestamp);
    }

    function test_secondPoolSkipsWithinOneTransactionAndCompoundRemainsIndependent() external {
        _prepare(true);
        _fund(0, 0.01 ether, true);
        _fund(1, 0.01 ether, true);
        vm.warp(created + 21600);
        CookV1Policy.BuybackPermit memory a = _buyback(0, 1000);
        CookV1Policy.BuybackPermit memory b = _buyback(1, 2000);
        uint256 bBudget = vault.feeLedger(b.poolId, b.stock).buybackAvailable;
        BuybackBatch batch = new BuybackBatch();
        (CookV1Vault.SkipReason reason, uint256 burned) = batch.execute(
            vault,
            a,
            b,
            _sign(policy.getBuybackDigest(address(vault), a), SIGNER_KEY),
            _sign(policy.getBuybackDigest(address(vault), b), SIGNER_KEY)
        );
        assertEq(uint8(reason), uint8(CookV1Vault.SkipReason.AlreadyBoughtBack));
        assertEq(burned, 0);
        assertEq(vault.feeLedger(b.poolId, b.stock).buybackAvailable, bBudget);
        _assertState(a.poolId, 0, 1, block.timestamp);
        _assertState(b.poolId, 0, 0, 0);
        CookV1Policy.CompoundPermit memory p = _compound(0);
        (reason,) =
            vault.compound(p, _sign(policy.getCompoundDigest(address(vault), p), SIGNER_KEY));
        assertEq(uint8(reason), uint8(CookV1Vault.SkipReason.None));
        _assertState(a.poolId, 1, 1, block.timestamp);
    }

    function test_minimumBudgetSkipAndSignedAmountSurvivesBudgetIncrease() external {
        _prepare(false);
        vm.warp(created + 21600);
        CookV1Policy.BuybackPermit memory p = _buyback(0, 1234567);
        bytes memory sig = _sign(policy.getBuybackDigest(address(vault), p), SIGNER_KEY);
        MockSPCX(p.stock).transfer(address(vault), 123e12);
        (CookV1Vault.SkipReason reason,) = vault.executeBuyback(p, sig);
        assertEq(uint8(reason), uint8(CookV1Vault.SkipReason.BelowMinimum));
        _assertState(p.poolId, 0, 0, 0);
        _fund(0, 0.01 ether, true);
        uint256 budget = vault.feeLedger(p.poolId, p.stock).buybackAvailable;
        (reason,) = vault.executeBuyback(p, sig);
        assertEq(uint8(reason), uint8(CookV1Vault.SkipReason.None));
        assertEq(vault.feeLedger(p.poolId, p.stock).buybackAvailable, budget - p.amountIn);
    }

    function test_partialSwapAndOverflowedMinOutRollBack() external {
        _prepare(false);
        MockSPCX(LOW_STOCK).mint(address(this), 100_000_000 ether);
        _fund(0, 100_000_000 ether, true);
        vm.warp(created + 21600);
        (, uint256 cap,) = _buybackBounds(projects[0].poolId);
        CookV1Policy.BuybackPermit memory p = _buyback(0, uint128(cap));
        bytes memory sig = _sign(policy.getBuybackDigest(address(vault), p), SIGNER_KEY);
        uint256 supply = meme.totalSupply();
        uint256 balance = MockSPCX(LOW_STOCK).balanceOf(address(vault));
        (uint160 price,,,) = manager.getSlot0(p.poolId);
        vm.expectRevert(abi.encodeWithSelector(CookV1Vault.SettlementMismatch.selector, p.poolId));
        vault.executeBuyback(p, sig);
        p.amountIn = 100_000;
        p.minMemeOut = type(uint128).max;
        sig = _sign(policy.getBuybackDigest(address(vault), p), SIGNER_KEY);
        vm.expectRevert(abi.encodeWithSelector(CookV1Vault.SettlementMismatch.selector, p.poolId));
        vault.executeBuyback(p, sig);
        (uint160 afterPrice,,,) = manager.getSlot0(p.poolId);
        assertEq(price, afterPrice);
        assertEq(meme.totalSupply(), supply);
        assertEq(MockSPCX(LOW_STOCK).balanceOf(address(vault)), balance);
        (, uint256 capAfter,) = _buybackBounds(p.poolId);
        assertEq(capAfter, cap);
        _assertState(p.poolId, 0, 0, 0);
    }

    function test_buybackBurnFailureRevertsSwapAndBudget() external {
        _prepare(false);
        _fund(0, 0.01 ether, true);
        vm.warp(created + 21600);
        CookV1Policy.BuybackPermit memory p = _buyback(0, 100_000);
        bytes memory sig = _sign(policy.getBuybackDigest(address(vault), p), SIGNER_KEY);
        (uint256 beforeBudget,,) = _buybackBounds(p.poolId);
        uint256 supply = meme.totalSupply();
        uint256 stock = MockSPCX(p.stock).balanceOf(address(vault));
        vm.mockCallRevert(
            address(meme),
            abi.encodeWithSelector(CookV1Token.burnFromVault.selector),
            abi.encodeWithSignature("Error(string)", "burn failure")
        );
        vm.expectRevert(bytes("burn failure"));
        vault.executeBuyback(p, sig);
        (uint256 afterBudget,,) = _buybackBounds(p.poolId);
        assertEq(beforeBudget, afterBudget);
        assertEq(meme.totalSupply(), supply);
        assertEq(MockSPCX(p.stock).balanceOf(address(vault)), stock);
        _assertState(p.poolId, 0, 0, 0);
    }

    function test_buybackLeavesConcurrentDirectMemeTransferUnassigned() external {
        TippingStock stock = new TippingStock();
        CookV1Factory.LaunchParams memory params = this.paramsForLaunch(false);
        params.pools[0].stock = address(stock);
        LaunchMath.PoolPreview[] memory result;
        (meme, result) = _launch(factory, params);
        projects.push(result[0]);
        _firstBuy(meme, result[0], address(stock));
        _fund(0, 0.01 ether, true);
        meme.transfer(address(stock), 23);
        stock.enableTip(meme, address(vault));
        vm.warp(created + 21600);
        uint256 beforeSupply = meme.totalSupply();
        uint256 beforeVault = meme.balanceOf(address(vault));
        (, uint256 burned) = _submitBuyback(_buyback(0, 100_000));
        assertGt(burned, 0);
        assertEq(meme.totalSupply(), beforeSupply - burned);
        assertEq(meme.balanceOf(address(vault)), beforeVault + 23);
    }

    function test_unlockRequiresManagerAndActiveBuyback() external {
        vm.expectRevert(CookV1Vault.Unauthorized.selector);
        vault.unlockCallback("");
        vm.prank(address(manager));
        vm.expectRevert(CookV1Vault.Unauthorized.selector);
        vault.unlockCallback("");
    }

    function test_compoundSameHarvestAndThenOnlyOriginalNftIncreases() external {
        _prepare(false);
        _fund(0, 0.01 ether, false);
        CookV1Policy.CompoundPermit memory p = _compound(0);
        uint128 original = lpm.getPositionLiquidity(p.tokenId);
        address asset0 = Currency.unwrap(projects[0].key.currency0);
        address asset1 = Currency.unwrap(projects[0].key.currency1);
        assertEq(vault.feeLedger(p.poolId, asset0).lpAvailable, 0);
        assertEq(vault.feeLedger(p.poolId, asset1).lpAvailable, 0);
        bytes memory sig = _sign(policy.getCompoundDigest(address(vault), p), SIGNER_KEY);
        (CookV1Vault.SkipReason reason, uint128 added) = vault.compound(p, sig);
        assertEq(uint8(reason), uint8(CookV1Vault.SkipReason.None));
        assertGt(added, 0);
        assertEq(lpm.getPositionLiquidity(p.tokenId), original + added);
        assertEq(lpm.ownerOf(p.tokenId), address(vault));
        assertEq(vault.getPool(p.poolId).tokenId, p.tokenId);
        _assertState(p.poolId, 1, 0, 0);
        vm.expectRevert(CookV1Policy.InvalidPermit.selector);
        vault.compound(p, sig);
    }

    function test_compoundSkipKeepsHarvestAndSamePermitCanRetry() external {
        _prepare(false);
        _donate(projects[0], address(meme), 0, 1e14);
        CookV1Policy.CompoundPermit memory p = _compound(0);
        bytes memory sig = _sign(policy.getCompoundDigest(address(vault), p), SIGNER_KEY);
        uint128 original = lpm.getPositionLiquidity(p.tokenId);
        (CookV1Vault.SkipReason reason, uint128 added) = vault.compound(p, sig);
        assertEq(uint8(reason), uint8(CookV1Vault.SkipReason.BelowMinimum));
        assertEq(added, 0);
        assertEq(lpm.getPositionLiquidity(p.tokenId), original);
        assertGt(vault.feeLedger(p.poolId, LOW_STOCK).received, 0);
        _assertState(p.poolId, 0, 0, 0);
        _fund(0, 0.01 ether, false);
        (reason, added) = vault.compound(p, sig);
        assertEq(uint8(reason), uint8(CookV1Vault.SkipReason.None));
        assertGt(added, 0);
    }

    function test_compoundAtLaunchBoundaryDoesNotTouchLedgersOrNonce() external {
        CookV1Factory.LaunchParams memory p = this.paramsForLaunch(false);
        p.pools[0].stock = HIGH_STOCK;
        LaunchMath.PoolPreview[] memory result;
        (meme, result) = _launch(factory, p);
        projects.push(result[0]);
        CookV1Policy.CompoundPermit memory quote = _compound(0);
        bytes memory sig = _sign(policy.getCompoundDigest(address(vault), quote), SIGNER_KEY);
        (CookV1Vault.SkipReason reason, uint128 added) = vault.compound(quote, sig);
        assertEq(uint8(reason), uint8(CookV1Vault.SkipReason.InactiveRange));
        assertEq(added, 0);
        _assertState(quote.poolId, 0, 0, 0);
        assertEq(vault.totalLiability(HIGH_STOCK), 0);
    }

    function test_externalTickCapacityPreventsCompoundAndAllowsHarvest() external {
        _prepare(false);
        LaunchMath.PoolPreview memory range = projects[0];
        int24 lower = range.tickUpper;
        int24 upper = lower + range.key.tickSpacing;
        uint128 liquidity =
            Pool.tickSpacingToMaxLiquidityPerTick(range.key.tickSpacing) - range.liquidity;
        uint128 amount = uint128(
            SqrtPriceMath.getAmount0Delta(
                TickMath.getSqrtPriceAtTick(lower),
                TickMath.getSqrtPriceAtTick(upper),
                liquidity,
                true
            )
        );
        MockSPCX(LOW_STOCK).mint(address(this), amount);
        MockSPCX(LOW_STOCK).approve(address(permit2), amount);
        permit2.approve(LOW_STOCK, address(lpm), amount, 0);
        bytes[] memory params = new bytes[](2);
        params[0] = abi.encode(
            range.key, lower, upper, liquidity, amount, uint128(0), address(this), bytes("")
        );
        params[1] = abi.encode(range.key.currency0, range.key.currency1);
        lpm.modifyLiquidities(
            abi.encode(
                abi.encodePacked(uint8(Actions.MINT_POSITION), uint8(Actions.SETTLE_PAIR)), params
            ),
            block.timestamp
        );
        assertEq(
            policy.remainingCapacity(
                manager, range.poolId, range.tickLower, range.tickUpper, range.key.tickSpacing
            ),
            0
        );

        _fund(0, 0.01 ether, false);
        CookV1Policy.CompoundPermit memory quote = _compound(0);
        bytes memory sig = _sign(policy.getCompoundDigest(address(vault), quote), SIGNER_KEY);
        (CookV1Vault.SkipReason reason, uint128 added) = vault.compound(quote, sig);
        assertEq(uint8(reason), uint8(CookV1Vault.SkipReason.TickCapacity));
        assertEq(added, 0);
        assertEq(lpm.getPositionLiquidity(quote.tokenId), range.liquidity);
        assertGt(vault.feeLedger(quote.poolId, LOW_STOCK).received, 0);
        _assertState(quote.poolId, 0, 0, 0);
        vault.harvest(_ids(quote.poolId));
    }

    function test_compoundRealIncreaseFailureRevertsHarvestThenRecovers() external {
        _prepare(false);
        _fund(0, 0.01 ether, false);
        CookV1Policy.CompoundPermit memory p = _compound(0);
        bytes memory sig = _sign(policy.getCompoundDigest(address(vault), p), SIGNER_KEY);
        uint256 supply = meme.totalSupply();
        uint128 original = lpm.getPositionLiquidity(p.tokenId);
        vm.mockCallRevert(
            LOW_STOCK,
            abi.encodeWithSignature(
                "transferFrom(address,address,uint256)",
                address(vault),
                address(manager),
                uint256(1)
            ),
            hex"deadbeef"
        );
        // Match all amounts paid by the vault; the donor and ordinary swaps use a different payer.
        vm.mockCallRevert(
            LOW_STOCK,
            abi.encodeWithSelector(
                MockSPCX.transferFrom.selector, address(vault), address(manager)
            ),
            hex"deadbeef"
        );
        vm.expectRevert();
        vault.compound(p, sig);
        assertEq(lpm.getPositionLiquidity(p.tokenId), original);
        assertEq(meme.totalSupply(), supply);
        assertEq(vault.totalLiability(LOW_STOCK), 0);
        _assertState(p.poolId, 0, 0, 0);
        vm.clearMockedCalls();
        (, uint128 added) = vault.compound(p, sig);
        assertGt(added, 0);
    }

    function test_policyRotationAndIndependentRevocationApplyToBothTypes() external {
        _prepare(false);
        _fund(0, 0.01 ether, true);
        vm.warp(created + 21600);
        CookV1Policy.BuybackPermit memory b = _buyback(0, 12_345);
        CookV1Policy.CompoundPermit memory c = _compound(0);
        bytes memory b1 = _sign(policy.getBuybackDigest(address(vault), b), SIGNER_KEY);
        bytes memory c1 = _sign(policy.getCompoundDigest(address(vault), c), SIGNER_KEY);
        address newSigner = vm.addr(SIGNER_KEY + 1);
        vm.prank(DEV);
        vm.expectRevert(CookV1Policy.UnauthorizedQuoteManager.selector);
        policy.setQuoteSigner(newSigner);
        vm.prank(DEV);
        vm.expectRevert(CookV1Policy.UnauthorizedQuoteManager.selector);
        policy.revokeQuotePermits();
        policy.setQuoteSigner(newSigner);
        assertEq(policy.policyVersion(), 2);
        vm.expectRevert(CookV1Policy.InvalidPermit.selector);
        vault.executeBuyback(b, b1);
        vm.expectRevert(CookV1Policy.InvalidPermit.selector);
        vault.compound(c, c1);

        b.policyVersion = 2;
        c.policyVersion = 2;
        bytes memory b2 = _sign(policy.getBuybackDigest(address(vault), b), SIGNER_KEY + 1);
        bytes memory c2 = _sign(policy.getCompoundDigest(address(vault), c), SIGNER_KEY + 1);
        policy.revokeQuotePermits();
        assertEq(policy.policyVersion(), 3);
        assertEq(policy.quoteSigner(), newSigner);
        vm.expectRevert(CookV1Policy.InvalidPermit.selector);
        vault.executeBuyback(b, b2);
        vm.expectRevert(CookV1Policy.InvalidPermit.selector);
        vault.compound(c, c2);

        policy.setQuoteSigner(vm.addr(SIGNER_KEY));
        assertEq(policy.policyVersion(), 4);
        b.policyVersion = 1;
        c.policyVersion = 1;
        vm.expectRevert(CookV1Policy.InvalidPermit.selector);
        vault.executeBuyback(b, b1);
        vm.expectRevert(CookV1Policy.InvalidPermit.selector);
        vault.compound(c, c1);
        b.policyVersion = 4;
        c.policyVersion = 4;
        (, uint256 burned) = _submitBuyback(b);
        assertGt(burned, 0);
        (, uint128 added) =
            vault.compound(c, _sign(policy.getCompoundDigest(address(vault), c), SIGNER_KEY));
        assertGt(added, 0);
    }

    function test_signedFieldsAndChainAreBoundAndCompoundPriceCheckedBeforeHarvest() external {
        _prepare(false);
        _fund(0, 0.01 ether, false);
        vm.warp(created + 21600);
        CookV1Policy.BuybackPermit memory b = _buyback(0, 12_345);
        bytes memory sig = _sign(policy.getBuybackDigest(address(vault), b), SIGNER_KEY);
        ++b.minMemeOut;
        vm.expectRevert(CookV1Policy.InvalidPermit.selector);
        vault.executeBuyback(b, sig);
        --b.minMemeOut;
        uint256 chain = block.chainid;
        vm.chainId(chain + 1);
        vm.expectRevert(CookV1Policy.InvalidPermit.selector);
        vault.executeBuyback(b, sig);
        vm.chainId(chain);
        CookV1Policy.CompoundPermit memory c = _compound(0);
        vm.expectRevert();
        vault.compound(c, "");
        (uint160 sqrtPrice,,,) = manager.getSlot0(c.poolId);
        c.minSqrtPriceX96 = sqrtPrice + 1;
        sig = _sign(policy.getCompoundDigest(address(vault), c), SIGNER_KEY);
        vm.expectRevert(abi.encodeWithSelector(CookV1Vault.PriceOutsidePermit.selector, sqrtPrice));
        vault.compound(c, sig);
        assertEq(vault.totalLiability(LOW_STOCK), 0);
        vm.warp(uint256(c.deadline) + 1);
        vm.expectRevert(CookV1Policy.InvalidPermit.selector);
        vault.compound(c, sig);
        _assertState(c.poolId, 0, 0, 0);
    }

    function test_buybackBindsTargetAmountAndTimeAndRejectsMissingMinOut() external {
        _prepare(true);
        _fund(0, 0.01 ether, true);
        _fund(1, 0.01 ether, true);
        vm.warp(created + 21600);
        CookV1Policy.BuybackPermit memory p = _buyback(0, 12_345);
        bytes memory signature = _sign(policy.getBuybackDigest(address(vault), p), SIGNER_KEY);
        CookV1Policy.BuybackPermit memory other = _buyback(1, p.amountIn);
        vm.expectRevert(CookV1Policy.InvalidPermit.selector);
        vault.executeBuyback(other, signature);
        ++p.amountIn;
        vm.expectRevert(CookV1Policy.InvalidPermit.selector);
        vault.executeBuyback(p, signature);
        --p.amountIn;
        ++p.deadline;
        vm.expectRevert(CookV1Policy.InvalidPermit.selector);
        vault.executeBuyback(p, signature);
        --p.deadline;
        bytes memory wrongDomain = _sign(policy.getBuybackDigest(address(factory), p), SIGNER_KEY);
        vm.expectRevert(CookV1Policy.InvalidPermit.selector);
        vault.executeBuyback(p, wrongDomain);

        uint128 beforeMin = p.minMemeOut;
        p.minMemeOut = 0;
        signature = _sign(policy.getBuybackDigest(address(vault), p), SIGNER_KEY);
        vm.expectRevert(CookV1Policy.InvalidPermit.selector);
        vault.executeBuyback(p, signature);
        p.minMemeOut = beforeMin;
        signature = _sign(policy.getBuybackDigest(address(vault), p), SIGNER_KEY);
        vm.warp(uint256(p.deadline) + 1);
        vm.expectRevert(CookV1Policy.InvalidPermit.selector);
        vault.executeBuyback(p, signature);
        _assertState(p.poolId, 0, 0, 0);
    }

    function _prepare(bool dual) private {
        CookV1Factory.LaunchParams memory p = this.paramsForLaunch(dual);
        LaunchMath.PoolPreview[] memory result;
        (meme, result) = _launch(factory, p);
        for (uint256 i; i < result.length; ++i) {
            projects.push(result[i]);
            _firstBuy(meme, result[i], p.pools[i].stock);
        }
    }

    function _fund(uint256 i, uint256 stockAmount, bool collect) private {
        _donate(projects[i], address(meme), 1 ether, stockAmount);
        if (collect) vault.harvest(_ids(projects[i].poolId));
    }

    function _buybackBounds(PoolId poolId)
        private
        view
        returns (uint256 budget, uint256 cap, uint256 nextAt)
    {
        CookV1Vault.LaunchPool memory position = vault.getPool(poolId);
        budget = vault.feeLedger(poolId, position.stock).buybackAvailable;
        cap = budget / 10;
        (,, uint256 last) = vault.poolExecution(poolId);
        nextAt = (last == 0 ? position.createdAt : last) + 6 hours;
    }

    function _buyback(uint256 i, uint128 amountIn)
        private
        view
        returns (CookV1Policy.BuybackPermit memory)
    {
        PoolId id = projects[i].poolId;
        return CookV1Policy.BuybackPermit(
            id,
            address(meme),
            vault.getPool(id).stock,
            amountIn,
            1,
            1,
            uint64(created),
            uint64(created + 2 days),
            0,
            policy.policyVersion()
        );
    }

    function _compound(uint256 i) private view returns (CookV1Policy.CompoundPermit memory) {
        PoolId id = projects[i].poolId;
        return CookV1Policy.CompoundPermit(
            id,
            vault.getPool(id).tokenId,
            type(uint128).max,
            type(uint128).max,
            1,
            TickMath.MIN_SQRT_PRICE,
            TickMath.MAX_SQRT_PRICE - 1,
            uint64(created + 2 days),
            0,
            policy.policyVersion()
        );
    }

    function _submitBuyback(CookV1Policy.BuybackPermit memory p)
        private
        returns (CookV1Vault.SkipReason, uint256)
    {
        return vault.executeBuyback(
            p, _sign(policy.getBuybackDigest(address(vault), p), SIGNER_KEY)
        );
    }

    function _sign(bytes32 digest, uint256 key) private pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function _assertState(
        PoolId id,
        uint256 compoundNonce,
        uint256 buybackNonce,
        uint256 lastBuyback
    ) private view {
        (uint256 a, uint256 b, uint256 c) = vault.poolExecution(id);
        assertEq(a, compoundNonce);
        assertEq(b, buybackNonce);
        assertEq(c, lastBuyback);
    }
}
