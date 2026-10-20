// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

// Regression for F1: a valid dust second buyback must not lower the generation's
// income refresh requirement. Uses real V4 swaps for both currency orderings;
// the credited budget isolates the gate and is not evidence of economic profit.

import { IPoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { StateLibrary } from "v4-core/src/libraries/StateLibrary.sol";
import { TickMath } from "v4-core/src/libraries/TickMath.sol";
import { PoolId } from "v4-core/src/types/PoolId.sol";
import { Deployers } from "v4-core/test/utils/Deployers.sol";
import { CookCore } from "../../src/CookCore.sol";
import { CookFactory } from "../../src/CookFactory.sol";
import { CookSwapExecutor } from "../../src/CookSwapExecutor.sol";
import { CookToken } from "../../src/CookToken.sol";
import { ICookCore } from "../../src/interfaces/ICookCore.sol";
import { ICookFactory } from "../../src/interfaces/ICookFactory.sol";
import { CookRewardMath } from "../../src/libraries/CookRewardMath.sol";
import { MockAssetRegistry } from "../../src/mocks/MockAssetRegistry.sol";
import { MockSPCX } from "../../src/mocks/MockSPCX.sol";

contract CoreHarness is CookCore {
    constructor(address f, address pm, address ex) CookCore(f, pm, ex) { }

    function creditBuyback(address token, uint128 amount) external {
        _accounting[token].ledger.buyback =
            CookRewardMath.addAccountedIncome(_accounting[token].ledger.buyback, amount);
        pairedAssetLiability[_markets[token].pairedAsset].value += amount;
    }
}

contract BuybackRefreshBypassPoC is Deployers {
    using StateLibrary for IPoolManager;

    uint160 internal constant EXPECTED_HOOK_FLAGS = 0x2fcc;
    address internal constant HOOK_ADDRESS = address(EXPECTED_HOOK_FLAGS);
    address internal constant LOW_PAIRED = address(0x10000);
    address internal constant HIGH_PAIRED = address(type(uint160).max - 1);
    address internal constant PLATFORM = address(0xCAFE);
    address internal constant CREATOR = address(0xC0FFEE);
    address internal constant DEV = address(0xD00D);
    address internal constant ATTACKER = address(0xBAD);
    address internal constant TRADER = address(0xA11CE);
    uint256 internal constant ISSUANCE_FEE = 0.01 ether;
    bytes32 internal constant FACTORY_SALT = keccak256("COOK_FACTORY_POC");

    MockAssetRegistry internal registry;
    CoreHarness internal core;
    CookFactory internal factory;
    CookToken internal token;
    address internal pairedAsset;

    function setUp() external {
        deployFreshManagerAndRouters();
        registry = new MockAssetRegistry();
        MockSPCX impl = new MockSPCX("Mock SPCX", "mSPCX", 18);
        vm.etch(LOW_PAIRED, address(impl).code);
        vm.etch(HIGH_PAIRED, address(impl).code);
        registry.setRegistered(LOW_PAIRED, true);
        registry.setRegistered(HIGH_PAIRED, true);

        bytes memory factoryInitCode = abi.encodePacked(
            type(CookFactory).creationCode,
            abi.encode(HOOK_ADDRESS, address(registry), ISSUANCE_FEE, PLATFORM, PLATFORM)
        );
        address predictedFactory =
            vm.computeCreate2Address(FACTORY_SALT, keccak256(factoryInitCode), address(this));
        CookSwapExecutor executor = new CookSwapExecutor(HOOK_ADDRESS, manager);
        CoreHarness implementation =
            new CoreHarness(predictedFactory, address(manager), address(executor));
        vm.etch(HOOK_ADDRESS, address(implementation).code);
        core = CoreHarness(HOOK_ADDRESS);
        factory = new CookFactory{ salt: FACTORY_SALT }(
            HOOK_ADDRESS, address(registry), ISSUANCE_FEE, PLATFORM, PLATFORM
        );

        vm.deal(CREATOR, 1 ether);
        vm.warp(1_000);
    }

    function _createMarket(address paired) private {
        pairedAsset = paired;
        ICookFactory.CreateMarketParams memory params = ICookFactory.CreateMarketParams({
            pairedAsset: paired,
            name: "COOK Market",
            symbol: "POC",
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
        token = CookToken(tokenAddress);

        address ex = core.swapExecutor();
        MockSPCX(paired).mint(TRADER, 1000 ether);
        MockSPCX(paired).mint(ATTACKER, 1000 ether);
        vm.prank(TRADER);
        MockSPCX(paired).approve(ex, type(uint256).max);
        vm.prank(ATTACKER);
        MockSPCX(paired).approve(ex, type(uint256).max);

        // Dust buy so the token1 launch range becomes active and the oracle window starts.
        _buy(50, TRADER);
        assertTrue(core.observation(address(token)).activeAfter);
    }

    function test_dustSecondBuybackCannotLowerRefreshMinimum_MemeToken0() external {
        _createMarket(HIGH_PAIRED);
        assertTrue(core.market(address(token)).memeIsToken0);
        _assertDustCannotRefreshIncome();
    }

    function test_dustSecondBuybackCannotLowerRefreshMinimum_MemeToken1() external {
        _createMarket(LOW_PAIRED);
        assertFalse(core.market(address(token)).memeIsToken0);
        _assertDustCannotRefreshIncome();
    }

    function _assertDustCannotRefreshIncome() private {
        MockSPCX(pairedAsset).mint(address(core), 100 ether);
        core.creditBuyback(address(token), 100 ether);
        vm.warp(2_800); // 1800s of valid history

        // BB1: a normal buyback.
        (uint256 spent1,) = core.executeBuyback(address(token));
        ICookCore.MarketView memory m = core.market(address(token));
        assertEq(m.consecutiveBuybacks, 1);
        assertEq(m.buybackIncomeRefreshMinimum, spent1);
        emit log_named_uint("BB1 spent", spent1);

        vm.warp(3_100); // cooldown over

        // --- Control branch: honest BB2 then BB3 with only dust income reverts. ---
        uint256 snap = vm.snapshotState();
        (uint256 spent2Honest,) = core.executeBuyback(address(token));
        emit log_named_uint("BB2 honest spent", spent2Honest);
        vm.warp(3_400);
        _buy(1e14, TRADER); // 0.0001 paired: fee 2e12 wei, far below honest refresh minimum (~1.2e17)
        m = core.market(address(token));
        uint256 honestIncome =
            core.accounting(address(token)).cumulativeTradeFees - m.buybackIncomeCheckpoint;
        vm.expectRevert(
            abi.encodeWithSelector(
                ICookCore.BuybackIncomeRefreshRequired.selector,
                m.buybackIncomeRefreshMinimum,
                honestIncome
            )
        );
        core.executeBuyback(address(token));
        assertTrue(vm.revertToState(snap));

        // --- Attack branch: push spot just under the TWAP cap, then call BB2. ---
        uint256 pushAmount = _largestPushThatStillAllowsBuyback();
        emit log_named_uint("attacker push amount (paired)", pushAmount);
        _buy(uint128(pushAmount), ATTACKER);
        (uint256 spent2,) = core.executeBuyback(address(token));
        emit log_named_uint("BB2 attacked spent", spent2);
        m = core.market(address(token));
        assertEq(m.consecutiveBuybacks, 2);
        assertEq(m.buybackIncomeRefreshMinimum, spent1);
        assertGt(spent2, 0, "dust must remain a successful buyback");
        assertLt(spent2 * 100, spent1, "BB2 should be <1% of BB1");

        vm.warp(3_400);
        uint256 incomeBefore = core.accounting(address(token)).cumulativeTradeFees;
        _buy(1e14, TRADER); // the same 0.0001 paired trade as the control branch
        uint256 newIncome = core.accounting(address(token)).cumulativeTradeFees - incomeBefore;
        emit log_named_uint("new income before BB3 (wei)", newIncome);

        assertGt(newIncome, spent2, "income would have refreshed the old dust threshold");
        assertLt(newIncome, spent1, "income must not refresh the generation maximum");
        bytes32 beforeFailure = _stateSnapshot();
        vm.expectRevert(
            abi.encodeWithSelector(
                ICookCore.BuybackIncomeRefreshRequired.selector, spent1, newIncome
            )
        );
        core.executeBuyback(address(token));
        assertEq(_stateSnapshot(), beforeFailure, "failed refresh must roll back all state");
    }

    function _stateSnapshot() private view returns (bytes32) {
        PoolId poolId = PoolId.wrap(core.market(address(token)).poolId);
        (uint160 price, int24 tick, uint24 protocolFee, uint24 lpFee) = manager.getSlot0(poolId);
        return keccak256(
            abi.encode(
                core.market(address(token)),
                core.accounting(address(token)),
                core.observation(address(token)),
                core.pairedAssetLiability(pairedAsset),
                price,
                tick,
                protocolFee,
                lpFee,
                token.totalSupply(),
                token.balanceOf(address(core)),
                token.balanceOf(core.swapExecutor()),
                MockSPCX(pairedAsset).balanceOf(address(core)),
                MockSPCX(pairedAsset).balanceOf(core.swapExecutor())
            )
        );
    }

    /// @dev Binary-search the largest attacker buy (in paired wei) after which
    /// executeBuyback still succeeds, i.e. spot is just under min(TWAP*1.01, start*1.0025).
    function _largestPushThatStillAllowsBuyback() internal returns (uint256 best) {
        ICookCore.MarketView memory state = core.market(address(token));
        if (state.consecutiveBuybacks >= 2) {
            assertGe(
                core.accounting(address(token)).cumulativeTradeFees - state.buybackIncomeCheckpoint,
                state.buybackIncomeRefreshMinimum,
                "price search requires an already satisfied income gate"
            );
        }
        uint256 lo = 0;
        uint256 hi = 20 ether;
        for (uint256 i; i < 40; ++i) {
            uint256 mid = (lo + hi) / 2;
            uint256 s = vm.snapshotState();
            bool ok = _buyThenBuybackSucceeds(mid);
            assertTrue(vm.revertToState(s));
            if (ok) {
                best = mid;
                lo = mid + 1;
            } else {
                hi = mid;
            }
            if (lo >= hi) break;
        }
    }

    function _buyThenBuybackSucceeds(uint256 amount) internal returns (bool ok) {
        if (amount != 0) _buy(uint128(amount), ATTACKER);
        try core.executeBuyback(address(token)) returns (uint256, uint256) {
            ok = true;
        } catch {
            ok = false;
        }
    }

    function _buy(uint128 grossAmountIn, address trader) internal {
        ICookCore.MarketView memory market_ = core.market(address(token));
        bool zeroForOne = !market_.memeIsToken0;
        ICookCore.ExactInputParams memory p = ICookCore.ExactInputParams({
            token: address(token),
            grossAmountIn: grossAmountIn,
            minimumAmountOut: 0,
            sqrtPriceLimitX96: zeroForOne
                ? TickMath.MIN_SQRT_PRICE + 1
                : TickMath.MAX_SQRT_PRICE - 1,
            deadline: uint40(block.timestamp),
            recipient: trader,
            buyMeme: true
        });
        vm.prank(trader);
        core.exactInput(p);
    }
}
