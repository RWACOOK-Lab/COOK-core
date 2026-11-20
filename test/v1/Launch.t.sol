// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { PoolId } from "@uniswap/v4-core/src/types/PoolId.sol";
import { IPoolManager } from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import { StateLibrary } from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import { TickMath } from "@uniswap/v4-core/src/libraries/TickMath.sol";
import { Vm } from "forge-std/Vm.sol";
import { V1Fixture } from "./V1Fixture.sol";
import { Address } from "@openzeppelin/contracts/utils/Address.sol";
import { MockSPCX } from "../../src/mocks/MockSPCX.sol";
import { CookV1Factory } from "../../src/v1/CookV1Factory.sol";
import { CookV1Token } from "../../src/v1/CookV1Token.sol";
import { CookV1Vault } from "../../src/v1/CookV1Vault.sol";
import { LaunchMath } from "../../src/v1/LaunchMath.sol";

contract FaultyStock {
    function decimals() external pure returns (uint8) {
        return 18;
    }

    function balanceOf(address) external pure returns (uint256) {
        revert("stock balance unavailable");
    }
}

contract RejectNative {
    function claim(CookV1Factory factory) external {
        factory.claimIssuanceFees();
    }
}

contract LaunchTest is V1Fixture {
    using StateLibrary for IPoolManager;

    function test_candidatePriceAlignmentIntegerBounds() external pure {
        LaunchMath.Template memory t = LaunchMath.Template(
            60, 60_000, -300_000, 120_000, 61, 1 ether, 1, 100_000_000_000_000
        );
        uint256 q96 = 1 << 96;
        uint256 largestRequiredBps;
        // Within each aligned step the effective price is fixed and the ratio decreases with target.
        for (int24 tick = t.minStartTick; tick <= t.maxStartTick; tick += t.tickSpacing) {
            uint256 last = TickMath.getSqrtPriceAtTick(tick + t.tickSpacing) - 1;
            uint256 direct = TickMath.getSqrtPriceAtTick(tick);
            uint256 reciprocal = q96 * q96 / TickMath.getSqrtPriceAtTick(-tick);
            for (uint256 order; order < 2; ++order) {
                uint256 ratio = (order == 0 ? direct : reciprocal) * q96 / last;
                uint256 required = 10_000 - ratio * ratio * 10_000 / (q96 * q96);
                if (required > largestRequiredBps) largestRequiredBps = required;
            }
        }
        assertEq(largestRequiredBps, 60);
        uint128[3] memory supply =
            [uint128(21_000_000 ether), 1_000_000_000 ether, 10_000_000_000 ether];
        for (uint256 i; i < supply.length; ++i) {
            for (uint256 order; order < 2; ++order) {
                for (uint256 edge; edge < 2; ++edge) {
                    int24 start = edge == 0 ? t.minStartTick : t.maxStartTick;
                    LaunchMath.PoolInput memory input = LaunchMath.PoolInput(
                        order == 0 ? HIGH_STOCK : LOW_STOCK,
                        10_000,
                        TickMath.getSqrtPriceAtTick(start + t.tickSpacing) - 1
                    );
                    LaunchMath.PoolPreview memory p =
                        LaunchMath.preview(t, address(0x20000), 10_000, input, supply[i]);
                    assertEq(order == 0 ? p.tickLower : -p.tickUpper, start);
                    assertEq(p.expectedDeposited + p.dust, supply[i]);
                }
            }
        }
    }

    function test_launchCreatedStocksMatchSameCallPoolRegistrationOrder() external {
        for (uint256 size = 1; size <= 2; ++size) {
            CookV1Factory.LaunchParams memory p = _params(size == 2);
            p.salt = bytes32(size);
            p.pools[0].stock = HIGH_STOCK;
            if (size == 2) p.pools[1].stock = LOW_STOCK;
            vm.recordLogs();
            (CookV1Token token, LaunchMath.PoolPreview[] memory pools) = _launch(factory, p);
            Vm.Log[] memory logs = vm.getRecordedLogs();
            uint256 launchCount;
            uint256 registered;
            for (uint256 i; i < logs.length; ++i) {
                if (logs[i].emitter != address(factory)) continue;
                if (logs[i].topics[0] == CookV1Factory.LaunchCreated.selector) {
                    (,,,,,,,, address[] memory stocks) = abi.decode(
                        logs[i].data,
                        (
                            string,
                            string,
                            uint128,
                            uint24,
                            uint16,
                            uint16,
                            uint16,
                            bytes32,
                            address[]
                        )
                    );
                    assertEq(stocks.length, size);
                    assertEq(logs[i].topics[1], bytes32(uint256(uint160(address(token)))));
                    for (uint256 j; j < size; ++j) {
                        assertEq(stocks[j], p.pools[j].stock);
                    }
                    ++launchCount;
                }
                if (logs[i].topics[0] == CookV1Factory.PoolRegistered.selector) {
                    assertEq(launchCount, 1);
                    assertEq(logs[i].topics[1], PoolId.unwrap(pools[registered].poolId));
                    assertEq(logs[i].topics[2], bytes32(uint256(uint160(address(token)))));
                    assertEq(
                        logs[i].topics[3], bytes32(uint256(uint160(p.pools[registered].stock)))
                    );
                    ++registered;
                }
            }
            assertEq(launchCount, 1);
            assertEq(registered, size);
        }
    }

    function test_singleLaunchAllSupplyAndFeeTiersAndBothSortOrders() external {
        uint64[3] memory supplies = [uint64(21_000_000), 1_000_000_000, 10_000_000_000];
        for (uint256 i; i < supplies.length; ++i) {
            CookV1Factory.LaunchParams memory p = _params(false);
            p.wholeSupply = supplies[i];
            p.lpFee = uint24((i + 1) * 10_000);
            p.pools[0].stock = i % 2 == 0 ? LOW_STOCK : HIGH_STOCK;
            (CookV1Token token, LaunchMath.PoolPreview[] memory previews) = _launch(factory, p);
            assertEq(token.decimals(), 18);
            assertEq(token.initialSupply(), uint256(supplies[i]) * 1 ether);
            assertEq(token.totalSupply() + previews[0].dust, token.initialSupply());
            _firstBuy(token, previews[0], p.pools[0].stock);
        }
        assertEq(factory.nativeIssuanceFeesAccrued(), 3 * FEE);
    }

    function test_dualLaunch70_30And90_10AndFirstBuyBothPools() external {
        CookV1Factory.LaunchParams memory p = _params(true);
        for (uint256 i; i < 2; ++i) {
            p.salt = bytes32(i);
            p.pools[0].weightBps = i == 0 ? 7000 : 9000;
            p.pools[1].weightBps = 10_000 - p.pools[0].weightBps;
            (CookV1Token meme, LaunchMath.PoolPreview[] memory previews) = _launch(factory, p);
            assertEq(previews[0].inventory, meme.initialSupply() * p.pools[0].weightBps / 10_000);
            assertEq(previews[0].inventory + previews[1].inventory, meme.initialSupply());
            assertEq(meme.totalSupply() + previews[0].dust + previews[1].dust, meme.initialSupply());
            for (uint256 j; j < 2; ++j) {
                assertEq(previews[j].key.fee, p.lpFee);
                _firstBuy(meme, previews[j], p.pools[j].stock);
            }
        }
        assertEq(factory.nativeIssuanceFeesAccrued(), 2 * FEE);
    }

    function test_preinitializedSecondPoolAllowsSameCreatorToChangeSalt() external {
        CookV1Factory.LaunchParams memory p = _params(true);
        (address oldMeme,, LaunchMath.PoolPreview[] memory previews) =
            factory.previewLaunch(address(this), p);
        manager.initialize(previews[1].key, previews[1].sqrtPriceX96);
        uint256 nextTokenId = lpm.nextTokenId();
        vm.expectRevert(
            abi.encodeWithSelector(
                CookV1Factory.PoolAlreadyInitialized.selector, previews[1].poolId
            )
        );
        factory.createLaunch{ value: FEE }(p);
        _assertRollback(oldMeme, previews[0].poolId, nextTokenId);

        p.salt = bytes32(uint256(17));
        (CookV1Token newMeme,) = _launch(factory, p);
        assertNotEq(address(newMeme), oldMeme);
        assertEq(factory.nativeIssuanceFeesAccrued(), FEE);
    }

    function test_failedSecondPoolRollsBackFirstPoolAndFee() external {
        CookV1Factory.LaunchParams memory p = _params(true);
        p.pools[1].stock = address(new FaultyStock());
        (address meme,, LaunchMath.PoolPreview[] memory previews) =
            factory.previewLaunch(address(this), p);
        uint256 nextTokenId = lpm.nextTokenId();
        vm.expectRevert(bytes("stock balance unavailable"));
        factory.createLaunch{ value: FEE }(p);
        _assertRollback(meme, previews[0].poolId, nextTokenId);
        (uint160 sqrtPriceX96,,,) = manager.getSlot0(previews[1].poolId);
        assertEq(sqrtPriceX96, 0);
    }

    function test_perPoolDustAtLimitAndOneUnitAbove() external {
        CookV1Factory.LaunchParams memory p = _params(false);
        (,, LaunchMath.PoolPreview[] memory previews) = factory.previewLaunch(address(this), p);
        uint128 dust = previews[0].dust;
        assertGt(dust, 1);
        launchTemplate.maxDust = dust;
        _launch(_deployFactory(FEE, address(this), PLATFORM), p);
        launchTemplate.maxDust = dust - 1;
        CookV1Factory strictFactory = _deployFactory(FEE, address(this), PLATFORM);
        address predicted = strictFactory.predictTokenAddress(address(this), p);
        vm.expectRevert(
            abi.encodeWithSelector(LaunchMath.ExcessDust.selector, p.pools[0].stock, dust, dust - 1)
        );
        strictFactory.createLaunch{ value: FEE }(p);
        assertEq(predicted.code.length, 0);
        assertEq(strictFactory.nativeIssuanceFeesAccrued(), 0);
    }

    function test_dualLaunchDustLimitIsCheckedIndependentlyForEachPool() external {
        CookV1Factory.LaunchParams memory p = _params(true);
        for (uint256 i; i < 2; ++i) {
            p.pools[i].targetSqrtStockPerMemeX96 = TickMath.getSqrtPriceAtTick(-270_010);
            p.pools[1 - i].targetSqrtStockPerMemeX96 = TickMath.getSqrtPriceAtTick(0);
            (,, LaunchMath.PoolPreview[] memory previews) = factory.previewLaunch(address(this), p);
            uint128 dust = previews[i].dust;
            assertGt(dust, previews[1 - i].dust);
            launchTemplate.maxDust = dust - 1;
            CookV1Factory strictFactory = _deployFactory(FEE, address(this), PLATFORM);
            vm.expectRevert(
                abi.encodeWithSelector(
                    LaunchMath.ExcessDust.selector, p.pools[i].stock, dust, dust - 1
                )
            );
            strictFactory.createLaunch{ value: FEE }(p);
            assertEq(strictFactory.nativeIssuanceFeesAccrued(), 0);
        }
    }

    function test_dualLaunchRevertsOnUnexplainedBalanceChangeEvenWithDustAllowance() external {
        CookV1Factory.LaunchParams memory p = _params(true);
        (address meme,, LaunchMath.PoolPreview[] memory previews) =
            factory.previewLaunch(address(this), p);
        bytes[] memory reportedBalances = new bytes[](2);
        reportedBalances[0] = abi.encode(uint256(1));
        reportedBalances[1] = abi.encode(uint256(0));
        vm.mockCalls(
            p.pools[1].stock,
            abi.encodeWithSignature("balanceOf(address)", factory.vault()),
            reportedBalances
        );
        uint256 nextTokenId = lpm.nextTokenId();
        vm.expectRevert(
            abi.encodeWithSelector(CookV1Vault.SettlementMismatch.selector, previews[1].poolId)
        );
        factory.createLaunch{ value: FEE }(p);
        _assertRollback(meme, previews[0].poolId, nextTokenId);
    }

    function test_vaultRejectsOneUnitLessThanExpectedEvenWithinDustLimit() external {
        CookV1Factory.LaunchParams memory p = _params(false);
        (CookV1Token meme, LaunchMath.PoolPreview[] memory previews) = _launch(factory, p);
        _firstBuy(meme, previews[0], LOW_STOCK);
        uint128 inventory = 100 ether;
        CookV1Vault vault = factory.vault();
        meme.transfer(address(vault), inventory);
        LaunchMath.PoolPreview memory incorrect =
            LaunchMath.preview(launchTemplate, address(meme), 30_000, p.pools[0], inventory);
        assertGt(incorrect.dust, 0);
        assertLt(incorrect.dust, incorrect.dustLimit);
        // Simulate an incorrect preview reporting one extra MEME base unit of principal.
        ++incorrect.expectedDeposited;
        --incorrect.dust;
        vm.prank(address(factory));
        vm.expectRevert(
            abi.encodeWithSelector(CookV1Vault.SettlementMismatch.selector, incorrect.poolId)
        );
        vault.openPool(address(meme), LOW_STOCK, incorrect);
        assertEq(meme.balanceOf(address(vault)), inventory);
        (uint160 sqrtPriceX96,,,) = manager.getSlot0(incorrect.poolId);
        assertEq(sqrtPriceX96, 0);
    }

    function test_singleBUsesItsOwnTarget() external {
        CookV1Factory.LaunchParams memory p = _params(false);
        p.pools[0] = LaunchMath.PoolInput(HIGH_STOCK, 10_000, TickMath.getSqrtPriceAtTick(-39_122));
        (, LaunchMath.PoolPreview[] memory previews) = _launch(factory, p);
        assertEq(factory.vault().getPool(previews[0].poolId).stock, HIGH_STOCK);
        assertEq(previews[0].tickLower, -39_180);
    }

    function test_sameTickerIsAddressScoped() external {
        CookV1Factory.LaunchParams memory p = _params(true);
        MockSPCX a = new MockSPCX("First", "STK", 18);
        MockSPCX b = new MockSPCX("Second", "STK", 18);
        p.pools[0].stock = address(a);
        p.pools[1].stock = address(b);
        (, LaunchMath.PoolPreview[] memory previews) = _launch(factory, p);
        assertEq(a.symbol(), b.symbol());
        assertNotEq(PoolId.unwrap(previews[0].poolId), PoolId.unwrap(previews[1].poolId));
        assertEq(factory.vault().getPool(previews[0].poolId).stock, address(a));
        assertEq(factory.vault().getPool(previews[1].poolId).stock, address(b));
    }

    function test_invalidUtf8AndControlBytesRejectAndUnicodeIsPreserved() external {
        CookV1Factory.LaunchParams memory p = _params(false);
        p.name = string(bytes.concat(hex"c080"));
        _invalidParams(p, CookV1Factory.InvalidMetadata.selector);
        p.name = string(bytes.concat(hex"eda080"));
        _invalidParams(p, CookV1Factory.InvalidMetadata.selector);
        p.name = string(bytes.concat(hex"f4908080"));
        _invalidParams(p, CookV1Factory.InvalidMetadata.selector);
        p.name = unicode"猫咪 🐈";
        p.symbol = string(hex"43004b");
        _invalidParams(p, CookV1Factory.InvalidMetadata.selector);
        p.symbol = unicode"猫";
        (CookV1Token meme,) = _launch(factory, p);
        assertEq(meme.name(), p.name);
        assertEq(meme.symbol(), p.symbol);
    }

    function test_rejectInvalidDecimalsInEitherPosition() external {
        CookV1Factory.LaunchParams memory p = _params(true);
        for (uint256 i; i < 2; ++i) {
            address stock = p.pools[i].stock;
            for (uint8 decimals_ = 6; decimals_ <= 8; decimals_ += 2) {
                p.pools[i].stock = address(new MockSPCX("Other", "STK", decimals_));
                _invalidStock(p, p.pools[i].stock);
            }
            p.pools[i].stock = address(new MockSPCX("Invalid", "STK", 18));
            vm.mockCall(p.pools[i].stock, abi.encodeWithSignature("decimals()"), hex"12");
            _invalidStock(p, p.pools[i].stock);
            vm.mockCallRevert(
                p.pools[i].stock, abi.encodeWithSignature("decimals()"), bytes("decimals failure")
            );
            _invalidStock(p, p.pools[i].stock);
            p.pools[i].stock = stock;
        }
    }

    function test_invalidParamsRejectedInPreviewAndCreate() external {
        CookV1Factory.LaunchParams memory p = _params(true);
        p.wholeSupply = 100_000_000;
        _invalidParams(p, CookV1Factory.InvalidSupply.selector);
        p.wholeSupply = 1_000_000_000;
        p.lpFee = 3000;
        _invalidParams(p, CookV1Factory.InvalidLpFee.selector);
        p.lpFee = 20_000;
        p.dev = address(0);
        _invalidParams(p, CookV1Factory.InvalidRecipient.selector);
        p.dev = DEV;
        ++p.devBps;
        _invalidParams(p, CookV1Factory.InvalidAllocation.selector);
        --p.devBps;
        ++p.pools[1].weightBps;
        _invalidParams(p, CookV1Factory.InvalidWeights.selector);
        --p.pools[1].weightBps;
        p.pools[1].stock = p.pools[0].stock;
        _invalidParams(p, CookV1Factory.InvalidAssets.selector);
        p.pools[1].stock = HIGH_STOCK;
        p.pools[0].targetSqrtStockPerMemeX96 = TickMath.MIN_SQRT_PRICE;
        vm.expectRevert(abi.encodeWithSelector(LaunchMath.InvalidTargetPrice.selector, LOW_STOCK));
        factory.previewLaunch(address(this), p);
        vm.expectRevert(abi.encodeWithSelector(LaunchMath.InvalidTargetPrice.selector, LOW_STOCK));
        factory.createLaunch{ value: FEE }(p);
    }

    function test_issuanceFeesExactAndRoleHandoff() external {
        CookV1Factory.LaunchParams memory p = _params(true);
        vm.expectRevert(
            abi.encodeWithSelector(CookV1Factory.IncorrectIssuanceFee.selector, FEE, FEE - 1)
        );
        factory.createLaunch{ value: FEE - 1 }(p);
        vm.expectRevert(
            abi.encodeWithSelector(CookV1Factory.IncorrectIssuanceFee.selector, FEE, FEE + 1)
        );
        factory.createLaunch{ value: FEE + 1 }(p);
        (CookV1Token token,) = _launch(factory, p);
        assertEq(token.balanceOf(address(this)), 0);

        vm.prank(PLATFORM);
        factory.setTradeFeeRecipient(address(this));
        address newRecipient = makeAddr("issuance beneficiary");
        factory.setIssuanceFeeRecipient(newRecipient);
        assertEq(factory.tradeFeeRecipient(), address(this));
        vm.expectRevert(CookV1Factory.Unauthorized.selector);
        factory.claimIssuanceFees();
        p.salt = bytes32(uint256(11));
        _launch(factory, p);
        vm.prank(newRecipient);
        assertEq(factory.claimIssuanceFees(), FEE * 2);
        assertEq(newRecipient.balance, FEE * 2);
        assertEq(factory.nativeIssuanceFeesAccrued(), 0);
        vm.prank(newRecipient);
        assertEq(factory.claimIssuanceFees(), 0);
    }

    function test_issuanceRejectingRecipientKeepsBalance() external {
        RejectNative recipient = new RejectNative();
        factory.setIssuanceFeeRecipient(address(recipient));
        _launch(factory, _params(false));
        vm.expectRevert(Address.FailedInnerCall.selector);
        recipient.claim(factory);
        assertEq(factory.nativeIssuanceFeesAccrued(), FEE);
        assertEq(address(factory).balance, FEE);
    }

    function test_explicitZeroAndDifferentFee() external {
        CookV1Factory freeFactory = _deployFactory(0, PLATFORM, PLATFORM);
        CookV1Factory.LaunchParams memory p = _params(true);
        vm.expectRevert(abi.encodeWithSelector(CookV1Factory.IncorrectIssuanceFee.selector, 0, 1));
        freeFactory.createLaunch{ value: 1 }(p);
        _launch(freeFactory, p);
        _launch(freeFactory, _params(false));
        assertEq(freeFactory.nativeIssuanceFeesAccrued(), 0);
        CookV1Factory customFactory = _deployFactory(42, PLATFORM, PLATFORM);
        _launch(customFactory, p);
        assertEq(customFactory.nativeIssuanceFeesAccrued(), 42);
    }

    function test_custodyCannotTransferOrUsePositionByAnotherAccount() external {
        (CookV1Token meme, LaunchMath.PoolPreview[] memory previews) =
            _launch(factory, _params(false));
        CookV1Vault vault = factory.vault();
        uint256 id = vault.getPool(previews[0].poolId).tokenId;
        vm.expectRevert();
        lpm.transferFrom(address(vault), address(this), id);
        vm.expectRevert();
        lpm.approve(address(this), id);
        vm.expectRevert(CookV1Vault.Unauthorized.selector);
        vault.openPool(address(meme), LOW_STOCK, previews[0]);
        assertEq(lpm.ownerOf(id), address(vault));
    }

    function testFuzz_previewAndMintHaveIdenticalIntegerSettlement(int24 tick, uint16 weight)
        external
    {
        CookV1Factory.LaunchParams memory p = _params(true);
        tick = int24(bound(tick, -300_000, 120_000));
        weight = uint16(bound(weight, 1, 9999));
        p.pools[0].targetSqrtStockPerMemeX96 = TickMath.getSqrtPriceAtTick(tick);
        p.pools[0].weightBps = weight;
        p.pools[1].weightBps = 10_000 - weight;
        (CookV1Token meme, LaunchMath.PoolPreview[] memory previews) = _launch(factory, p);
        assertEq(meme.totalSupply(), previews[0].expectedDeposited + previews[1].expectedDeposited);
    }

    function _assertRollback(address meme, PoolId poolId, uint256 nextTokenId) private view {
        assertEq(meme.code.length, 0);
        (uint160 sqrtPriceX96,,,) = manager.getSlot0(poolId);
        assertEq(sqrtPriceX96, 0);
        assertEq(lpm.nextTokenId(), nextTokenId);
        assertEq(factory.nativeIssuanceFeesAccrued(), 0);
        assertEq(address(factory).balance, 0);
    }

    function _invalidStock(CookV1Factory.LaunchParams memory p, address stock) private {
        bytes memory err = abi.encodeWithSelector(CookV1Factory.InvalidStock.selector, stock);
        vm.expectRevert(err);
        factory.previewLaunch(address(this), p);
        vm.expectRevert(err);
        factory.createLaunch{ value: FEE }(p);
    }

    function _invalidParams(CookV1Factory.LaunchParams memory p, bytes4 errorSelector) private {
        vm.expectRevert(errorSelector);
        factory.previewLaunch(address(this), p);
        vm.expectRevert(errorSelector);
        factory.createLaunch{ value: FEE }(p);
    }
}
