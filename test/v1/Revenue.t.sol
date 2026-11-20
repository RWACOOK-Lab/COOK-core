// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { IPoolManager } from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import { StateLibrary } from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import { FullMath } from "@uniswap/v4-core/src/libraries/FullMath.sol";
import { TickMath } from "@uniswap/v4-core/src/libraries/TickMath.sol";
import { PoolId } from "@uniswap/v4-core/src/types/PoolId.sol";
import { Actions } from "v4-periphery/src/libraries/Actions.sol";
import { MockSPCX } from "../../src/mocks/MockSPCX.sol";
import { CookV1Factory } from "../../src/v1/CookV1Factory.sol";
import { CookV1Token } from "../../src/v1/CookV1Token.sol";
import { CookV1Vault } from "../../src/v1/CookV1Vault.sol";
import { ICookV1RewardState } from "../../src/v1/CookV1Policy.sol";
import { LaunchMath } from "../../src/v1/LaunchMath.sol";
import { V1Fixture, PausableStock } from "./V1Fixture.sol";

contract RevenueTest is V1Fixture {
    using StateLibrary for IPoolManager;

    CookV1Vault internal vault;

    receive() external payable { }

    function setUp() public override {
        super.setUp();
        vault = factory.vault();
    }

    function test_nativeFeeRoundingDiffersBetweenFrequentAndBatchedHarvest() external {
        CookV1Factory.LaunchParams memory params = this.paramsForLaunch(false);
        params.pools[0].stock = HIGH_STOCK;
        (CookV1Token meme, LaunchMath.PoolPreview[] memory previews) = _launch(factory, params);
        LaunchMath.PoolPreview memory p = previews[0];
        PoolId[] memory ids = _ids(p.poolId);
        MockSPCX(HIGH_STOCK).mint(address(this), 20);
        for (uint256 i; i < 10; ++i) {
            _donate(p, address(meme), 0, 1);
            vault.harvest(ids);
        }
        assertEq(vault.feeLedger(p.poolId, HIGH_STOCK).received, 0);

        for (uint256 i; i < 10; ++i) {
            _donate(p, address(meme), 0, 1);
        }
        assertEq(vault.feeLedger(p.poolId, HIGH_STOCK).received, 0);
        vault.harvest(ids);
        assertEq(vault.feeLedger(p.poolId, HIGH_STOCK).received, 9);
        assertEq(lpm.getPositionLiquidity(vault.getPool(p.poolId).tokenId), p.liquidity);
    }

    function test_cumulativeNineAndOneAcrossUtcBoundary() external {
        vm.warp(10 days - 1);
        CookV1Factory.LaunchParams memory p = this.paramsForLaunch(false);
        p.pools[0].stock = HIGH_STOCK;
        (CookV1Token meme, LaunchMath.PoolPreview[] memory previews) = _launch(factory, p);
        PoolId id = previews[0].poolId;
        MockSPCX(HIGH_STOCK).mint(address(this), 12);
        _donate(previews[0], address(meme), 0, 10);
        vault.harvest(_ids(id));
        CookV1Vault.FeeLedger memory first = vault.feeLedger(id, HIGH_STOCK);
        assertEq(first.received, 9);
        assertEq(first.rounding, 4);
        assertEq(first.allocated[2], 3);
        _expectEpoch(meme, HIGH_STOCK, 10, 3);
        vm.warp(10 days);
        _donate(previews[0], address(meme), 0, 2);
        vault.harvest(_ids(id));
        CookV1Vault.FeeLedger memory second = vault.feeLedger(id, HIGH_STOCK);
        assertEq(second.received, 10);
        assertEq(second.rounding, 0);
        assertEq(second.allocated[0], 1);
        assertEq(second.allocated[1], 2);
        assertEq(second.allocated[2], 4);
        assertEq(second.allocated[3], 2);
        assertEq(second.allocated[4], 1);
        _expectEpoch(meme, HIGH_STOCK, 10, 3);
        _expectEpoch(meme, HIGH_STOCK, 11, 1);
        _assertBacking(HIGH_STOCK, 10, 0);
    }

    function test_realBothCurrencyFeesAndUnassignedDirectTransfers() external {
        (CookV1Token meme, LaunchMath.PoolPreview[] memory previews) =
            _launch(factory, this.paramsForLaunch(false));
        LaunchMath.PoolPreview memory p = previews[0];
        _firstBuy(meme, p, LOW_STOCK);
        uint256 supply = meme.totalSupply();
        MockSPCX(LOW_STOCK).transfer(address(vault), 73);
        meme.transfer(address(vault), 71);
        _donate(p, address(meme), 1e17, 1e16);
        vault.harvest(_ids(p.poolId));
        CookV1Vault.FeeLedger memory stockFees = _expectAllocation(p.poolId, LOW_STOCK, false);
        CookV1Vault.FeeLedger memory memeFees = _expectAllocation(p.poolId, address(meme), true);
        assertEq(meme.totalSupply() + memeFees.allocated[5], supply);
        _expectEpoch(meme, LOW_STOCK, block.timestamp / 1 days + 1, stockFees.allocated[2]);
        _assertBacking(LOW_STOCK, stockFees.received, 73);
        _assertBacking(address(meme), memeFees.received - memeFees.allocated[5], 71);
        vault.harvest(_ids(p.poolId));
        assertEq(vault.feeLedger(p.poolId, LOW_STOCK).received, stockFees.received);
        assertEq(vault.feeLedger(p.poolId, address(meme)).received, memeFees.received);
        assertEq(lpm.getPositionLiquidity(vault.getPool(p.poolId).tokenId), p.liquidity);
    }

    function test_externalNftAccruesItsOwnFeesAndRedeemsItsPrincipal() external {
        CookV1Factory.LaunchParams memory params = this.paramsForLaunch(false);
        params.pools[0].stock = HIGH_STOCK;
        (CookV1Token meme, LaunchMath.PoolPreview[] memory previews) = _launch(factory, params);
        LaunchMath.PoolPreview memory p = previews[0];
        _firstBuy(meme, p, HIGH_STOCK);
        vault.harvest(_ids(p.poolId));
        uint256 beforeFees = vault.feeLedger(p.poolId, HIGH_STOCK).received;

        _approvePosm(address(meme));
        _approvePosm(HIGH_STOCK);
        uint256 externalId = lpm.nextTokenId();
        uint128 externalLiquidity = 1e12;
        uint256 stockBeforeMint = MockSPCX(HIGH_STOCK).balanceOf(address(this));
        uint256 memeBeforeMint = meme.balanceOf(address(this));
        bytes[] memory args = new bytes[](2);
        args[0] = abi.encode(
            p.key,
            p.tickLower,
            p.tickUpper,
            externalLiquidity,
            type(uint128).max,
            type(uint128).max,
            address(this),
            bytes("")
        );
        args[1] = abi.encode(p.key.currency0, p.key.currency1);
        _posm(Actions.MINT_POSITION, Actions.SETTLE_PAIR, args);
        uint256 stockPrincipal = stockBeforeMint - MockSPCX(HIGH_STOCK).balanceOf(address(this));
        uint256 memePrincipal = memeBeforeMint - meme.balanceOf(address(this));
        assertGt(stockPrincipal, 1);
        assertGt(memePrincipal, 1);
        assertEq(lpm.ownerOf(externalId), address(this));
        assertEq(lpm.getPositionLiquidity(externalId), externalLiquidity);

        uint256 gross = 0.1 ether;
        _donate(p, address(meme), 0, gross);
        vault.harvest(_ids(p.poolId));
        uint256 received = vault.feeLedger(p.poolId, HIGH_STOCK).received - beforeFees;
        uint256 growth = FullMath.mulDiv(gross, 1 << 128, p.liquidity + externalLiquidity);
        assertEq(received, FullMath.mulDiv(growth, p.liquidity, 1 << 128));
        assertLt(received, gross);
        uint256 beforeCollect = MockSPCX(HIGH_STOCK).balanceOf(address(this));
        args[0] = abi.encode(externalId, uint256(0), uint128(0), uint128(0), bytes(""));
        args[1] = abi.encode(p.key.currency0, p.key.currency1, address(this));
        _posm(Actions.INCREASE_LIQUIDITY, Actions.TAKE_PAIR, args);
        uint256 externalFees = MockSPCX(HIGH_STOCK).balanceOf(address(this)) - beforeCollect;
        assertGt(externalFees, 0);
        assertEq(externalFees, FullMath.mulDiv(growth, externalLiquidity, 1 << 128));
        assertLe(externalFees + received, gross);
        uint256 beforeWithdrawal = meme.balanceOf(address(this));
        uint256 beforeStockWithdrawal = MockSPCX(HIGH_STOCK).balanceOf(address(this));
        args[0] = abi.encode(externalId, externalLiquidity, uint128(0), uint128(0), bytes(""));
        _posm(Actions.DECREASE_LIQUIDITY, Actions.TAKE_PAIR, args);
        assertApproxEqAbs(meme.balanceOf(address(this)) - beforeWithdrawal, memePrincipal, 1);
        assertApproxEqAbs(
            MockSPCX(HIGH_STOCK).balanceOf(address(this)) - beforeStockWithdrawal, stockPrincipal, 1
        );
        assertEq(lpm.getPositionLiquidity(externalId), 0);
        assertEq(lpm.getPositionLiquidity(vault.getPool(p.poolId).tokenId), p.liquidity);
    }

    function test_sameAssetAsMemeInOneProjectAndStockInAnother() external {
        (CookV1Token a, LaunchMath.PoolPreview[] memory primary) =
            _launch(factory, this.paramsForLaunch(false));
        _firstBuy(a, primary[0], LOW_STOCK);
        CookV1Factory.LaunchParams memory p = this.paramsForLaunch(false);
        p.salt = bytes32(uint256(36));
        p.pools[0].stock = address(a);
        (CookV1Token b, LaunchMath.PoolPreview[] memory secondary) = _launch(factory, p);
        _buy(secondary[0], address(a), 1e14);
        _donate(primary[0], address(a), 0.01 ether, 0);
        _donate(secondary[0], address(b), 0, 0.01 ether);
        uint256 supply = a.totalSupply();
        PoolId[] memory ids = new PoolId[](2);
        ids[0] = primary[0].poolId;
        ids[1] = secondary[0].poolId;
        vault.harvest(ids);
        CookV1Vault.FeeLedger memory asMeme = _expectAllocation(ids[0], address(a), true);
        CookV1Vault.FeeLedger memory asStock = _expectAllocation(ids[1], address(a), false);
        assertEq(supply - a.totalSupply(), asMeme.allocated[5]);
        _expectEpoch(b, address(a), block.timestamp / 1 days + 1, asStock.allocated[2]);
        _assertBacking(address(a), asMeme.received + asStock.received - asMeme.allocated[5], 0);
    }

    function test_sharedStockAcrossProjectsAndEqualCumulativeReceipts() external {
        CookV1Factory.LaunchParams memory p = this.paramsForLaunch(false);
        p.pools[0].stock = HIGH_STOCK;
        (CookV1Token a, LaunchMath.PoolPreview[] memory first) = _launch(factory, p);
        p.salt = bytes32(uint256(39));
        (CookV1Token b, LaunchMath.PoolPreview[] memory second) = _launch(factory, p);
        MockSPCX(HIGH_STOCK).mint(address(this), 23);
        _donate(first[0], address(a), 0, 10);
        vault.harvest(_ids(first[0].poolId));
        _donate(first[0], address(a), 0, 2);
        vault.harvest(_ids(first[0].poolId));
        _donate(second[0], address(b), 0, 11);
        vault.harvest(_ids(second[0].poolId));
        CookV1Vault.FeeLedger memory aLedger = vault.feeLedger(first[0].poolId, HIGH_STOCK);
        CookV1Vault.FeeLedger memory bLedger = vault.feeLedger(second[0].poolId, HIGH_STOCK);
        assertEq(aLedger.received, 10);
        assertEq(abi.encode(aLedger), abi.encode(bLedger));
        assertEq(vault.platformClaimable(HIGH_STOCK), 2);
        _expectEpoch(a, HIGH_STOCK, block.timestamp / 1 days + 1, 4);
        _expectEpoch(b, HIGH_STOCK, block.timestamp / 1 days + 1, 4);
        _assertBacking(HIGH_STOCK, 20, 0);
    }

    function test_platformAndDevClaimByAssetAndRoleTransfer() external {
        (CookV1Token meme, LaunchMath.PoolPreview[] memory previews) =
            _launch(factory, this.paramsForLaunch(false));
        LaunchMath.PoolPreview memory p = previews[0];
        _firstBuy(meme, p, LOW_STOCK);
        _donate(p, address(meme), 1 ether, 0.01 ether);
        vault.harvest(_ids(p.poolId));
        CookV1Vault.FeeLedger memory stockFees = _expectAllocation(p.poolId, LOW_STOCK, false);
        CookV1Vault.FeeLedger memory memeFees = _expectAllocation(p.poolId, address(meme), true);
        vm.expectRevert(CookV1Vault.Unauthorized.selector);
        vault.claimDev(address(meme), LOW_STOCK);
        vm.expectRevert(CookV1Vault.Unauthorized.selector);
        vault.claimPlatform(address(meme));
        address beneficiary = makeAddr("new trade fee beneficiary");
        vm.prank(PLATFORM);
        factory.setTradeFeeRecipient(beneficiary);
        assertEq(factory.issuanceFeeRecipient(), address(this));
        assertEq(factory.claimIssuanceFees(), FEE);
        assertEq(vault.platformClaimable(LOW_STOCK), stockFees.allocated[0]);
        vm.prank(PLATFORM);
        vm.expectRevert(CookV1Vault.Unauthorized.selector);
        vault.claimPlatform(LOW_STOCK);
        vm.startPrank(beneficiary);
        assertEq(vault.claimPlatform(LOW_STOCK), stockFees.allocated[0]);
        assertEq(vault.claimPlatform(address(meme)), memeFees.allocated[0]);
        assertEq(vault.claimPlatform(LOW_STOCK), 0);
        vm.stopPrank();
        vm.startPrank(DEV);
        assertEq(vault.claimDev(address(meme), LOW_STOCK), stockFees.allocated[4]);
        assertEq(vault.claimDev(address(meme), address(meme)), memeFees.allocated[4]);
        assertEq(vault.claimDev(address(meme), LOW_STOCK), 0);
        vm.stopPrank();
        assertEq(MockSPCX(LOW_STOCK).balanceOf(beneficiary), stockFees.allocated[0]);
        assertEq(meme.balanceOf(beneficiary), memeFees.allocated[0]);
        assertEq(MockSPCX(LOW_STOCK).balanceOf(DEV), stockFees.allocated[4]);
        assertEq(meme.balanceOf(DEV), memeFees.allocated[4]);
        _assertBacking(
            LOW_STOCK, stockFees.received - stockFees.allocated[0] - stockFees.allocated[4], 0
        );
    }

    function test_batchFailureRecoverNextDayAndIsolateFailedClaim() external {
        vm.warp(100 days);
        CookV1Factory.LaunchParams memory p = this.paramsForLaunch(true);
        PausableStock bad = new PausableStock();
        p.pools[1].stock = address(bad);
        (CookV1Token meme, LaunchMath.PoolPreview[] memory previews) = _launch(factory, p);
        PoolId[] memory ids = factory.getLaunchPools(address(meme));
        for (uint256 i; i < 2; ++i) {
            _firstBuy(meme, previews[i], p.pools[i].stock);
            _donate(previews[i], address(meme), 0.001 ether, 0.01 ether);
        }
        bad.setPaused(true);
        uint256 supply = meme.totalSupply();
        vm.expectRevert();
        vault.harvest(ids);
        assertEq(meme.totalSupply(), supply);
        assertEq(vault.totalLiability(address(meme)), 0);
        assertEq(vault.feeLedger(ids[0], LOW_STOCK).received, 0);
        _expectEpoch(meme, LOW_STOCK, 101, 0);
        vm.warp(101 days);
        vault.harvest(_ids(ids[0]));
        _expectEpoch(meme, LOW_STOCK, 102, vault.feeLedger(ids[0], LOW_STOCK).allocated[2]);
        vm.expectRevert();
        vault.harvest(_ids(ids[1]));
        assertEq(vault.totalLiability(address(bad)), 0);

        bad.setPaused(false);
        vault.harvest(_ids(ids[1]));
        uint256 accrued = vault.platformClaimable(address(bad));
        assertGt(accrued, 0);
        bad.setPaused(true);
        vm.startPrank(PLATFORM);
        vm.expectRevert();
        vault.claimPlatform(address(bad));
        assertEq(vault.platformClaimable(address(bad)), accrued);
        assertGt(vault.claimPlatform(LOW_STOCK), 0);
        vm.stopPrank();
    }

    function test_burnFailureRevertsFeeTransferAndLedger() external {
        (CookV1Token meme, LaunchMath.PoolPreview[] memory previews) =
            _launch(factory, this.paramsForLaunch(false));
        PoolId id = previews[0].poolId;
        _firstBuy(meme, previews[0], LOW_STOCK);
        _donate(previews[0], address(meme), 0.01 ether, 0);
        uint256 supply = meme.totalSupply();
        vm.mockCallRevert(
            address(meme),
            abi.encodeWithSelector(CookV1Token.burnFromVault.selector),
            abi.encodeWithSignature("Error(string)", "burn failure")
        );
        vm.expectRevert(bytes("burn failure"));
        vault.harvest(_ids(id));
        assertEq(meme.totalSupply(), supply);
        assertEq(meme.balanceOf(address(vault)), 0);
        assertEq(vault.totalLiability(LOW_STOCK), 0);
        assertEq(vault.feeLedger(id, address(meme)).received, 0);
        vm.clearMockedCalls();
        vault.harvest(_ids(id));
        assertLt(meme.totalSupply(), supply);
    }

    function test_insolventAssetCannotPayEarlierClaimant() external {
        (CookV1Token meme, LaunchMath.PoolPreview[] memory previews) =
            _launch(factory, this.paramsForLaunch(false));
        _firstBuy(meme, previews[0], LOW_STOCK);
        _donate(previews[0], address(meme), 0.01 ether, 0.01 ether);
        vault.harvest(_ids(previews[0].poolId));
        uint256 stockClaim = vault.platformClaimable(LOW_STOCK);
        uint256 stockDebt = vault.totalLiability(LOW_STOCK);
        MockSPCX(LOW_STOCK).burnForTest(address(vault), 1);
        assertGt(MockSPCX(LOW_STOCK).balanceOf(address(vault)), stockClaim);
        vm.startPrank(PLATFORM);
        vm.expectRevert(
            abi.encodeWithSelector(
                CookV1Vault.InsufficientBacking.selector,
                LOW_STOCK,
                stockDebt - stockClaim - 1,
                stockDebt - stockClaim
            )
        );
        vault.claimPlatform(LOW_STOCK);
        assertEq(vault.platformClaimable(LOW_STOCK), stockClaim);
        assertEq(vault.totalLiability(LOW_STOCK), stockDebt);
        assertEq(MockSPCX(LOW_STOCK).balanceOf(PLATFORM), 0);
        assertGt(vault.claimPlatform(address(meme)), 0);
        vm.stopPrank();
    }

    function test_zeroDividendAndBuybackAndBatchBounds() external {
        CookV1Factory.LaunchParams memory p = this.paramsForLaunch(false);
        p.dividendBps = 0;
        p.buybackBps = 0;
        p.devBps = 7000;
        (CookV1Token meme, LaunchMath.PoolPreview[] memory previews) = _launch(factory, p);
        _firstBuy(meme, previews[0], LOW_STOCK);
        _donate(previews[0], address(meme), 0.01 ether, 0.01 ether);
        vm.expectRevert(CookV1Vault.InvalidBatch.selector);
        vault.harvest(new PoolId[](0));
        vm.expectRevert(CookV1Vault.InvalidBatch.selector);
        vault.harvest(new PoolId[](9));
        vault.harvest(_ids(previews[0].poolId));
        assertEq(vault.feeLedger(previews[0].poolId, LOW_STOCK).buybackAvailable, 0);
        assertEq(vault.feeLedger(previews[0].poolId, address(meme)).allocated[5], 0);
        _expectEpoch(meme, LOW_STOCK, block.timestamp / 1 days + 1, 0);
    }

    function test_harvestEightDistinctPoolsAndRejectNine() external {
        assertEq(vault.maxHarvestBatch(), 8);
        PoolId[] memory atLimit = new PoolId[](8);
        PoolId[] memory overLimit = new PoolId[](9);
        uint256 next;
        for (uint256 i; i < 5; ++i) {
            CookV1Factory.LaunchParams memory p = this.paramsForLaunch(i < 4);
            p.salt = bytes32(i);
            (CookV1Token meme, LaunchMath.PoolPreview[] memory pools) = _launch(factory, p);
            for (uint256 j; j < pools.length; ++j) {
                address stock = p.pools[j].stock;
                _firstBuy(meme, pools[j], stock);
                _donate(pools[j], address(meme), 0.01 ether, 0.01 ether);
                if (next < atLimit.length) atLimit[next] = pools[j].poolId;
                overLimit[next++] = pools[j].poolId;
            }
        }
        assertEq(next, 9);
        vm.expectRevert(CookV1Vault.InvalidBatch.selector);
        vault.harvest(overLimit);
        for (uint256 i; i < overLimit.length; ++i) {
            assertEq(vault.feeLedger(overLimit[i], vault.getPool(overLimit[i]).stock).received, 0);
        }
        uint256 start = gasleft();
        vault.harvest(atLimit);
        emit log_named_uint("eight-pool harvest execution gas in fixture", start - gasleft());
        for (uint256 i; i < atLimit.length; ++i) {
            CookV1Vault.LaunchPool memory p = vault.getPool(atLimit[i]);
            assertGt(vault.feeLedger(atLimit[i], p.stock).received, 0);
            assertGt(vault.feeLedger(atLimit[i], p.meme).received, 0);
        }
        assertEq(vault.feeLedger(overLimit[8], vault.getPool(overLimit[8]).stock).received, 0);
    }

    function _assertBacking(address asset, uint256 liability, uint256 surplus) internal view {
        (uint256 balance, uint256 recorded, uint256 unassigned) =
            policy.assetBacking(ICookV1RewardState(address(vault)), asset);
        assertEq(balance, liability + surplus);
        assertEq(recorded, liability);
        assertEq(unassigned, surplus);
    }

    function _expectAllocation(PoolId id, address asset, bool isMeme)
        internal
        view
        returns (CookV1Vault.FeeLedger memory ledger)
    {
        ledger = vault.feeLedger(id, asset);
        assertGt(ledger.received, 0);
        uint256[6] memory bps =
            isMeme ? [uint256(10), 20, 0, 0, 10, 60] : [uint256(10), 20, 40, 20, 10, 0];
        uint256 total = ledger.rounding;
        for (uint256 i; i < bps.length; ++i) {
            assertEq(ledger.allocated[i], ledger.received * bps[i] / 100);
            total += ledger.allocated[i];
        }
        assertEq(total, ledger.received);
        assertEq(ledger.lpAvailable, ledger.allocated[1]);
        assertEq(ledger.buybackAvailable, ledger.allocated[3]);
    }

    function _expectEpoch(CookV1Token meme, address asset, uint256 epoch, uint256 expected)
        internal
        view
    {
        (uint256 budget, uint256 paid, bool rolled) =
            vault.rewardEpochs(address(meme), asset, epoch);
        assertEq(budget, expected);
        assertEq(paid, 0);
        assertFalse(rolled);
    }

    function _approvePosm(address asset) private {
        IERC20(asset).approve(address(permit2), type(uint256).max);
        permit2.approve(asset, address(lpm), type(uint160).max, 0);
    }

    function _posm(uint256 action0, uint256 action1, bytes[] memory args) private {
        lpm.modifyLiquidities(
            abi.encode(abi.encodePacked(uint8(action0), uint8(action1)), args), block.timestamp
        );
    }
}
