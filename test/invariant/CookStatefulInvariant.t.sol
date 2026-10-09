// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IERC20 } from "forge-std/interfaces/IERC20.sol";
import { IAllowanceTransfer } from "permit2/src/interfaces/IAllowanceTransfer.sol";
import { IPoolManager as CorePoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { TickMath } from "v4-core/src/libraries/TickMath.sol";
import { LiquidityAmounts } from "v4-core/test/utils/LiquidityAmounts.sol";
import { IHooks } from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import { IPoolManager } from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import { StateLibrary } from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import { Currency } from "@uniswap/v4-core/src/types/Currency.sol";
import { PoolId } from "@uniswap/v4-core/src/types/PoolId.sol";
import { PoolKey } from "@uniswap/v4-core/src/types/PoolKey.sol";
import { IPositionManager } from "v4-periphery/src/interfaces/IPositionManager.sol";
import { PositionDescriptor } from "v4-periphery/src/PositionDescriptor.sol";
import { PositionManager } from "v4-periphery/src/PositionManager.sol";
import { LiquidityOperations } from "v4-periphery/test/shared/LiquidityOperations.sol";
import { PosmTestSetup } from "v4-periphery/test/shared/PosmTestSetup.sol";
import { PositionConfig } from "v4-periphery/test/shared/PositionConfig.sol";
import { CookCore } from "../../src/CookCore.sol";
import { CookFactory } from "../../src/CookFactory.sol";
import { CookSwapExecutor } from "../../src/CookSwapExecutor.sol";
import { CookToken } from "../../src/CookToken.sol";
import { ICookCore } from "../../src/interfaces/ICookCore.sol";
import { ICookFactory } from "../../src/interfaces/ICookFactory.sol";
import { CookRewardMath } from "../../src/libraries/CookRewardMath.sol";
import { MockAssetRegistry } from "../../src/mocks/MockAssetRegistry.sol";
import { MockSPCX } from "../../src/mocks/MockSPCX.sol";

contract CookInvariantActor {
    CookCore internal immutable core;

    constructor(CookCore core_, MockSPCX paired_, CookToken[2] memory tokens) {
        core = core_;
        paired_.approve(core_.swapExecutor(), type(uint256).max);
        tokens[0].approve(core_.swapExecutor(), type(uint256).max);
        tokens[1].approve(core_.swapExecutor(), type(uint256).max);
    }

    function sell(ICookCore.ExactInputParams calldata params)
        external
        returns (ICookCore.SwapPreview memory result)
    {
        result = core.exactInput(params);
    }

    function move(CookToken token, address recipient, uint256 amount) external {
        token.transfer(recipient, amount);
    }

    function burn(CookToken token, uint256 amount) external {
        token.burn(amount);
    }

    function claim(CookToken token) external returns (uint256 amount) {
        amount = token.claimDividends();
    }
}

contract CookStatefulHandler is LiquidityOperations {
    using StateLibrary for IPoolManager;

    CookCore public immutable core;
    MockSPCX public immutable paired;
    IPoolManager public immutable manager;
    IAllowanceTransfer public immutable permit2;
    CookInvariantActor public immutable actor;

    CookToken[2] internal _tokens;
    PoolKey internal _lpKey;
    PositionConfig internal _lpConfig;
    uint256 internal _lpTokenId;
    uint128 internal _lpLiquidity;

    uint256[2] public trackedTradeFees;
    uint256[2] public trackedLaunchRevenue;
    uint256[2] public trackedBurns;
    uint256[2] public trackedHolderClaims;

    uint256 public successfulBuys;
    uint256 public successfulSells;
    uint256 public successfulTransfers;
    uint256 public successfulBurns;
    uint256 public successfulClaims;
    uint256 public successfulLaunchSettlements;
    uint256 public successfulBuybacks;
    uint256 public failedBuybacks;
    uint256 public successfulLpAdds;
    uint256 public successfulLpRemoves;
    uint256 public successfulLpCollections;
    uint256 public timeAdvances;

    constructor(
        CookCore core_,
        MockSPCX paired_,
        CookToken[2] memory tokens_,
        IPoolManager manager_,
        IPositionManager positionManager_,
        IAllowanceTransfer permit2_,
        PoolKey memory lpKey_
    ) {
        core = core_;
        paired = paired_;
        manager = manager_;
        permit2 = permit2_;
        _tokens = tokens_;
        _lpKey = lpKey_;
        lpm = positionManager_;
        _deadline = type(uint256).max;

        paired_.approve(core_.swapExecutor(), type(uint256).max);
        tokens_[0].approve(core_.swapExecutor(), type(uint256).max);
        tokens_[1].approve(core_.swapExecutor(), type(uint256).max);
        paired_.approve(address(permit2_), type(uint256).max);
        tokens_[0].approve(address(permit2_), type(uint256).max);
        permit2_.approve(
            address(paired_), address(positionManager_), type(uint160).max, type(uint48).max
        );
        permit2_.approve(
            address(tokens_[0]), address(positionManager_), type(uint160).max, type(uint48).max
        );
        actor = new CookInvariantActor(core_, paired_, tokens_);
    }

    function token(uint256 index) external view returns (CookToken) {
        return _tokens[index % 2];
    }

    function lpLiquidity() external view returns (uint128) {
        return _lpLiquidity;
    }

    function buy(uint256 marketSeed, uint256 amountSeed, bool toActor) public {
        uint256 index = marketSeed % 2;
        CookToken marketToken = _tokens[index];
        uint256 available = paired.balanceOf(address(this));
        if (available == 0) return;
        uint128 gross = uint128(_between(amountSeed, 10, _min(available, 5 ether)));
        address recipient = toActor ? address(actor) : address(this);
        uint256 pairedBefore = available;
        uint256 memeBefore = marketToken.balanceOf(recipient);
        bytes32 otherBefore = _accountingHash(1 - index);

        ICookCore.ExactInputParams memory params = _params(marketToken, true, gross, recipient);
        try core.exactInput(params) returns (ICookCore.SwapPreview memory result) {
            assert(result.actualAmountIn != 0 && result.amountOut != 0);
            assert(pairedBefore - paired.balanceOf(address(this)) == result.actualAmountIn);
            assert(marketToken.balanceOf(recipient) - memeBefore == result.amountOut);
            trackedTradeFees[index] += result.cookFee;
            successfulBuys++;
            _assertOtherAccountingUnchanged(index, otherBefore);
        } catch { }
    }

    function sell(uint256 marketSeed, uint256 amountSeed, bool fromActor) public {
        uint256 index = marketSeed % 2;
        CookToken marketToken = _tokens[index];
        address seller = fromActor ? address(actor) : address(this);
        uint256 available = marketToken.balanceOf(seller);
        if (available == 0) return;
        uint128 gross = uint128(_between(amountSeed, 1, _min(available, 5_000_000 ether)));
        uint256 memeBefore = available;
        uint256 pairedBefore = paired.balanceOf(seller);
        bytes32 otherBefore = _accountingHash(1 - index);
        ICookCore.ExactInputParams memory params = _params(marketToken, false, gross, seller);

        if (fromActor) {
            try actor.sell(params) returns (ICookCore.SwapPreview memory result) {
                _recordSell(
                    index, marketToken, seller, memeBefore, pairedBefore, result, otherBefore
                );
            } catch { }
        } else {
            try core.exactInput(params) returns (ICookCore.SwapPreview memory result) {
                _recordSell(
                    index, marketToken, seller, memeBefore, pairedBefore, result, otherBefore
                );
            } catch { }
        }
    }

    function transferMeme(uint256 marketSeed, uint256 amountSeed, bool toActor) public {
        uint256 index = marketSeed % 2;
        CookToken marketToken = _tokens[index];
        address sender = toActor ? address(this) : address(actor);
        address recipient = toActor ? address(actor) : address(this);
        uint256 available = marketToken.balanceOf(sender);
        if (available == 0) return;
        uint256 amount = _between(amountSeed, 1, available);
        uint256 pendingBefore = _totalPending(marketToken);
        if (toActor) {
            marketToken.transfer(recipient, amount);
        } else {
            actor.move(marketToken, recipient, amount);
        }
        assert(marketToken.balanceOf(sender) == available - amount);
        assert(_totalPending(marketToken) >= pendingBefore);
        successfulTransfers++;
    }

    function burnMeme(uint256 marketSeed, uint256 amountSeed, bool fromActor) public {
        uint256 index = marketSeed % 2;
        CookToken marketToken = _tokens[index];
        address holder = fromActor ? address(actor) : address(this);
        uint256 available = marketToken.balanceOf(holder);
        if (available == 0) return;
        uint256 amount = _between(amountSeed, 1, _min(available, available / 4 + 1));
        uint256 supplyBefore = marketToken.totalSupply();
        uint256 pendingBefore = _totalPending(marketToken);
        if (fromActor) actor.burn(marketToken, amount);
        else marketToken.burn(amount);
        assert(marketToken.totalSupply() == supplyBefore - amount);
        assert(_totalPending(marketToken) >= pendingBefore);
        trackedBurns[index] += amount;
        successfulBurns++;
    }

    function advanceTime(uint256 secondsSeed) public {
        uint256 delta = _between(secondsSeed, 1, 2 days);
        vm.warp(block.timestamp + delta);
        timeAdvances++;
    }

    function claimHolder(uint256 marketSeed, bool forActor) public {
        uint256 index = marketSeed % 2;
        CookToken marketToken = _tokens[index];
        address holder = forActor ? address(actor) : address(this);
        if (core.pendingHolderDividends(address(marketToken), holder) == 0) return;
        uint256 beforeBalance = paired.balanceOf(holder);
        uint256 claimed;
        if (forActor) claimed = actor.claim(marketToken);
        else claimed = marketToken.claimDividends();
        assert(claimed != 0);
        assert(paired.balanceOf(holder) == beforeBalance + claimed);
        trackedHolderClaims[index] += claimed;
        successfulClaims++;
    }

    function settleLaunch(uint256 marketSeed) public {
        uint256 index = marketSeed % 2;
        bytes32 otherBefore = _accountingHash(1 - index);
        try core.settleLaunchPosition(address(_tokens[index])) returns (
            uint256 pairedRevenue, uint256 memeRevenue
        ) {
            trackedLaunchRevenue[index] += pairedRevenue;
            assert(_tokens[index].balanceOf(address(core)) >= memeRevenue);
            successfulLaunchSettlements++;
            _assertOtherAccountingUnchanged(index, otherBefore);
        } catch { }
    }

    function executeBuyback(uint256 marketSeed) public {
        uint256 index = marketSeed % 2;
        CookToken marketToken = _tokens[index];
        ICookCore.AccountingView memory accountingBefore = core.accounting(address(marketToken));
        ICookCore.ObservationView memory observationBefore = core.observation(address(marketToken));
        uint256 liabilityBefore = core.pairedAssetLiability(address(paired));
        uint256 coreBalanceBefore = paired.balanceOf(address(core));
        uint256 supplyBefore = marketToken.totalSupply();
        uint40 cooldownBefore = core.market(address(marketToken)).lastSuccessfulBuyback;
        PoolId poolId = PoolId.wrap(core.market(address(marketToken)).poolId);
        (uint160 priceBefore,,,) = manager.getSlot0(poolId);
        bytes32 otherBefore = _accountingHash(1 - index);

        try core.executeBuyback(address(marketToken)) returns (uint256 spent, uint256 burned) {
            assert(spent != 0 && burned != 0);
            assert(spent <= accountingBefore.buybackBudget / 10);
            assert(
                core.accounting(address(marketToken)).buybackBudget
                    == accountingBefore.buybackBudget - spent
            );
            assert(marketToken.totalSupply() == supplyBefore - burned);
            trackedBurns[index] += burned;
            successfulBuybacks++;
            _assertOtherAccountingUnchanged(index, otherBefore);
        } catch {
            (uint160 priceAfter,,,) = manager.getSlot0(poolId);
            assert(priceAfter == priceBefore);
            assert(marketToken.totalSupply() == supplyBefore);
            assert(core.pairedAssetLiability(address(paired)) == liabilityBefore);
            assert(paired.balanceOf(address(core)) == coreBalanceBefore);
            assert(core.market(address(marketToken)).lastSuccessfulBuyback == cooldownBefore);
            assert(_accountingHash(index) == keccak256(abi.encode(accountingBefore)));
            assert(
                keccak256(abi.encode(core.observation(address(marketToken))))
                    == keccak256(abi.encode(observationBefore))
            );
            failedBuybacks++;
        }
    }

    function addLiquidity(uint256 liquiditySeed) public {
        if (_lpLiquidity != 0) return;
        CookToken marketToken = _tokens[0];
        uint256 pairedBalance = paired.balanceOf(address(this));
        uint256 memeBalance = marketToken.balanceOf(address(this));
        if (pairedBalance < 100 || memeBalance < 100) return;
        PoolKey memory key = _lpKey;
        (uint160 sqrtPriceX96,,,) = manager.getSlot0(key.toId());
        _lpConfig = PositionConfig({
            poolKey: key,
            tickLower: TickMath.minUsableTick(60),
            tickUpper: TickMath.maxUsableTick(60)
        });
        uint256 amount0 = Currency.unwrap(key.currency0) == address(paired)
            ? pairedBalance / 16
            : memeBalance / 16;
        uint256 amount1 = Currency.unwrap(key.currency1) == address(paired)
            ? pairedBalance / 16
            : memeBalance / 16;
        uint128 maximum = LiquidityAmounts.getLiquidityForAmounts(
            sqrtPriceX96,
            TickMath.getSqrtPriceAtTick(_lpConfig.tickLower),
            TickMath.getSqrtPriceAtTick(_lpConfig.tickUpper),
            amount0,
            amount1
        );
        if (maximum == 0) return;
        uint128 liquidity = uint128(_between(liquiditySeed, 1, maximum));
        _lpTokenId = lpm.nextTokenId();
        mint(_lpConfig, liquidity, address(this), bytes(""));
        _lpLiquidity = liquidity;
        successfulLpAdds++;
    }

    function removeLiquidity(uint256 liquiditySeed) public {
        if (_lpLiquidity == 0) return;
        uint128 removed = uint128(_between(liquiditySeed, 1, _lpLiquidity));
        decreaseLiquidity(_lpTokenId, _lpConfig, removed, bytes(""));
        _lpLiquidity -= removed;
        successfulLpRemoves++;
        if (_lpLiquidity == 0) burn(_lpTokenId, _lpConfig, bytes(""));
    }

    function collectLiquidity() public {
        if (_lpLiquidity == 0) return;
        collect(_lpTokenId, _lpConfig, bytes(""));
        successfulLpCollections++;
    }

    function _recordSell(
        uint256 index,
        CookToken marketToken,
        address seller,
        uint256 memeBefore,
        uint256 pairedBefore,
        ICookCore.SwapPreview memory result,
        bytes32 otherBefore
    ) private {
        assert(result.actualAmountIn != 0 && result.amountOut != 0);
        assert(memeBefore - marketToken.balanceOf(seller) == result.actualAmountIn);
        assert(paired.balanceOf(seller) - pairedBefore == result.amountOut);
        trackedTradeFees[index] += result.cookFee;
        successfulSells++;
        _assertOtherAccountingUnchanged(index, otherBefore);
    }

    function _params(CookToken marketToken, bool buyMeme, uint128 gross, address recipient)
        private
        view
        returns (ICookCore.ExactInputParams memory params)
    {
        bool zeroForOne = buyMeme
            ? !core.market(address(marketToken)).memeIsToken0
            : core.market(address(marketToken)).memeIsToken0;
        params = ICookCore.ExactInputParams({
            token: address(marketToken),
            grossAmountIn: gross,
            minimumAmountOut: 0,
            sqrtPriceLimitX96: zeroForOne
                ? TickMath.MIN_SQRT_PRICE + 1
                : TickMath.MAX_SQRT_PRICE - 1,
            deadline: uint40(block.timestamp),
            recipient: recipient,
            buyMeme: buyMeme
        });
    }

    function _totalPending(CookToken marketToken) private view returns (uint256) {
        return core.pendingHolderDividends(address(marketToken), address(this))
            + core.pendingHolderDividends(address(marketToken), address(actor));
    }

    function _accountingHash(uint256 index) private view returns (bytes32) {
        return keccak256(abi.encode(core.accounting(address(_tokens[index]))));
    }

    function _assertOtherAccountingUnchanged(uint256 changedIndex, bytes32 beforeHash)
        private
        view
    {
        assert(_accountingHash(1 - changedIndex) == beforeHash);
    }

    function _between(uint256 seed, uint256 low, uint256 high) private pure returns (uint256) {
        if (high <= low) return low;
        return low + seed % (high - low + 1);
    }

    function _min(uint256 left, uint256 right) private pure returns (uint256) {
        return left < right ? left : right;
    }
}

contract CookStatefulInvariantTest is PosmTestSetup {
    uint40 internal constant START = 7_200;
    address internal constant HOOK_ADDRESS = address(0x2fcc);
    address internal constant PLATFORM = address(0xCAFE);
    address internal constant CREATOR = address(0xC0FFEE);
    address internal constant DEV = address(0xD00D);
    uint256 internal constant ISSUANCE_FEE = 0.01 ether;
    bytes32 internal constant FACTORY_SALT = keccak256("COOK_FACTORY_T03");

    MockAssetRegistry internal registry;
    MockSPCX internal paired;
    CookCore internal core;
    CookFactory internal factory;
    CookToken[2] internal tokens;
    CookStatefulHandler internal handler;
    uint256[2] internal initialSupplies;
    bytes32[2] internal poolIds;

    function setUp() public {
        vm.warp(START);
        _deadline = type(uint256).max;
        deployFreshManagerAndRouters();
        deployPosm(manager);
        registry = new MockAssetRegistry();
        paired = new MockSPCX("Invariant SPCX", "iSPCX", 18);
        registry.setRegistered(address(paired), true);
        (core, factory) = _deploySystem();
        vm.deal(CREATOR, 1 ether);
        tokens[0] = _createMarket("INV-A", 100 ether);
        tokens[1] = _createMarket("INV-B", 1_000 ether);
        for (uint256 index; index < 2; ++index) {
            initialSupplies[index] = tokens[index].totalSupply();
            poolIds[index] = core.market(address(tokens[index])).poolId;
        }

        PoolKey memory lpKey = _poolKey(tokens[0]);
        handler = new CookStatefulHandler(core, paired, tokens, manager, lpm, permit2, lpKey);
        paired.mint(address(handler), 1_000_000 ether);

        // Deterministic tracer sequence: every required seam is known-good before fuzzing.
        handler.buy(0, 1 ether, false);
        handler.buy(1, 2 ether, true);
        handler.transferMeme(0, 1, true);
        handler.sell(1, 1 ether, true);
        handler.addLiquidity(type(uint128).max);
        handler.removeLiquidity(1);
        handler.advanceTime(7_200);
        handler.claimHolder(0, false);
        handler.collectLiquidity();
        handler.settleLaunch(0);
        handler.executeBuyback(0);
        handler.executeBuyback(0); // cooldown failure exercises atomic rollback.

        bytes4[] memory selectors = new bytes4[](11);
        selectors[0] = handler.buy.selector;
        selectors[1] = handler.sell.selector;
        selectors[2] = handler.transferMeme.selector;
        selectors[3] = handler.burnMeme.selector;
        selectors[4] = handler.advanceTime.selector;
        selectors[5] = handler.claimHolder.selector;
        selectors[6] = handler.settleLaunch.selector;
        selectors[7] = handler.executeBuyback.selector;
        selectors[8] = handler.addLiquidity.selector;
        selectors[9] = handler.removeLiquidity.selector;
        selectors[10] = handler.collectLiquidity.selector;
        targetContract(address(handler));
        targetSelector(FuzzSelector({ addr: address(handler), selectors: selectors }));
    }

    function invariant_assetsAlwaysCoverAllRecordedLiabilities() external view {
        assertGe(
            paired.balanceOf(address(core)),
            core.pairedAssetLiability(address(paired)),
            "Core paired balance must cover the shared-asset liability"
        );
        assertEq(paired.balanceOf(core.swapExecutor()), 0);
        assertEq(tokens[0].balanceOf(core.swapExecutor()), 0);
        assertEq(tokens[1].balanceOf(core.swapExecutor()), 0);
        for (uint256 index; index < 2; ++index) {
            (, uint256 memeClaimable) = core.creatorClaimable(address(tokens[index]));
            assertGe(tokens[index].balanceOf(address(core)), memeClaimable);
        }
    }

    function invariant_cumulativeIncomeMatchesObservedPublicExecutions() external view {
        for (uint256 index; index < 2; ++index) {
            ICookCore.AccountingView memory actual = core.accounting(address(tokens[index]));
            assertEq(actual.cumulativeTradeFees, handler.trackedTradeFees(index));
            assertEq(actual.cumulativeLaunchRevenue, handler.trackedLaunchRevenue(index));
            assertLe(handler.trackedHolderClaims(index), actual.cumulativeTradeFees);
        }
    }

    function invariant_supplyOnlyFallsByObservedBurnsAndLaunchLiquidityNeverShrinks()
        external
        view
    {
        for (uint256 index; index < 2; ++index) {
            assertEq(
                tokens[index].totalSupply(), initialSupplies[index] - handler.trackedBurns(index)
            );
            (,,, uint128 launchLiquidity, bool initialized) =
                core.launchPosition(address(tokens[index]));
            assertTrue(initialized);
            assertGt(launchLiquidity, 0);
        }
    }

    function invariant_marketIdentityAndIsolationBindingsNeverChange() external view {
        for (uint256 index; index < 2; ++index) {
            ICookCore.MarketView memory market_ = core.market(address(tokens[index]));
            assertEq(market_.pairedAsset, address(paired));
            assertEq(market_.creator, CREATOR);
            assertEq(market_.devRecipient, DEV);
            assertEq(market_.poolId, poolIds[index]);
            assertEq(market_.tradeFeeBps, 200);
            assertEq(market_.holderWeight, 30);
            assertEq(market_.buybackWeight, 20);
            assertEq(market_.devWeight, 10);
        }
        assertNotEq(poolIds[0], poolIds[1]);
    }

    function invariant_validPathsAreNotVacuous() external view {
        assertGt(handler.successfulBuys(), 0, "buy path never succeeded");
        assertGt(handler.successfulSells(), 0, "sell path never succeeded");
        assertGt(handler.successfulTransfers(), 0, "transfer path never succeeded");
        assertGt(handler.successfulClaims(), 0, "claim path never succeeded");
        assertGt(handler.successfulLaunchSettlements(), 0, "launch settlement path never succeeded");
        assertGt(handler.successfulBuybacks(), 0, "buyback path never succeeded");
        assertGt(handler.failedBuybacks(), 0, "failed buyback rollback path never ran");
        assertGt(handler.successfulLpAdds(), 0, "LP add path never succeeded");
        assertGt(handler.successfulLpRemoves(), 0, "LP remove path never succeeded");
        assertGt(handler.successfulLpCollections(), 0, "LP collect path never succeeded");
        assertGt(handler.timeAdvances(), 0, "time path never succeeded");
    }

    function _createMarket(string memory symbol, uint128 fdv)
        private
        returns (CookToken marketToken)
    {
        ICookFactory.CreateMarketParams memory params = ICookFactory.CreateMarketParams({
            pairedAsset: address(paired),
            name: "COOK Invariant",
            symbol: symbol,
            initialSupply: 21_000_000 ether,
            initialFdv: fdv,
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
        assertEq(address(deployedFactory), predictedFactory);
    }

    function _poolKey(CookToken marketToken) private view returns (PoolKey memory key) {
        (address currency0, address currency1) = address(marketToken) < address(paired)
            ? (address(marketToken), address(paired))
            : (address(paired), address(marketToken));
        key = PoolKey({
            currency0: Currency.wrap(currency0),
            currency1: Currency.wrap(currency1),
            fee: 0,
            tickSpacing: 60,
            hooks: IHooks(address(core))
        });
    }
}
