// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IHooks } from "v4-core/src/interfaces/IHooks.sol";
import { IPoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { BalanceDelta } from "v4-core/src/types/BalanceDelta.sol";
import { Currency } from "v4-core/src/types/Currency.sol";
import { PoolIdLibrary } from "v4-core/src/types/PoolId.sol";
import { PoolKey } from "v4-core/src/types/PoolKey.sol";
import { MockERC20 } from "solmate/src/test/utils/mocks/MockERC20.sol";
import { Deployers } from "v4-core/test/utils/Deployers.sol";
import { ObservationModel } from "../../src/experiments/ObservationModel.sol";
import { P0BuybackExecutor } from "../../src/experiments/P0BuybackExecutor.sol";
import {
    IP0BuybackExecutor,
    IRewardAccountingModel,
    P0CompositeHook
} from "../../src/experiments/P0CompositeHook.sol";
import { P0ExactInputRouter } from "../../src/experiments/P0ExactInputRouter.sol";
import { RevertingInputQuoter } from "../../src/experiments/RevertingInputQuoter.sol";
import { RewardAccountingModel } from "../../src/experiments/RewardAccountingModel.sol";

contract CompositeBurnableToken is MockERC20 {
    constructor(string memory symbol_) MockERC20(symbol_, symbol_, 18) { }

    function burn(uint256 amount) external {
        _burn(msg.sender, amount);
    }
}

contract ReentrantPayoutToken is MockERC20 {
    address internal target;
    bytes internal payload;
    bool public reentryBlocked;

    constructor() MockERC20("REENTRANT_PAIRED", "RP", 18) { }

    function arm(address target_, bytes calldata payload_) external {
        target = target_;
        payload = payload_;
    }

    function transfer(address to, uint256 amount) public override returns (bool) {
        if (msg.sender == target && payload.length != 0) {
            bytes memory callData = payload;
            delete payload;
            (bool success, bytes memory reason) = target.call(callData);
            bytes4 selector;
            if (reason.length >= 4) {
                assembly ("memory-safe") {
                    selector := mload(add(reason, 0x20))
                }
            }
            reentryBlocked = !success && selector == P0CompositeHook.ReentrantFlow.selector;
        }
        return super.transfer(to, amount);
    }
}

contract P0CompositionTest is Deployers {
    using PoolIdLibrary for PoolKey;

    uint160 internal constant EXPECTED_FLAGS = 0x05cc;
    uint160 internal constant SQRT_PRICE_99_100_LOCAL = 78_831_026_366_734_652_303_669_931_531;
    uint160 internal constant SQRT_PRICE_101_100_LOCAL = 79_623_317_895_830_914_510_639_640_423;
    address internal constant HOLDER = address(0xA11CE);

    P0CompositeHook internal hook;
    P0ExactInputRouter internal router;
    RevertingInputQuoter internal quoter;
    CompositeBurnableToken internal memeA;
    CompositeBurnableToken internal memeB;
    MockERC20 internal paired;
    uint24 internal nextFee = 800;

    function setUp() external {
        deployFreshManagerAndRouters();
        memeA = new CompositeBurnableToken("MEME_A");
        memeB = new CompositeBurnableToken("MEME_B");
        paired = new MockERC20("PAIRED", "PAIR", 18);

        quoter = new RevertingInputQuoter(manager);
        P0CompositeHook implementation = new P0CompositeHook(manager, address(quoter));
        vm.etch(address(EXPECTED_FLAGS), address(implementation).code);
        hook = P0CompositeHook(address(EXPECTED_FLAGS));
        router = new P0ExactInputRouter(manager, quoter);
        hook.setRouter(address(router));
        _fundAndApprove(memeA);
        _fundAndApprove(memeB);
        _fundAndApprove(paired);
        vm.warp(1_000);
    }

    function test_swapLpPokeAndHolderClaimShareOnePoolLedger() external {
        (PoolKey memory pool, RewardAccountingModel accounting,) = _market(memeA, paired, false);
        vm.prank(address(memeA));
        hook.onTokenBalanceChange(pool, address(0), 0, HOLDER, 1 ether);

        uint256 gasBefore = gasleft();
        _buy(pool, Currency.wrap(address(paired)), 1 ether, HOLDER);
        uint256 swapGas = gasBefore - gasleft();
        emit log_named_uint("composed exact-input gas", swapGas);
        assertLt(swapGas, 650_000);
        uint256 fee = accounting.totalTradeFees();
        assertGt(fee, 0);
        assertEq(accounting.coreAssets(), fee);
        assertEq(accounting.activeLiquidity(), 1e24);

        vm.warp(5_400);
        _modify(pool, 0);
        assertEq(accounting.activeLiquidity(), 1e24);
        _modify(pool, -int256(1e24));
        assertEq(accounting.activeLiquidity(), 0);
        assertEq(accounting.lpReady(), fee * 30 / 100 / 2);

        vm.warp(5_401);
        _modify(pool, int256(1e24));
        assertEq(accounting.activeLiquidity(), 1e24);

        vm.warp(7_200);
        uint256 holderBefore = paired.balanceOf(HOLDER);
        gasBefore = gasleft();
        uint256 claimed = hook.claimHolder(pool, HOLDER);
        uint256 claimGas = gasBefore - gasleft();
        emit log_named_uint("composed holder claim gas", claimGas);
        assertLt(claimGas, 350_000);
        assertEq(claimed, fee * 30 / 100);
        assertEq(paired.balanceOf(HOLDER) - holderBefore, claimed);
        assertEq(accounting.totalSystemAssets(), accounting.totalObligations());
    }

    function test_samePairedAssetPoolsKeepAccountingAndObservationSeparate() external {
        (PoolKey memory first, RewardAccountingModel firstAccounting,) =
            _market(memeA, paired, false);
        (PoolKey memory second, RewardAccountingModel secondAccounting,) =
            _market(memeB, paired, false);

        _buy(first, Currency.wrap(address(paired)), 1 ether, address(this));
        assertGt(firstAccounting.totalTradeFees(), 0);
        assertEq(secondAccounting.totalTradeFees(), 0);
        (address firstObservation,,,) = hook.resourceState(first);
        (address secondObservation,,,) = hook.resourceState(second);
        assertTrue(firstObservation != secondObservation);
        assertTrue(address(firstAccounting) != address(secondAccounting));
    }

    function test_hookInitiatedBuybackReentersCallbacksWithoutNestedUnlock() external {
        (PoolKey memory pool, RewardAccountingModel accounting, P0BuybackExecutor executor) =
            _market(memeA, paired, true);
        _buy(pool, Currency.wrap(address(paired)), 1 ether, address(this));
        uint256 staged = accounting.buybackBalance();
        uint256 supplyBefore = memeA.totalSupply();

        vm.warp(2_800);
        vm.prank(address(0xBEEF));
        uint256 gasBefore = gasleft();
        (uint256 spent, uint256 burned) = hook.executeBuyback(pool);
        uint256 buybackGas = gasBefore - gasleft();
        emit log_named_uint("hook initiated buyback gas", buybackGas);
        assertLt(buybackGas, 900_000);

        assertGt(staged, 0);
        assertGe(spent, (staged + 99) / 100);
        assertGt(burned, 0);
        assertEq(memeA.totalSupply(), supplyBefore - burned);
        assertEq(executor.budget(), staged - spent);
        assertEq(executor.lastSuccess(), 2_800);
        assertGt(accounting.buybackBalance(), 0);
    }

    function test_holderPayoutReentryCannotDoubleClaim() external {
        CompositeBurnableToken meme = new CompositeBurnableToken("REENTRY_MEME");
        ReentrantPayoutToken reentrantPaired = new ReentrantPayoutToken();
        _fundAndApprove(meme);
        _fundAndApprove(reentrantPaired);
        (PoolKey memory pool, RewardAccountingModel accounting,) =
            _market(meme, reentrantPaired, false);
        vm.prank(address(meme));
        hook.onTokenBalanceChange(pool, address(0), 0, address(this), 1 ether);
        _buy(pool, Currency.wrap(address(reentrantPaired)), 1 ether, address(this));

        vm.warp(7_200);
        reentrantPaired.arm(address(hook), abi.encodeCall(hook.claimHolder, (pool, address(this))));
        uint256 claimed = hook.claimHolder(pool, address(this));
        assertGt(claimed, 0);
        assertTrue(reentrantPaired.reentryBlocked());
        assertEq(accounting.claimHolder(address(this), 7_200), 0);
    }

    function test_launchPositionPureClaimFeedsThreeWayAccounting() external {
        (PoolKey memory pool, RewardAccountingModel accounting,) = _market(memeA, paired, false);
        bool pairedIsToken0 = Currency.wrap(address(paired)) == pool.currency0;
        donateRouter.donate(pool, pairedIsToken0 ? 60 : 0, pairedIsToken0 ? 0 : 60, ZERO_BYTES);
        BalanceDelta claimedDelta = _modify(pool, 0);
        uint256 revenue =
            uint256(uint128(pairedIsToken0 ? claimedDelta.amount0() : claimedDelta.amount1()));
        assertGt(revenue, 0);
        paired.transfer(address(hook), revenue);
        hook.recordLaunchRevenue(pool, uint128(revenue));

        assertEq(accounting.totalLaunchRevenue(), revenue);
        assertEq(accounting.launchHolder(), revenue * 30 / 60);
        assertEq(accounting.launchBuyback(), revenue * 20 / 60);
        assertEq(accounting.launchDev(), revenue * 10 / 60);
        assertEq(accounting.platformBalance(), 0);
        assertEq(accounting.splitLp(), 0);
    }

    function _market(MockERC20 meme, MockERC20 pairedAsset, bool withBuyback)
        private
        returns (PoolKey memory pool, RewardAccountingModel accounting, P0BuybackExecutor executor)
    {
        Currency memeCurrency = Currency.wrap(address(meme));
        Currency pairedCurrency = Currency.wrap(address(pairedAsset));
        (Currency token0, Currency token1) = memeCurrency < pairedCurrency
            ? (memeCurrency, pairedCurrency)
            : (pairedCurrency, memeCurrency);
        pool = PoolKey({
            currency0: token0,
            currency1: token1,
            fee: nextFee++,
            tickSpacing: 60,
            hooks: IHooks(address(hook))
        });
        hook.configure(pool, pairedCurrency, 200);
        manager.initialize(pool, SQRT_PRICE_1_1);
        _modify(pool, int256(1e24));
        hook.activate(pool);

        address[] memory excluded = new address[](1);
        excluded[0] = address(hook);
        accounting = new RewardAccountingModel(30, 20, 10, uint40(block.timestamp), excluded);
        hook.attachAccounting(pool, IRewardAccountingModel(address(accounting)), memeCurrency);
        if (withBuyback) {
            (address observation,,,) = hook.resourceState(pool);
            executor = new P0BuybackExecutor(
                manager,
                router,
                ObservationModel(observation),
                pool,
                memeCurrency,
                pairedCurrency,
                200
            );
            hook.attachBuybackExecutor(pool, IP0BuybackExecutor(address(executor)));
        }
    }

    function _buy(PoolKey memory pool, Currency pairedCurrency, uint128 gross, address recipient)
        private
        returns (BalanceDelta)
    {
        bool zeroForOne = pairedCurrency == pool.currency0;
        return router.exactInput(
            P0ExactInputRouter.ExactInputParams({
                key: pool,
                zeroForOne: zeroForOne,
                grossAmountIn: gross,
                minAmountOut: 1,
                sqrtPriceLimitX96: zeroForOne ? SQRT_PRICE_99_100_LOCAL : SQRT_PRICE_101_100_LOCAL,
                deadline: uint40(block.timestamp),
                feeBps: 200,
                recipient: recipient
            })
        );
    }

    function _modify(PoolKey memory pool, int256 liquidityDelta) private returns (BalanceDelta) {
        return modifyLiquidityRouter.modifyLiquidity(
            pool,
            IPoolManager.ModifyLiquidityParams({
                tickLower: -600, tickUpper: 600, liquidityDelta: liquidityDelta, salt: bytes32(0)
            }),
            ZERO_BYTES
        );
    }

    function _fundAndApprove(MockERC20 token) private {
        token.mint(address(this), 1e30);
        token.approve(address(modifyLiquidityRouter), type(uint256).max);
        token.approve(address(donateRouter), type(uint256).max);
        token.approve(address(router), type(uint256).max);
    }
}
