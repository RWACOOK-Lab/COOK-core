// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IERC20 } from "forge-std/interfaces/IERC20.sol";
import { IERC721 } from "forge-std/interfaces/IERC721.sol";
import { Vm } from "forge-std/Vm.sol";
import { IAllowanceTransfer } from "permit2/src/interfaces/IAllowanceTransfer.sol";
import { IPoolManager as CorePoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { LiquidityAmounts } from "v4-core/test/utils/LiquidityAmounts.sol";
import { TickMath } from "v4-core/src/libraries/TickMath.sol";
import { FullMath } from "v4-core/src/libraries/FullMath.sol";
import { IHooks } from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import { IPoolManager } from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import { StateLibrary } from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import { Currency } from "@uniswap/v4-core/src/types/Currency.sol";
import { PoolId } from "@uniswap/v4-core/src/types/PoolId.sol";
import { PoolKey } from "@uniswap/v4-core/src/types/PoolKey.sol";
import { PosmTestSetup } from "v4-periphery/test/shared/PosmTestSetup.sol";
import { PositionConfig } from "v4-periphery/test/shared/PositionConfig.sol";
import { PositionManager } from "v4-periphery/src/PositionManager.sol";
import { PositionDescriptor } from "v4-periphery/src/PositionDescriptor.sol";
import { CookCore } from "../../src/CookCore.sol";
import { CookFactory } from "../../src/CookFactory.sol";
import { CookSwapExecutor } from "../../src/CookSwapExecutor.sol";
import { CookToken } from "../../src/CookToken.sol";
import { ICookCore } from "../../src/interfaces/ICookCore.sol";
import { ICookFactory } from "../../src/interfaces/ICookFactory.sol";
import { MockAssetRegistry } from "../../src/mocks/MockAssetRegistry.sol";
import { MockSPCX } from "../../src/mocks/MockSPCX.sol";

contract CookLpRewardsTest is PosmTestSetup {
    using StateLibrary for IPoolManager;

    uint40 internal constant START = 7_200;
    address internal constant HOOK_ADDRESS = address(0x2fcc);
    address internal constant PLATFORM = address(0xCAFE);
    address internal constant CREATOR = address(0xC0FFEE);
    address internal constant DEV = address(0xD00D);
    address internal constant ALICE = address(0xA11CE);
    address internal constant BOB = address(0xB0B);
    uint256 internal constant ISSUANCE_FEE = 0.01 ether;
    bytes32 internal constant FACTORY_SALT = keccak256("COOK_FACTORY_I07");
    bytes32 internal constant SWAP_TOPIC =
        keccak256("Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)");
    uint256 internal constant Q128 = 1 << 128;

    struct RangeFeeContext {
        int24 firstLower;
        int24 firstUpper;
        int24 secondLower;
        int24 secondUpper;
        int24 startingTick;
        uint128 firstLiquidity;
        uint128 secondLiquidity;
        uint128 startingActiveLiquidity;
        uint256 lpAllocation;
        bool memeIsToken0;
    }

    struct RecordedSegment {
        uint256 pairedNotional;
        uint128 activeLiquidity;
        int24 startingTick;
    }

    MockAssetRegistry internal registry;
    MockSPCX internal paired;
    CookCore internal core;
    CookFactory internal factory;
    CookToken internal token;
    PoolKey internal cookKey;

    function setUp() public {
        vm.warp(START);
        _deadline = type(uint256).max;
        deployFreshManagerAndRouters();
        registry = new MockAssetRegistry();
        paired = new MockSPCX("Mock SPCX", "mSPCX", 18);
        registry.setRegistered(address(paired), true);
        (core, factory) = _deploySystem();
        vm.deal(CREATOR, 1 ether);
        token = _createMarket();
        cookKey = _poolKey();

        deployPosm(manager);
        paired.mint(ALICE, 1_000 ether);
        paired.mint(BOB, 1_000 ether);
        _approveCoreAndPosm(ALICE);
        _approveCoreAndPosm(BOB);
        vm.warp(START + 1);
        _buy(ALICE, 20 ether);
        _buy(BOB, 20 ether);
    }

    function test_newPositionsCannotTakeOldRewardsAndNftTransferCarriesNativeFees() external {
        vm.warp(START + 5_400);

        PoolKey memory key_ = cookKey;
        PositionConfig memory full = PositionConfig({
            poolKey: key_,
            tickLower: TickMath.minUsableTick(60),
            tickUpper: TickMath.maxUsableTick(60)
        });
        PositionConfig memory selected = _activeRange(600);
        PositionConfig memory inactive = _inactiveRangeBelowPrice();
        uint256 fullId = lpm.nextTokenId();
        uint128 fullLiquidity = _liquidityFor(ALICE, full);
        vm.prank(ALICE);
        mint(full, fullLiquidity, ALICE, bytes(""));
        uint256 selectedId = lpm.nextTokenId();
        uint128 selectedLiquidity = _liquidityFor(BOB, selected);
        vm.prank(BOB);
        mint(selected, selectedLiquidity, BOB, bytes(""));
        uint256 inactiveId = lpm.nextTokenId();
        uint128 inactiveLiquidity = _liquidityFor(ALICE, inactive);
        vm.prank(ALICE);
        mint(inactive, inactiveLiquidity, ALICE, bytes(""));

        uint256 aliceBeforeImmediate = paired.balanceOf(ALICE);
        vm.prank(ALICE);
        collect(fullId, full, bytes(""));
        assertEq(paired.balanceOf(ALICE), aliceBeforeImmediate);

        uint256 bobBeforeImmediate = paired.balanceOf(BOB);
        vm.prank(BOB);
        collect(selectedId, selected, bytes(""));
        assertEq(paired.balanceOf(BOB), bobBeforeImmediate);
        (uint256 creatorOldReward,) = core.settleLaunchPosition(address(token));
        assertGt(creatorOldReward, 0);
        (uint256 creatorClaimable,) = core.creatorClaimable(address(token));
        assertEq(creatorClaimable, creatorOldReward);

        vm.warp(START + 7_200);
        _buy(BOB, 1 ether);
        uint256 aliceBeforeInactiveClaim = paired.balanceOf(ALICE);
        vm.prank(ALICE);
        collect(inactiveId, inactive, bytes(""));
        assertEq(paired.balanceOf(ALICE), aliceBeforeInactiveClaim);
        vm.prank(ALICE);
        IERC721(address(lpm)).safeTransferFrom(ALICE, BOB, fullId);
        assertEq(IERC721(address(lpm)).ownerOf(fullId), BOB);

        uint256 bobBeforeClaims = paired.balanceOf(BOB);
        vm.startPrank(BOB);
        uint256 gasBefore = gasleft();
        collect(fullId, full, bytes(""));
        uint256 gasUsed = gasBefore - gasleft();
        collect(selectedId, selected, bytes(""));
        vm.stopPrank();

        emit log_named_uint("LP pure claim gas", gasUsed);
        assertGt(paired.balanceOf(BOB), bobBeforeClaims);
        assertLe(gasUsed, 500_000);
        assertLt(core.pairedAssetLiability(address(paired)), paired.balanceOf(address(core)) + 1);
    }

    function test_exitSettlesElapsedRewardAndReceivesNothingAfterLiquidityIsRemoved() external {
        PositionConfig memory selected = _activeRange(1_200);
        uint256 tokenId = lpm.nextTokenId();
        uint128 liquidity = _liquidityFor(ALICE, selected);
        vm.prank(ALICE);
        mint(selected, liquidity, ALICE, bytes(""));

        vm.warp(START + 5_400);
        _buy(BOB, 1 ether);
        uint256 pairedBeforeExit = paired.balanceOf(ALICE);
        vm.prank(ALICE);
        decreaseLiquidity(tokenId, selected, liquidity, bytes(""));
        assertEq(lpm.getPositionLiquidity(tokenId), 0);
        assertGt(paired.balanceOf(ALICE), pairedBeforeExit);
        vm.prank(ALICE);
        burn(tokenId, selected, bytes(""));

        vm.warp(START + 7_200);
        _buy(BOB, 1 ether);
        uint256 pairedBeforeEmptyClaim = paired.balanceOf(ALICE);
        assertEq(paired.balanceOf(ALICE), pairedBeforeEmptyClaim);
    }

    function test_crossedPriceRangesReceiveOnlyTheirActiveSegmentRewards() external {
        (, int24 tick,,) =
            IPoolManager(address(manager)).getSlot0(PoolId.wrap(core.market(address(token)).poolId));
        int24 center = tick - (tick % 60);
        if (tick < 0 && tick % 60 != 0) center -= 60;
        bool memeIsToken0 = core.market(address(token)).memeIsToken0;
        PoolKey memory key_ = cookKey;
        PositionConfig memory first =
            PositionConfig({ poolKey: key_, tickLower: center - 60, tickUpper: center + 60 });
        PositionConfig memory second = memeIsToken0
            ? PositionConfig({ poolKey: key_, tickLower: center + 60, tickUpper: center + 180 })
            : PositionConfig({ poolKey: key_, tickLower: center - 180, tickUpper: center - 60 });
        uint256 firstId = lpm.nextTokenId();
        uint128 firstLiquidity = _liquidityFor(ALICE, first);
        vm.prank(ALICE);
        mint(first, firstLiquidity, ALICE, bytes(""));
        uint256 secondId = lpm.nextTokenId();
        uint128 secondLiquidity = _liquidityFor(BOB, second);
        vm.prank(BOB);
        mint(second, secondLiquidity, BOB, bytes(""));

        RangeFeeContext memory feeContext = RangeFeeContext({
            firstLower: first.tickLower,
            firstUpper: first.tickUpper,
            secondLower: second.tickLower,
            secondUpper: second.tickUpper,
            startingTick: 0,
            firstLiquidity: firstLiquidity,
            secondLiquidity: secondLiquidity,
            startingActiveLiquidity: 0,
            lpAllocation: 0,
            memeIsToken0: memeIsToken0
        });
        PoolId poolId = PoolId.wrap(core.market(address(token)).poolId);
        (, feeContext.startingTick,,) = IPoolManager(address(manager)).getSlot0(poolId);
        feeContext.startingActiveLiquidity = manager.getLiquidity(poolId);

        paired.mint(ALICE, 100_000 ether);
        uint160 limit = TickMath.getSqrtPriceAtTick(memeIsToken0 ? center + 120 : center - 120);
        ICookCore.ExactInputParams memory params = ICookCore.ExactInputParams({
            token: address(token),
            grossAmountIn: 100_000 ether,
            minimumAmountOut: 0,
            sqrtPriceLimitX96: limit,
            deadline: uint40(block.timestamp + 1 hours),
            recipient: ALICE,
            buyMeme: true
        });
        uint256 feesBefore = core.accounting(address(token)).cumulativeTradeFees;
        vm.recordLogs();
        vm.prank(ALICE);
        ICookCore.SwapPreview memory executed = core.exactInput(params);
        Vm.Log[] memory swapLogs = vm.getRecordedLogs();
        assertGt(executed.cookFee, 0);
        assertEq(executed.sqrtPriceAfterX96, limit);

        uint256 aliceBefore = paired.balanceOf(ALICE);
        vm.prank(ALICE);
        collect(firstId, first, bytes(""));
        uint256 firstReward = paired.balanceOf(ALICE) - aliceBefore;
        uint256 bobBefore = paired.balanceOf(BOB);
        vm.prank(BOB);
        collect(secondId, second, bytes(""));
        uint256 secondReward = paired.balanceOf(BOB) - bobBefore;
        assertGt(firstReward, 0);
        assertGt(secondReward, 0);
        uint256 lpAllocation = (feesBefore + executed.cookFee) * 30 / 100 - feesBefore * 30 / 100;
        feeContext.lpAllocation = lpAllocation;
        (uint256 expectedFirst, uint256 expectedSecond, uint256 pairedTraded) =
            _expectedRangeRewards(swapLogs, feeContext);
        assertEq(pairedTraded, uint256(executed.actualAmountIn) - executed.cookFee);
        assertApproxEqAbs(firstReward, expectedFirst, 2);
        assertApproxEqAbs(secondReward, expectedSecond, 2);
        assertLe(firstReward + secondReward, lpAllocation);
    }

    function test_newLpDilutesCreatorsFutureFeesByActiveLiquidity() external {
        core.settleLaunchPosition(address(token));
        PositionConfig memory active = _activeRange(1_200);
        uint256 tokenId = lpm.nextTokenId();
        uint128 externalLiquidity = _liquidityFor(ALICE, active);
        vm.prank(ALICE);
        mint(active, externalLiquidity, ALICE, bytes(""));

        PoolId poolId = PoolId.wrap(core.market(address(token)).poolId);
        uint128 totalActiveLiquidity = manager.getLiquidity(poolId);
        assertGt(totalActiveLiquidity, externalLiquidity);
        uint256 cumulativeBefore = core.accounting(address(token)).cumulativeTradeFees;
        ICookCore.SwapPreview memory trade = _buy(BOB, 1 ether);
        uint256 lpPaid = (cumulativeBefore + trade.cookFee) * 30 / 100 - cumulativeBefore * 30 / 100;
        uint256 expectedExternal = lpPaid * externalLiquidity / totalActiveLiquidity;

        uint256 aliceBefore = paired.balanceOf(ALICE);
        vm.prank(ALICE);
        collect(tokenId, active, bytes(""));
        uint256 externalReward = paired.balanceOf(ALICE) - aliceBefore;
        assertApproxEqAbs(externalReward, expectedExternal, 2);

        (uint256 creatorReward,) = core.settleLaunchPosition(address(token));
        assertGt(creatorReward, 0);
        assertLe(externalReward + creatorReward, lpPaid);
        assertApproxEqAbs(externalReward + creatorReward, lpPaid, 2);
    }

    function test_sellCrossesRangesAndPaysPairedRewardsToBothActiveCohorts() external {
        assertFalse(core.market(address(token)).memeIsToken0);
        (, int24 tick,,) =
            IPoolManager(address(manager)).getSlot0(PoolId.wrap(core.market(address(token)).poolId));
        int24 center = tick - (tick % 60);
        if (tick < 0 && tick % 60 != 0) center -= 60;
        PoolKey memory key_ = cookKey;
        PositionConfig memory first =
            PositionConfig({ poolKey: key_, tickLower: center - 60, tickUpper: center + 60 });
        PositionConfig memory second =
            PositionConfig({ poolKey: key_, tickLower: center + 60, tickUpper: center + 180 });
        uint256 firstId = lpm.nextTokenId();
        uint128 firstLiquidity = _liquidityFor(ALICE, first);
        vm.prank(ALICE);
        mint(first, firstLiquidity, ALICE, bytes(""));
        uint256 secondId = lpm.nextTokenId();
        uint128 secondLiquidity = _liquidityFor(BOB, second);
        vm.prank(BOB);
        mint(second, secondLiquidity, BOB, bytes(""));

        RangeFeeContext memory feeContext = RangeFeeContext({
            firstLower: first.tickLower,
            firstUpper: first.tickUpper,
            secondLower: second.tickLower,
            secondUpper: second.tickUpper,
            startingTick: 0,
            firstLiquidity: firstLiquidity,
            secondLiquidity: secondLiquidity,
            startingActiveLiquidity: 0,
            lpAllocation: 0,
            memeIsToken0: false
        });
        PoolId poolId = PoolId.wrap(core.market(address(token)).poolId);
        (, feeContext.startingTick,,) = IPoolManager(address(manager)).getSlot0(poolId);
        feeContext.startingActiveLiquidity = manager.getLiquidity(poolId);

        ICookCore.ExactInputParams memory params = ICookCore.ExactInputParams({
            token: address(token),
            grossAmountIn: uint128(token.balanceOf(ALICE)),
            minimumAmountOut: 0,
            sqrtPriceLimitX96: TickMath.getSqrtPriceAtTick(center + 120),
            deadline: uint40(block.timestamp + 1 hours),
            recipient: ALICE,
            buyMeme: false
        });
        uint256 feesBefore = core.accounting(address(token)).cumulativeTradeFees;
        vm.recordLogs();
        vm.prank(ALICE);
        ICookCore.SwapPreview memory trade = core.exactInput(params);
        Vm.Log[] memory swapLogs = vm.getRecordedLogs();
        assertGt(trade.cookFee, 0);
        assertGe(TickMath.getTickAtSqrtPrice(trade.sqrtPriceAfterX96), center + 60);

        uint256 aliceBefore = paired.balanceOf(ALICE);
        vm.prank(ALICE);
        collect(firstId, first, bytes(""));
        uint256 firstReward = paired.balanceOf(ALICE) - aliceBefore;
        uint256 bobBefore = paired.balanceOf(BOB);
        vm.prank(BOB);
        collect(secondId, second, bytes(""));
        uint256 secondReward = paired.balanceOf(BOB) - bobBefore;
        assertGt(firstReward, 0);
        assertGt(secondReward, 0);
        feeContext.lpAllocation = (feesBefore + trade.cookFee) * 30 / 100 - feesBefore * 30 / 100;
        (uint256 expectedFirst, uint256 expectedSecond, uint256 pairedTraded) =
            _expectedRangeRewards(swapLogs, feeContext);
        assertEq(pairedTraded, uint256(trade.amountOut) + trade.cookFee);
        assertApproxEqAbs(firstReward, expectedFirst, 2);
        assertApproxEqAbs(secondReward, expectedSecond, 2);
    }

    function _expectedRangeRewards(Vm.Log[] memory logs, RangeFeeContext memory context)
        private
        view
        returns (uint256 firstExpected, uint256 secondExpected, uint256 totalPaired)
    {
        RecordedSegment[] memory segments;
        (segments, totalPaired) = _recordSwapSegments(
            logs, context.startingActiveLiquidity, context.startingTick, context.memeIsToken0
        );

        uint256 cumulativePaired;
        uint256 donated;
        uint256 firstGrowth;
        uint256 secondGrowth;
        for (uint256 index; index < segments.length; ++index) {
            RecordedSegment memory segment = segments[index];
            cumulativePaired += segment.pairedNotional;
            uint256 target = FullMath.mulDiv(context.lpAllocation, cumulativePaired, totalPaired);
            uint256 segmentDonation = target - donated;
            donated = target;
            if (segmentDonation == 0) continue;
            assertGt(segment.activeLiquidity, 0);
            uint256 growth = FullMath.mulDiv(segmentDonation, Q128, segment.activeLiquidity);
            if (
                segment.startingTick >= context.firstLower
                    && segment.startingTick < context.firstUpper
            ) firstGrowth += growth;
            if (
                segment.startingTick >= context.secondLower
                    && segment.startingTick < context.secondUpper
            ) secondGrowth += growth;
        }
        assertEq(donated, context.lpAllocation);
        firstExpected = FullMath.mulDiv(firstGrowth, context.firstLiquidity, Q128);
        secondExpected = FullMath.mulDiv(secondGrowth, context.secondLiquidity, Q128);
    }

    function _recordSwapSegments(
        Vm.Log[] memory logs,
        uint128 startingLiquidity,
        int24 startingTick,
        bool memeIsToken0
    ) private view returns (RecordedSegment[] memory segments, uint256 totalPaired) {
        segments = new RecordedSegment[](16);
        uint128 currentLiquidity = startingLiquidity;
        int24 currentTick = startingTick;
        uint256 count;
        uint256 swapLogs;
        for (uint256 index; index < logs.length; ++index) {
            if (_isPoolSwap(logs[index])) ++swapLogs;
        }
        // Forge records reverted preflight logs as well. Core quotes and then
        // executes the same route, so the latter half is the committed swap.
        assertEq(swapLogs % 2, 0);
        uint256 previewsToSkip = swapLogs / 2;
        for (uint256 index; index < logs.length; ++index) {
            if (!_isPoolSwap(logs[index])) continue;
            if (previewsToSkip != 0) {
                --previewsToSkip;
                continue;
            }
            (uint256 notional, uint128 afterLiquidity, int24 afterTick) =
                _swapLogValues(logs[index].data, memeIsToken0);
            segments[count] = RecordedSegment(notional, currentLiquidity, currentTick);
            totalPaired += notional;
            currentLiquidity = afterLiquidity;
            currentTick = afterTick;
            ++count;
        }
        assertGt(count, 1);
        assertLe(count, 16);
        assertGt(totalPaired, 0);
        assembly ("memory-safe") {
            mstore(segments, count)
        }
    }

    function _isPoolSwap(Vm.Log memory entry) private view returns (bool) {
        return entry.emitter == address(manager) && entry.topics.length != 0
            && entry.topics[0] == SWAP_TOPIC;
    }

    function _swapLogValues(bytes memory data, bool memeIsToken0)
        private
        pure
        returns (uint256 notional, uint128 afterLiquidity, int24 afterTick)
    {
        int128 amount0;
        int128 amount1;
        (amount0, amount1,, afterLiquidity, afterTick,) =
            abi.decode(data, (int128, int128, uint160, uint128, int24, uint24));
        int256 pairedDelta = memeIsToken0 ? int256(amount1) : int256(amount0);
        notional = uint256(pairedDelta < 0 ? -pairedDelta : pairedDelta);
    }

    function _activeRange(int24 width) internal view returns (PositionConfig memory config) {
        (, int24 tick,,) =
            IPoolManager(address(manager)).getSlot0(PoolId.wrap(core.market(address(token)).poolId));
        int24 remainder = tick % 60;
        int24 center = tick - remainder;
        if (remainder < 0) center -= 60;
        PoolKey memory key_ = cookKey;
        config =
            PositionConfig({ poolKey: key_, tickLower: center - width, tickUpper: center + width });
    }

    function _inactiveRangeBelowPrice() private view returns (PositionConfig memory config) {
        (, int24 tick,,) =
            IPoolManager(address(manager)).getSlot0(PoolId.wrap(core.market(address(token)).poolId));
        int24 remainder = tick % 60;
        int24 center = tick - remainder;
        if (remainder < 0) center -= 60;
        PoolKey memory key_ = cookKey;
        config =
            PositionConfig({ poolKey: key_, tickLower: center - 1_800, tickUpper: center - 1_200 });
    }

    function _liquidityFor(address provider, PositionConfig memory config)
        internal
        view
        returns (uint128 liquidity)
    {
        PoolKey memory key_ = cookKey;
        (uint160 sqrtPriceX96,,,) = IPoolManager(address(manager)).getSlot0(key_.toId());
        address asset0 = Currency.unwrap(key_.currency0);
        address asset1 = Currency.unwrap(key_.currency1);
        liquidity = LiquidityAmounts.getLiquidityForAmounts(
            sqrtPriceX96,
            TickMath.getSqrtPriceAtTick(config.tickLower),
            TickMath.getSqrtPriceAtTick(config.tickUpper),
            IERC20(asset0).balanceOf(provider) / 4,
            IERC20(asset1).balanceOf(provider) / 4
        );
        assertGt(liquidity, 0);
    }

    function _approveCoreAndPosm(address provider) private {
        vm.startPrank(provider);
        paired.approve(core.swapExecutor(), type(uint256).max);
        token.approve(core.swapExecutor(), type(uint256).max);
        paired.approve(address(permit2), type(uint256).max);
        token.approve(address(permit2), type(uint256).max);
        permit2.approve(address(paired), address(lpm), type(uint160).max, type(uint48).max);
        permit2.approve(address(token), address(lpm), type(uint160).max, type(uint48).max);
        vm.stopPrank();
    }

    function _buy(address recipient, uint128 gross)
        internal
        returns (ICookCore.SwapPreview memory result)
    {
        bool zeroForOne = address(paired) < address(token);
        ICookCore.ExactInputParams memory params = ICookCore.ExactInputParams({
            token: address(token),
            grossAmountIn: gross,
            minimumAmountOut: 0,
            sqrtPriceLimitX96: zeroForOne
                ? TickMath.MIN_SQRT_PRICE + 1
                : TickMath.MAX_SQRT_PRICE - 1,
            deadline: uint40(block.timestamp + 1 hours),
            recipient: recipient,
            buyMeme: true
        });
        vm.prank(recipient);
        result = core.exactInput(params);
    }

    function _createMarket() private returns (CookToken marketToken) {
        ICookFactory.CreateMarketParams memory params = ICookFactory.CreateMarketParams({
            pairedAsset: address(paired),
            name: "COOK LP Market",
            symbol: "COOKLP",
            initialSupply: 21_000_000 ether,
            initialFdv: 100 ether,
            tradeFeeBps: 200,
            holderWeight: 30,
            buybackWeight: 20,
            devWeight: 10,
            devRecipient: DEV,
            minimumInitialSqrtPriceX96: TickMath.MIN_SQRT_PRICE + 1,
            maximumInitialSqrtPriceX96: TickMath.MAX_SQRT_PRICE - 1,
            maximumTail: 1e12
        });
        vm.prank(CREATOR);
        (address tokenAddress,) = factory.createMarket{ value: ISSUANCE_FEE }(params);
        marketToken = CookToken(tokenAddress);
    }

    function _deploySystem() private returns (CookCore deployedCore, CookFactory deployedFactory) {
        bytes memory factoryInitCode = abi.encodePacked(
            type(CookFactory).creationCode,
            abi.encode(HOOK_ADDRESS, address(registry), ISSUANCE_FEE, PLATFORM, PLATFORM)
        );
        address predictedFactory =
            vm.computeCreate2Address(FACTORY_SALT, keccak256(factoryInitCode), address(this));
        CookSwapExecutor executor =
            new CookSwapExecutor(HOOK_ADDRESS, CorePoolManager(address(manager)));
        CookCore implementation =
            new CookCore(predictedFactory, address(manager), address(executor));
        vm.etch(HOOK_ADDRESS, address(implementation).code);
        deployedCore = CookCore(HOOK_ADDRESS);
        deployedFactory = new CookFactory{ salt: FACTORY_SALT }(
            HOOK_ADDRESS, address(registry), ISSUANCE_FEE, PLATFORM, PLATFORM
        );
    }

    function _poolKey() private view returns (PoolKey memory key) {
        (address asset0, address asset1) = address(token) < address(paired)
            ? (address(token), address(paired))
            : (address(paired), address(token));
        key = PoolKey({
            currency0: Currency.wrap(asset0),
            currency1: Currency.wrap(asset1),
            fee: 0,
            tickSpacing: 60,
            hooks: IHooks(HOOK_ADDRESS)
        });
    }
}
