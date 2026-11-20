// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { PoolDonateTest } from "@uniswap/v4-core/src/test/PoolDonateTest.sol";
import { PoolId } from "@uniswap/v4-core/src/types/PoolId.sol";
import { Currency } from "@uniswap/v4-core/src/types/Currency.sol";
import { IPoolManager } from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import { StateLibrary } from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import { TickMath } from "@uniswap/v4-core/src/libraries/TickMath.sol";
import { PoolSwapTest } from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import { Test } from "forge-std/Test.sol";
import { IAllowanceTransfer } from "permit2/src/interfaces/IAllowanceTransfer.sol";
import { DeployPermit2 } from "permit2/test/utils/DeployPermit2.sol";
import { PoolManager } from "@uniswap/v4-core/src/PoolManager.sol";
import { PositionManager } from "v4-periphery/src/PositionManager.sol";
import { MockSPCX } from "../../src/mocks/MockSPCX.sol";
import { CookV1Factory } from "../../src/v1/CookV1Factory.sol";
import { CookV1Token } from "../../src/v1/CookV1Token.sol";
import { CookV1Policy } from "../../src/v1/CookV1Policy.sol";
import { CookV1Vault } from "../../src/v1/CookV1Vault.sol";
import { LaunchMath } from "../../src/v1/LaunchMath.sol";

contract PausableStock is MockSPCX {
    bool public paused;

    constructor() MockSPCX("Pausable Stock", "PAUSE", 18) { }

    function setPaused(bool value) external {
        paused = value;
    }

    function transfer(address to, uint256 amount) public override returns (bool) {
        if (paused) return false;
        return super.transfer(to, amount);
    }
}

