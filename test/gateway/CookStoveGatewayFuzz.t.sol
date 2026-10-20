// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { GatewayFixture } from "./GatewayFixture.sol";
import { IStoveRouter } from "../../src/interfaces/IStoveRouter.sol";
import { MockERC20 } from "./mocks/MockERC20.sol";
import { CookStoveGateway } from "../../src/CookStoveGateway.sol";

contract CookStoveGatewayFuzzTest is GatewayFixture {
    function testFuzzRemovedAssetRejectsQuoteAndReaddingRestores(
        bool buy,
        bool secondStable,
        uint128 rawSpend,
        uint128 rawOutput,
        uint128 rawRefund
    ) public {
        uint256 spend = bound(rawSpend, 1, 1e24);
        uint256 output = bound(rawOutput, 1, 1e24);
        uint256 refund = bound(rawRefund, 0, 1e24);
        MockERC20 selected = secondStable ? assetSecond : asset;
        IStoveRouter.Quote memory q = _quoteWithAsset(buy, selected, spend, output);
        bytes memory signature = _sign(q);
        gateway.setAssetSupported(address(selected), false);
        _failWith(q, signature, spend + refund, output, CookStoveGateway.UnsupportedAsset.selector);
        gateway.setAssetSupported(address(selected), true);
        _success(alice, q, spend + refund, output, spend, output);
    }

    function testFuzzBudgetFeeRefundAndHistoricalIsolation(
        bool buy,
        bool secondStable,
        uint128 rawSpend,
        uint128 rawOutput,
        uint128 rawRefund,
        uint128 rawFee,
        uint128 rawDonation,
        uint128 rawMinimum
    ) public {
        uint256 spend = bound(rawSpend, 1, 1e24);
        uint256 output = bound(rawOutput, 1, 1e24);
        uint256 refund = bound(rawRefund, 0, 1e24);
        uint256 fee = bound(rawFee, 0, 1e23);
        uint256 donation = bound(rawDonation, 0, 1e24);
        uint256 minimum = bound(rawMinimum, 1, output);
        asset.mint(address(gateway), donation);
        assetSecond.mint(address(gateway), donation + 2);
        stock.mint(address(gateway), donation + 1);
        IStoveRouter.Quote memory q =
            _quoteWithAsset(buy, secondStable ? assetSecond : asset, spend, output);
        q.feeAmount = fee;
        uint256 actualSpend = spend + (buy ? fee : 0);
        _success(alice, q, actualSpend + refund, minimum, actualSpend, output);
    }

    function testFuzzDecimalsAreNeverRescaled(
        bool buy,
        bool fractionalStock,
        bool secondStable,
        uint64 units,
        uint64 shares,
        uint64 refund
    ) public {
        stock = new MockERC20("stock", fractionalStock ? 18 : 0);
        _fund(alice);
        MockERC20 selected = secondStable ? assetSecond : asset;
        uint256 stableAmount = bound(units, 1, 1e6) * 10 ** selected.decimals();
        uint256 stockAmount = bound(shares, 1, 1e6) * 10 ** stock.decimals();
        uint256 rawRefund = bound(refund, 0, 1e6);
        uint256 input = buy ? stableAmount : stockAmount;
        uint256 output = buy ? stockAmount : stableAmount;
        _success(
            alice,
            _quoteWithAsset(buy, selected, input, output),
            input + rawRefund,
            output,
            input,
            output
        );
    }

    function testFuzzMinimumOutputFailureIsAtomic(
        bool buy,
        bool secondStable,
        uint128 rawSpend,
        uint128 rawOutput,
        uint128 rawRefund
    ) public {
        uint256 spend = bound(rawSpend, 1, 1e24);
        uint256 output = bound(rawOutput, 1, 1e24);
        uint256 refund = bound(rawRefund, 0, 1e24);
        IStoveRouter.Quote memory q =
            _quoteWithAsset(buy, secondStable ? assetSecond : asset, spend, output);
        _fail(q, _sign(q), spend + refund, output + 1);
    }

    function testFuzzRouterCannotBurnHistoricalInput(
        bool buy,
        bool secondStable,
        uint128 rawSpend,
        uint128 rawRefund,
        uint128 rawDonation
    ) public {
        uint256 spend = bound(rawSpend, 1, 1e24);
        uint256 refund = bound(rawRefund, 0, 1e24);
        uint256 donation = bound(rawDonation, 1, 1e24);
        MockERC20 selected = secondStable ? assetSecond : asset;
        (buy ? selected : stock).mint(address(gateway), donation);
        router.configureAttacks(refund + 1, 0, 0, false, false);
        IStoveRouter.Quote memory q = _quoteWithAsset(buy, selected, spend, 1);
        _fail(q, _sign(q), spend + refund, 1);
    }
}
