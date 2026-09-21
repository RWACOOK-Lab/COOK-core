// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IHooks } from "v4-core/src/interfaces/IHooks.sol";
import { IPoolManager } from "v4-core/src/interfaces/IPoolManager.sol";
import { BalanceDelta } from "v4-core/src/types/BalanceDelta.sol";
import { Currency, CurrencyLibrary } from "v4-core/src/types/Currency.sol";
import { PoolKey } from "v4-core/src/types/PoolKey.sol";
import { MockERC20 } from "solmate/src/test/utils/mocks/MockERC20.sol";
import { Deployers } from "v4-core/test/utils/Deployers.sol";
import { FeeMath } from "../../src/experiments/FeeMath.sol";
import { P0CompositeHook } from "../../src/experiments/P0CompositeHook.sol";
import { P0ExactInputRouter } from "../../src/experiments/P0ExactInputRouter.sol";
import { RevertingInputQuoter } from "../../src/experiments/RevertingInputQuoter.sol";

contract ReentrantSettlementToken is MockERC20 {
    address internal target;
    bytes internal payload;
    bool public reentryBlocked;

    constructor() MockERC20("REENTRANT", "RE", 18) { }

    function arm(address target_, bytes calldata payload_) external {
        target = target_;
        payload = payload_;
    }

    function transferFrom(address from, address to, uint256 amount) public override returns (bool) {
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
            reentryBlocked = !success && selector == P0ExactInputRouter.ReentrantCall.selector;
        }
        return super.transferFrom(from, to, amount);
    }
}

