// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IPoolManager } from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import { PoolDonateTest } from "@uniswap/v4-core/src/test/PoolDonateTest.sol";
import { FullMath } from "@uniswap/v4-core/src/libraries/FullMath.sol";
import { StateLibrary } from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import { TickMath } from "@uniswap/v4-core/src/libraries/TickMath.sol";
import { PoolId } from "@uniswap/v4-core/src/types/PoolId.sol";
import { Currency } from "@uniswap/v4-core/src/types/Currency.sol";
import { Math } from "@openzeppelin/contracts/utils/math/Math.sol";
import { Test } from "forge-std/Test.sol";
import { MockSPCX } from "../../src/mocks/MockSPCX.sol";
import { CookV1Factory } from "../../src/v1/CookV1Factory.sol";
import { CookV1Token } from "../../src/v1/CookV1Token.sol";
import { CookV1Vault, ICookPositionManager } from "../../src/v1/CookV1Vault.sol";
import { CookV1Policy } from "../../src/v1/CookV1Policy.sol";
import { LaunchMath } from "../../src/v1/LaunchMath.sol";
import { V1Fixture } from "./V1Fixture.sol";

contract V1FeeHandler is Test {
    using StateLibrary for IPoolManager;

    struct Market {
        LaunchMath.PoolPreview preview;
        CookV1Token meme;
        uint256 nft;
        uint256 supply;
        uint128 liquidity;
        uint256 stockFees;
        uint256 memeFees;
        uint256 stockCompounded;
        uint256 memeCompounded;
        uint256 paid;
        uint256 buybackSpent;
        uint256 buybackBurned;
        uint256 holderBurned;
        uint256 lastFundedEpoch;
        uint256 lastBuyback;
        uint256 claims;
        uint256 compounds;
        uint256 buybacks;
        mapping(uint256 => uint256) rewards;
    }

    CookV1Vault private immutable vault;
    MockSPCX private immutable stock;
    PoolDonateTest private immutable donor;
    IPoolManager private immutable manager;
    ICookPositionManager private immutable posm;
    uint256 private immutable signerKey;
    Market[2] private markets;

    constructor(CookV1Vault vault_, MockSPCX stock_, PoolDonateTest donor_, uint256 signerKey_) {
        vault = vault_;
        stock = stock_;
        donor = donor_;
        manager = vault_.poolManager();
        posm = vault_.positionManager();
        signerKey = signerKey_;
        stock.approve(address(donor_), type(uint256).max);
    }

    function initialize(uint256 i, CookV1Token meme, LaunchMath.PoolPreview memory p) external {
        Market storage m = markets[i];
        m.preview = p;
        m.meme = meme;
        m.nft = vault.getPool(p.poolId).tokenId;
        m.supply = meme.totalSupply();
        m.liquidity = p.liquidity;
        m.lastBuyback = block.timestamp;
        meme.approve(address(donor), type(uint256).max);
        meme.setDividendEligibility(true);
    }

    function donate(uint256 i, uint96 memeSeed, uint96 stockSeed) external {
        Market storage m = markets[i % 2];
        uint256 memeAmount = bound(memeSeed, 1, 1 ether);
        uint256 stockAmount = bound(stockSeed, 1, 0.01 ether);
        donor.donate(m.preview.key, memeAmount, stockAmount, "");
    }

    function harvest(uint256 i) external {
        _harvest(markets[i % 2]);
    }

    function burn(uint256 i, uint96 seed) external {
        Market storage m = markets[i % 2];
        uint256 amount = bound(seed, 1, 1 ether);
        m.holderBurned += amount;
        m.meme.burn(amount);
    }

    function claim(uint256 i) external {
        Market storage m = markets[i % 2];
        uint256 epoch = m.lastFundedEpoch;
        uint256 amount = m.rewards[epoch];
        if (amount == 0) return;
        vm.warp(Math.max(block.timestamp, (epoch + 1) * 1 days));
        address[] memory assets = new address[](1);
        assets[0] = address(stock);
        uint256[] memory epochs = new uint256[](1);
        epochs[0] = epoch;
        uint256 before = stock.balanceOf(address(this));
        uint256[] memory paid = vault.claimDividends(address(m.meme), assets, epochs);
        assertEq(paid[0], amount);
        assertEq(stock.balanceOf(address(this)) - before, amount);
        m.rewards[epoch] = 0;
        m.paid += amount;
        ++m.claims;
    }

    function compound(uint256 i) external {
        Market storage m = markets[i % 2];
        _harvest(m);
        CookV1Policy.CompoundPermit memory p = CookV1Policy.CompoundPermit(
            m.preview.poolId,
            m.nft,
            type(uint128).max,
            type(uint128).max,
            1,
            TickMath.MIN_SQRT_PRICE,
            TickMath.MAX_SQRT_PRICE - 1,
            uint64(block.timestamp),
            m.compounds,
            1
        );
        uint256 beforeStock = stock.balanceOf(address(vault));
        uint256 beforeMeme = m.meme.balanceOf(address(vault));
        (CookV1Vault.SkipReason reason, uint128 added) =
            vault.compound(p, _sign(vault.policy().getCompoundDigest(address(vault), p)));
        if (reason != CookV1Vault.SkipReason.None) return;
        assertGt(added, 0);
        m.stockCompounded += beforeStock - stock.balanceOf(address(vault));
        m.memeCompounded += beforeMeme - m.meme.balanceOf(address(vault));
        m.liquidity += added;
        ++m.compounds;
    }

    function buyback(uint256 i) external {
        Market storage m = markets[i % 2];
        uint256 amount = (m.stockFees / 5 - m.buybackSpent) / 10;
        if (amount == 0) return;
        vm.warp(Math.max(block.timestamp, m.lastBuyback + 6 hours));
        CookV1Policy.BuybackPermit memory p = CookV1Policy.BuybackPermit(
            m.preview.poolId,
            address(m.meme),
            address(stock),
            uint128(amount),
            1,
            1,
            uint64(block.timestamp),
            uint64(block.timestamp),
            m.buybacks,
            1
        );
        uint256 beforeMeme = m.meme.balanceOf(address(manager));
        uint256 beforeStock = stock.balanceOf(address(manager));
        (CookV1Vault.SkipReason reason, uint256 burned) =
            vault.executeBuyback(p, _sign(vault.policy().getBuybackDigest(address(vault), p)));
        if (reason != CookV1Vault.SkipReason.None) return;
        assertGt(burned, 0);
        assertEq(burned, beforeMeme - m.meme.balanceOf(address(manager)));
        assertEq(amount, stock.balanceOf(address(manager)) - beforeStock);
        m.buybackSpent += amount;
        m.buybackBurned += burned;
        m.lastBuyback = block.timestamp;
        ++m.buybacks;
    }

    function assertAccounting() external view {
        uint256 stockDebt;
        for (uint256 i; i < markets.length; ++i) {
            Market storage m = markets[i];
            PoolId id = m.preview.poolId;
            CookV1Vault.FeeLedger memory stockLedger = vault.feeLedger(id, address(stock));
            CookV1Vault.FeeLedger memory memeLedger = vault.feeLedger(id, address(m.meme));
            uint256 revenueBurned = m.memeFees * 6 / 10;
            uint256 memeDebt = m.memeFees - revenueBurned - m.memeCompounded;
            stockDebt += m.stockFees - m.stockCompounded - m.paid - m.buybackSpent;
            assertEq(stockLedger.received, m.stockFees);
            assertEq(memeLedger.received, m.memeFees);
            assertEq(stockLedger.lpAvailable, m.stockFees / 5 - m.stockCompounded);
            assertEq(memeLedger.lpAvailable, m.memeFees / 5 - m.memeCompounded);
            assertEq(stockLedger.buybackAvailable, m.stockFees / 5 - m.buybackSpent);
            assertEq(vault.totalLiability(address(m.meme)), memeDebt);
            assertEq(m.meme.balanceOf(address(vault)), memeDebt);
            assertEq(
                m.meme.totalSupply(), m.supply - revenueBurned - m.buybackBurned - m.holderBurned
            );
            assertEq(m.meme.eligibleSupply(), m.meme.balanceOf(address(this)));
            (uint256 budget, uint256 paid,) =
                vault.rewardEpochs(address(m.meme), address(stock), m.lastFundedEpoch);
            assertEq(budget - paid, m.rewards[m.lastFundedEpoch]);
            assertEq(vault.getPool(id).tokenId, m.nft);
            assertEq(posm.ownerOf(m.nft), address(vault));
            assertEq(posm.getPositionLiquidity(m.nft), m.liquidity);
        }
        assertEq(vault.totalLiability(address(stock)), stockDebt);
        assertEq(stock.balanceOf(address(vault)), stockDebt);
    }

    function successes(uint256 i) external view returns (uint256, uint256, uint256) {
        Market storage m = markets[i];
        return (m.claims, m.compounds, m.buybacks);
    }

    function _harvest(Market storage m) private {
        PoolId id = m.preview.poolId;
        int24 lower = m.preview.tickLower;
        int24 upper = m.preview.tickUpper;
        (, uint256 priorMeme, uint256 priorStock) =
            manager.getPositionInfo(id, address(posm), lower, upper, bytes32(m.nft));
        (uint256 nextMeme, uint256 nextStock) = manager.getFeeGrowthInside(id, lower, upper);
        uint256 feeMeme = FullMath.mulDiv(nextMeme - priorMeme, m.liquidity, 1 << 128);
        uint256 feeStock = FullMath.mulDiv(nextStock - priorStock, m.liquidity, 1 << 128);
        uint256 beforeDividend = m.stockFees * 4 / 10;
        m.memeFees += feeMeme;
        m.stockFees += feeStock;
        uint256 dividend = m.stockFees * 4 / 10 - beforeDividend;
        if (dividend != 0) {
            m.lastFundedEpoch = block.timestamp / 1 days + 1;
            m.rewards[m.lastFundedEpoch] += dividend;
        }
        PoolId[] memory ids = new PoolId[](1);
        ids[0] = id;
        vault.harvest(ids);
    }

    function _sign(bytes32 digest) private view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerKey, digest);
        return abi.encodePacked(r, s, v);
    }
}