abstract contract V1Fixture is Test, DeployPermit2 {
    using StateLibrary for IPoolManager;

    uint256 internal constant FEE = 0.01 ether;
    uint256 internal constant SIGNER_KEY = 0xC007;
    address internal constant DEV = address(0xD00D);
    address internal constant PLATFORM = address(0xDA0);
    address internal constant LOW_STOCK = address(0x10000);
    address internal constant HIGH_STOCK = address(0xFFfFfFffFFfffFFfFFfFFFFFffFFFffffFfFFFfF);
    IPoolManager internal manager;
    PositionManager internal lpm;
    IAllowanceTransfer internal permit2;
    PoolSwapTest internal swapRouter;
    PoolDonateTest internal donor;
    CookV1Factory internal factory;
    CookV1Policy internal policy;
    LaunchMath.Template internal launchTemplate;

    function setUp() public virtual {
        manager = IPoolManager(deployCode("PoolManager.sol:PoolManager", abi.encode(address(this))));
        permit2 = IAllowanceTransfer(deployPermit2());
        lpm = PositionManager(
            payable(deployCode(
                    "PositionManager.sol:PositionManager",
                    abi.encode(manager, permit2, uint256(100_000), address(0), address(0))
                ))
        );
        swapRouter = new PoolSwapTest(manager);
        donor = new PoolDonateTest(manager);
        MockSPCX implementation = new MockSPCX("Fixture Stock", "STK", 18);
        vm.etch(LOW_STOCK, address(implementation).code);
        vm.etch(HIGH_STOCK, address(implementation).code);
        vm.deal(address(this), 100 ether);
        launchTemplate = LaunchMath.Template(60, 60_000, -300_000, 120_000, 61, 1 ether, 1, 1e14);
        policy = new CookV1Policy(address(this), vm.addr(SIGNER_KEY));
        factory = _deployFactory(FEE, address(this), PLATFORM);
    }

    function _deployFactory(uint256 fee, address issuance, address trade)
        internal
        returns (CookV1Factory)
    {
        return CookV1Factory(
            deployCode(
                "CookV1Factory.sol:CookV1Factory",
                abi.encode(manager, lpm, launchTemplate, fee, issuance, trade, uint16(8), policy)
            )
        );
    }

    // Keep the fixture encoder out of the test body's optimizer stack.
    function paramsForLaunch(bool dual) external pure returns (CookV1Factory.LaunchParams memory) {
        return _params(dual);
    }

    function _params(bool dual) internal pure returns (CookV1Factory.LaunchParams memory p) {
        p.name = "Cook V1";
        p.symbol = "COOK";
        p.salt = bytes32(uint256(10));
        p.wholeSupply = dual ? 1_000_000_000 : 21_000_000;
        p.dev = DEV;
        p.lpFee = dual ? 20_000 : 10_000;
        p.dividendBps = 4000;
        p.buybackBps = 2000;
        p.devBps = 1000;
        p.pools = new LaunchMath.PoolInput[](dual ? 2 : 1);
        p.pools[0] = LaunchMath.PoolInput(
            LOW_STOCK, dual ? 7000 : 10_000, TickMath.getSqrtPriceAtTick(-180_011)
        );
        if (dual) {
            p.pools[1] =
                LaunchMath.PoolInput(HIGH_STOCK, 3000, TickMath.getSqrtPriceAtTick(-160_021));
        }
    }

    function _launch(CookV1Factory f, CookV1Factory.LaunchParams memory p)
        internal
        returns (CookV1Token token, LaunchMath.PoolPreview[] memory previews)
    {
        (address predicted, uint256 fee, LaunchMath.PoolPreview[] memory seen) =
            f.previewLaunch(address(this), p);
        assertEq(fee, f.nativeIssuanceFee());
        uint256 preFees = f.nativeIssuanceFeesAccrued();
        (address meme, PoolId[] memory ids) = f.createLaunch{ value: fee }(p);
        assertEq(meme, predicted);
        assertEq(f.nativeIssuanceFeesAccrued() - preFees, fee);
        assertEq(f.getLaunchPools(meme).length, seen.length);
        token = CookV1Token(meme);
        assertEq(token.balanceOf(address(f.vault())), 0);
        for (uint256 i; i < ids.length; ++i) {
            LaunchMath.PoolPreview memory entry = seen[i];
            assertEq(PoolId.unwrap(ids[i]), PoolId.unwrap(entry.poolId));
            CookV1Vault.LaunchPool memory position = f.vault().getPool(ids[i]);
            assertEq(position.meme, meme);
            assertEq(position.stock, p.pools[i].stock);
            assertEq(lpm.ownerOf(position.tokenId), address(f.vault()));
            assertEq(lpm.getPositionLiquidity(position.tokenId), entry.liquidity);
            assertEq(entry.inventory, entry.expectedDeposited + entry.dust);
            assertGt(entry.expectedDeposited, 0);
            assertEq(address(position.key.hooks), address(0));
            assertEq(token.allowance(address(f.vault()), address(permit2)), 0);
            (uint160 allowance,,) = permit2.allowance(address(f.vault()), meme, address(lpm));
            assertEq(allowance, 0);
        }
        return (token, seen);
    }

    function _firstBuy(CookV1Token meme, LaunchMath.PoolPreview memory p, address stock) internal {
        bool zeroForOne = Currency.unwrap(p.key.currency0) == stock;
        assertEq(manager.getLiquidity(p.poolId), zeroForOne ? 0 : p.liquidity);
        MockSPCX(stock).mint(address(this), 1 ether);
        MockSPCX(stock).approve(address(swapRouter), 1 ether);
        uint256 beforeBalance = meme.balanceOf(address(this));
        swapRouter.swap(
            p.key,
            IPoolManager.SwapParams(
                zeroForOne,
                -1e14,
                zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            ),
            PoolSwapTest.TestSettings(false, false),
            ""
        );
        assertGt(meme.balanceOf(address(this)), beforeBalance);
    }

    function _ids(PoolId id) internal pure returns (PoolId[] memory ids) {
        ids = new PoolId[](1);
        ids[0] = id;
    }

    function _buy(LaunchMath.PoolPreview memory p, address stock, uint256 amount) internal {
        IERC20(stock).approve(address(swapRouter), amount);
        bool zeroForOne = Currency.unwrap(p.key.currency0) == stock;
        swapRouter.swap(
            p.key,
            IPoolManager.SwapParams(
                zeroForOne,
                -int256(amount),
                zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            ),
            PoolSwapTest.TestSettings(false, false),
            ""
        );
    }

    function _donate(
        LaunchMath.PoolPreview memory p,
        address meme,
        uint256 memeAmount,
        uint256 stockAmount
    ) internal {
        address asset0 = Currency.unwrap(p.key.currency0);
        address asset1 = Currency.unwrap(p.key.currency1);
        (uint256 amount0, uint256 amount1) =
            asset0 == meme ? (memeAmount, stockAmount) : (stockAmount, memeAmount);
        if (amount0 != 0) IERC20(asset0).approve(address(donor), amount0);
        if (amount1 != 0) IERC20(asset1).approve(address(donor), amount1);
        donor.donate(p.key, amount0, amount1, "");
    }
}