contract P0ExactInputRouterTest is Deployers {
    using CurrencyLibrary for Currency;

    uint160 internal constant EXPECTED_FLAGS = 0x05cc;
    uint160 internal constant SQRT_PRICE_99_100_LOCAL = 78_831_026_366_734_652_303_669_931_531;
    uint160 internal constant SQRT_PRICE_101_100_LOCAL = 79_623_317_895_830_914_510_639_640_423;

    RevertingInputQuoter internal quoter;
    P0CompositeHook internal hook;
    P0ExactInputRouter internal router;
    uint24 internal nextLpFee = 501;

    function setUp() external {
        deployFreshManagerAndRouters();
        deployMintAndApprove2Currencies();
        quoter = new RevertingInputQuoter(manager);

        P0CompositeHook implementation = new P0CompositeHook(manager, address(quoter));
        address flaggedAddress = address(EXPECTED_FLAGS);
        vm.etch(flaggedAddress, address(implementation).code);
        hook = P0CompositeHook(flaggedAddress);

        router = new P0ExactInputRouter(manager, quoter);
        hook.setRouter(address(router));
        MockERC20(Currency.unwrap(currency0)).approve(address(router), type(uint256).max);
        MockERC20(Currency.unwrap(currency1)).approve(address(router), type(uint256).max);
    }

    function test_feeMatrixForBuysAndSellsInBothTokenOrders() external {
        uint16[3] memory rates = [uint16(100), 200, 300];
        for (uint256 i; i < rates.length; ++i) {
            _assertBuy(rates[i], currency0);
            _assertBuy(rates[i], currency1);
            _assertSell(rates[i], currency0);
            _assertSell(rates[i], currency1);
        }
    }

    function test_partialBuySettlesActualSpendAndLeavesRefundWithPayer() external {
        PoolKey memory pool = _createPool(200, currency0);
        uint256 gross = 1 ether;
        uint256 payerBefore = currency0.balanceOf(address(this));
        uint256 routerBefore = currency0.balanceOf(address(router));

        BalanceDelta delta = router.exactInput(
            _params(pool, true, uint128(gross), 1, SQRT_PRICE_99_100_LOCAL, 200, address(this))
        );

        uint256 spent = uint256(uint128(-delta.amount0()));
        assertLt(spent, gross);
        assertEq(payerBefore - currency0.balanceOf(address(this)), spent);
        assertEq(currency0.balanceOf(address(router)), routerBefore);
    }

    function test_protocolFeeComposesWithHookFeeAndAtomicPreview() external {
        PoolKey memory pool = _createPool(300, currency0);
        vm.prank(feeController);
        manager.setProtocolFee(pool, 1_000);

        uint256 hookBefore = currency0.balanceOf(address(hook));
        BalanceDelta delta = router.exactInput(
            _params(pool, true, 1 ether, 1, SQRT_PRICE_99_100_LOCAL, 300, address(this))
        );
        uint256 spent = uint256(uint128(-delta.amount0()));
        uint256 hookFee = currency0.balanceOf(address(hook)) - hookBefore;

        FeeMath.BuyResult memory result = FeeMath.settleBuy(1 ether, spent - hookFee, 300);
        assertEq(result.spent, spent);
        assertEq(result.fee, hookFee);
        assertGt(hookFee, 0);
        assertGt(manager.protocolFeesAccrued(currency0), 0);
        assertLe(spent, 1 ether);
    }

    function test_zeroOutputIsRejectedBeforeSettlement() external {
        PoolKey memory pool = _createPool(100, currency0);
        uint256 payerBefore = currency0.balanceOf(address(this));
        vm.expectRevert(P0ExactInputRouter.InvalidSwap.selector);
        router.exactInput(_params(pool, true, 100, 0, SQRT_PRICE_1_1 - 1, 100, address(this)));
        assertEq(currency0.balanceOf(address(this)), payerBefore);
    }

    function test_deadlineMinimumOutputAndZeroRecipientRevertAtomically() external {
        PoolKey memory expiredPool = _createPool(100, currency0);
        vm.warp(100);
        vm.expectRevert(P0ExactInputRouter.DeadlineExpired.selector);
        router.exactInput(
            _params(expiredPool, true, 1e15, 1, SQRT_PRICE_99_100_LOCAL, 100, address(this), 99)
        );

        PoolKey memory minOutPool = _createPool(200, currency0);
        vm.expectPartialRevert(P0ExactInputRouter.InsufficientOutput.selector);
        router.exactInput(
            _params(
                minOutPool,
                true,
                1e15,
                type(uint128).max,
                SQRT_PRICE_99_100_LOCAL,
                200,
                address(this)
            )
        );

        PoolKey memory recipientPool = _createPool(300, currency0);
        vm.expectRevert(P0ExactInputRouter.InvalidRecipient.selector);
        router.exactInput(
            _params(recipientPool, true, 1e15, 1, SQRT_PRICE_99_100_LOCAL, 300, address(0))
        );
    }

    function test_batchUsesSamePayerAndLeavesNoRouterBalance() external {
        PoolKey memory first = _createPool(100, currency0);
        PoolKey memory second = _createPool(200, currency1);
        P0ExactInputRouter.ExactInputParams[] memory calls =
            new P0ExactInputRouter.ExactInputParams[](2);
        calls[0] = _params(first, true, 1e15, 1, SQRT_PRICE_99_100_LOCAL, 100, address(this));
        calls[1] = _params(second, false, 1e15, 1, SQRT_PRICE_101_100_LOCAL, 200, address(this));

        BalanceDelta[] memory deltas = router.batchExactInput(calls);
        assertEq(deltas.length, 2);
        assertLt(deltas[0].amount0(), 0);
        assertLt(deltas[1].amount1(), 0);
        assertEq(currency0.balanceOf(address(router)), 0);
        assertEq(currency1.balanceOf(address(router)), 0);
    }

    function test_onlyManagerMayEnterSettlementCallback() external {
        vm.expectRevert(P0ExactInputRouter.OnlyPoolManager.selector);
        router.unlockCallback(bytes("forged"));
    }

    function test_tokenCallbackCannotReenterRouter() external {
        ReentrantSettlementToken malicious = new ReentrantSettlementToken();
        malicious.mint(address(this), 10 ether);
        Currency maliciousCurrency = Currency.wrap(address(malicious));
        Currency other = maliciousCurrency == currency0 ? currency1 : currency0;
        (Currency token0, Currency token1) =
            maliciousCurrency < other ? (maliciousCurrency, other) : (other, maliciousCurrency);
        PoolKey memory pool = PoolKey({
            currency0: token0,
            currency1: token1,
            fee: nextLpFee++,
            tickSpacing: 1,
            hooks: IHooks(address(hook))
        });
        malicious.approve(address(modifyLiquidityRouter), type(uint256).max);
        malicious.approve(address(router), type(uint256).max);
        hook.configure(pool, maliciousCurrency, 200);
        manager.initialize(pool, SQRT_PRICE_1_1);
        modifyLiquidityRouter.modifyLiquidity(pool, LIQUIDITY_PARAMS, ZERO_BYTES);

        bool zeroForOne = maliciousCurrency == token0;
        P0ExactInputRouter.ExactInputParams memory params = _params(
            pool,
            zeroForOne,
            1e15,
            1,
            zeroForOne ? SQRT_PRICE_99_100_LOCAL : SQRT_PRICE_101_100_LOCAL,
            200,
            address(this)
        );
        malicious.arm(address(router), abi.encodeCall(router.exactInput, (params)));

        router.exactInput(params);
        assertTrue(malicious.reentryBlocked());
    }

    function _assertBuy(uint16 feeBps, Currency paired) private {
        PoolKey memory pool = _createPool(feeBps, paired);
        bool zeroForOne = paired == currency0;
        uint160 limit = zeroForOne ? SQRT_PRICE_99_100_LOCAL : SQRT_PRICE_101_100_LOCAL;
        uint256 hookBefore = paired.balanceOf(address(hook));
        BalanceDelta delta =
            router.exactInput(_params(pool, zeroForOne, 1e15, 1, limit, feeBps, address(this)));
        uint256 spent = uint256(uint128(-(zeroForOne ? delta.amount0() : delta.amount1())));
        uint256 fee = paired.balanceOf(address(hook)) - hookBefore;
        FeeMath.BuyResult memory result = FeeMath.settleBuy(spent, spent - fee, feeBps);
        assertEq(result.fee, fee);
        assertEq(result.spent, spent);
    }

    function _assertSell(uint16 feeBps, Currency paired) private {
        PoolKey memory pool = _createPool(feeBps, paired);
        bool zeroForOne = paired == currency1;
        uint160 limit = zeroForOne ? SQRT_PRICE_99_100_LOCAL : SQRT_PRICE_101_100_LOCAL;
        uint256 hookBefore = paired.balanceOf(address(hook));
        BalanceDelta delta =
            router.exactInput(_params(pool, zeroForOne, 1e15, 1, limit, feeBps, address(this)));
        uint256 netOutput = uint256(uint128(zeroForOne ? delta.amount1() : delta.amount0()));
        uint256 fee = paired.balanceOf(address(hook)) - hookBefore;
        (, uint256 expectedNet) = FeeMath.settleSell(netOutput + fee, feeBps);
        assertEq(netOutput, expectedNet);
    }

    function _createPool(uint16 feeBps, Currency paired) private returns (PoolKey memory pool) {
        pool = PoolKey({
            currency0: currency0,
            currency1: currency1,
            fee: nextLpFee++,
            tickSpacing: 1,
            hooks: IHooks(address(hook))
        });
        hook.configure(pool, paired, feeBps);
        manager.initialize(pool, SQRT_PRICE_1_1);
        modifyLiquidityRouter.modifyLiquidity(pool, LIQUIDITY_PARAMS, ZERO_BYTES);
    }

    function _params(
        PoolKey memory pool,
        bool zeroForOne,
        uint128 gross,
        uint128 minOut,
        uint160 limit,
        uint16 feeBps,
        address recipient
    ) private view returns (P0ExactInputRouter.ExactInputParams memory) {
        return _params(
            pool, zeroForOne, gross, minOut, limit, feeBps, recipient, uint40(block.timestamp)
        );
    }

    function _params(
        PoolKey memory pool,
        bool zeroForOne,
        uint128 gross,
        uint128 minOut,
        uint160 limit,
        uint16 feeBps,
        address recipient,
        uint40 deadline
    ) private pure returns (P0ExactInputRouter.ExactInputParams memory params) {
        params = P0ExactInputRouter.ExactInputParams({
                key: pool,
                zeroForOne: zeroForOne,
                grossAmountIn: gross,
                minAmountOut: minOut,
                sqrtPriceLimitX96: limit,
                deadline: deadline,
                feeBps: feeBps,
                recipient: recipient
            });
    }
}