/// forge-config: default.invariant.fail-on-revert = true
contract V1InvariantTest is V1Fixture {
    V1FeeHandler private driver;

    function setUp() public override {
        super.setUp();
        vm.warp(100 days);
        MockSPCX stock = MockSPCX(HIGH_STOCK);
        driver = new V1FeeHandler(factory.vault(), stock, donor, SIGNER_KEY);
        stock.mint(address(driver), 10 ether);
        for (uint256 i; i < 2; ++i) {
            CookV1Factory.LaunchParams memory p = _params(false);
            p.salt = bytes32(i);
            p.pools[0].stock = HIGH_STOCK;
            (CookV1Token meme, LaunchMath.PoolPreview[] memory previews) = _launch(factory, p);
            _firstBuy(meme, previews[0], HIGH_STOCK);
            assertEq(Currency.unwrap(previews[0].key.currency0), address(meme));
            meme.transfer(address(driver), meme.balanceOf(address(this)));
            assertGt(meme.balanceOf(address(driver)), 128 ether);
            driver.initialize(i, meme, previews[0]);
        }
        targetContract(address(driver));
        bytes4[] memory selectors = new bytes4[](6);
        selectors[0] = V1FeeHandler.donate.selector;
        selectors[1] = V1FeeHandler.harvest.selector;
        selectors[2] = V1FeeHandler.claim.selector;
        selectors[3] = V1FeeHandler.compound.selector;
        selectors[4] = V1FeeHandler.buyback.selector;
        selectors[5] = V1FeeHandler.burn.selector;
        targetSelector(FuzzSelector(address(driver), selectors));
    }

    function invariant_vaultLiabilitiesStayCoveredAndNFTRemainsLocked() external view {
        driver.assertAccounting();
    }

    function test_modelReportsSettlementsWithFirstPoolBuyback() external {
        _settleAcrossBothPools(0);
    }

    function test_modelReportsSettlementsWithSecondPoolBuyback() external {
        _settleAcrossBothPools(1);
    }

    function _settleAcrossBothPools(uint256 buybackPool) private {
        for (uint256 i; i < 2; ++i) {
            driver.donate(i, 1 ether, 0.01 ether);
            driver.harvest(i);
            driver.claim(i);
            driver.assertAccounting();
        }
        driver.buyback(buybackPool);
        driver.assertAccounting();
        for (uint256 i; i < 2; ++i) {
            driver.compound(i);
            driver.assertAccounting();
            (uint256 claims, uint256 compounds, uint256 buybacks) = driver.successes(i);
            emit log_named_uint(i == 0 ? "pool 0 claims" : "pool 1 claims", claims);
            emit log_named_uint(i == 0 ? "pool 0 compounds" : "pool 1 compounds", compounds);
            emit log_named_uint(i == 0 ? "pool 0 buybacks" : "pool 1 buybacks", buybacks);
            assertEq(claims, 1);
            assertEq(compounds, 1);
            assertEq(buybacks, i == buybackPool ? 1 : 0);
        }
    }
}
