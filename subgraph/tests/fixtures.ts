import { Address, BigInt, Bytes, ethereum } from "@graphprotocol/graph-ts";
import { createMockedFunction, newMockEvent } from "matchstick-as/assembly/index";
import { MarketCreated } from "../generated/CookFactory/CookFactory";
import { Transfer } from "../generated/templates/CookToken/CookToken";
import { Swap, ModifyLiquidity } from "../generated/PoolManager/PoolManager";
import { MarketRegistered } from "../generated/CookCore/CookCore";
import { handleMarketRegistered } from "../src/core";
import { handleModifyLiquidity } from "../src/pool-manager";

// Numeric and little-endian address ordering deliberately disagree.
export const TOKEN = Address.fromString("0x10000000000000000000000000000000000000ff");
export const ASSET = Address.fromString("0x2000000000000000000000000000000000000001");
export const FACTORY = Address.fromString("0x0000000000000000000000000000000000000003");
export const CORE = Address.fromString("0x0000000000000000000000000000000000000004");
export const MANAGER = Address.fromString("0x0000000000000000000000000000000000000005");
export const EXECUTOR = Address.fromString("0x0000000000000000000000000000000000000006");
export const REGISTRY = Address.fromString("0x0000000000000000000000000000000000000007");
export const USER = Address.fromString("0x0000000000000000000000000000000000000008");
export const OTHER = Address.fromString("0x0000000000000000000000000000000000000009");
export const POOL = Bytes.fromHexString("0x00000000000000000000000000000000000000000000000000000000000000aa");
export const Q96 = BigInt.fromString("79228162514264337593543950336");

export function uint(value: i32): ethereum.Value {
  return ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(value));
}

export function tuple(values: ethereum.Value[]): ethereum.Value {
  return ethereum.Value.fromTuple(changetype<ethereum.Tuple>(values));
}

export function baseEvent(address: Address, log: i32, block: i32 = 100): ethereum.Event {
  const event = newMockEvent();
  event.address = address;
  event.logIndex = BigInt.fromI32(log);
  event.block.number = BigInt.fromI32(block);
  event.block.timestamp = BigInt.fromI32(86410);
  return event;
}

export function mockAccounting(holderCollecting: i32 = 17, buybackBudget: i32 = 80, token: Address = TOKEN): void {
  createMockedFunction(CORE, "accounting", "accounting(address):((uint128,uint128,uint128,uint128,uint128,uint128,uint128,uint256,uint256))")
    .withArgs([ethereum.Value.fromAddress(token)])
    .returns([tuple([uint(holderCollecting), uint(0), uint(0), uint(buybackBudget), uint(0), uint(0), uint(0), uint(0), uint(0)])]);
}

export function mockContracts(memeIsToken0: boolean = true, decimals: i32 = 18, token: Address = TOKEN, pool: Bytes = POOL): void {
  createMockedFunction(FACTORY, "core", "core():(address)").returns([ethereum.Value.fromAddress(CORE)]);
  createMockedFunction(FACTORY, "assetRegistry", "assetRegistry():(address)").returns([ethereum.Value.fromAddress(REGISTRY)]);
  createMockedFunction(FACTORY, "nativeIssuanceFee", "nativeIssuanceFee():(uint256)").returns([uint(10)]);
  createMockedFunction(FACTORY, "nativeIssuanceFeesAccrued", "nativeIssuanceFeesAccrued():(uint256)").returns([uint(10)]);
  createMockedFunction(CORE, "poolManager", "poolManager():(address)").returns([ethereum.Value.fromAddress(MANAGER)]);
  createMockedFunction(CORE, "swapExecutor", "swapExecutor():(address)").returns([ethereum.Value.fromAddress(EXECUTOR)]);
  createMockedFunction(FACTORY, "issuanceFeeRecipient", "issuanceFeeRecipient():(address)").returns([ethereum.Value.fromAddress(USER)]);
  createMockedFunction(FACTORY, "tradeFeeRecipient", "tradeFeeRecipient():(address)").returns([ethereum.Value.fromAddress(OTHER)]);
  createMockedFunction(CORE, "pairedAssetLiability", "pairedAssetLiability(address):(uint256)")
    .withArgs([ethereum.Value.fromAddress(ASSET)]).returns([uint(97)]);
  createMockedFunction(token, "name", "name():(string)").returns([ethereum.Value.fromString("Meme")]);
  createMockedFunction(token, "symbol", "symbol():(string)").returns([ethereum.Value.fromString("MEME")]);
  createMockedFunction(token, "decimals", "decimals():(uint8)").returns([ethereum.Value.fromI32(18)]);
  createMockedFunction(ASSET, "name", "name():(string)").returns([ethereum.Value.fromString("Stock")]);
  createMockedFunction(ASSET, "symbol", "symbol():(string)").returns([ethereum.Value.fromString("STOCK")]);
  createMockedFunction(ASSET, "decimals", "decimals():(uint8)").returns([ethereum.Value.fromI32(decimals)]);
  createMockedFunction(CORE, "market", "market(address):((address,address,address,bytes32,uint16,uint8,uint8,uint8,uint40,uint128,uint128,uint8,bool))")
    .withArgs([ethereum.Value.fromAddress(token)])
    .returns([tuple([ethereum.Value.fromAddress(ASSET), ethereum.Value.fromAddress(USER), ethereum.Value.fromAddress(USER), ethereum.Value.fromFixedBytes(pool), uint(100), uint(20), uint(20), uint(20), uint(0), uint(0), uint(0), uint(0), ethereum.Value.fromBoolean(memeIsToken0)])]);
  createMockedFunction(CORE, "creatorClaimable", "creatorClaimable(address):(uint256,uint256)")
    .withArgs([ethereum.Value.fromAddress(token)])
    .returns([uint(0), uint(0)]);
  createMockedFunction(CORE, "launchPosition", "launchPosition(address):(int24,int24,bytes32,uint128,bool)")
    .withArgs([ethereum.Value.fromAddress(token)])
    .returns([ethereum.Value.fromI32(memeIsToken0 ? 0 : -60), ethereum.Value.fromI32(memeIsToken0 ? 60 : 0), ethereum.Value.fromFixedBytes(pool), uint(500), ethereum.Value.fromBoolean(true)]);
  // This block-final tick deliberately differs from each event's price.
  createMockedFunction(CORE, "observation", "observation(address):((uint16,uint16,uint40,uint40,int64,int24,bool))")
    .withArgs([ethereum.Value.fromAddress(token)])
    .returns([tuple([uint(2), uint(1), uint(100), uint(100), uint(1000), ethereum.Value.fromI32(120), ethereum.Value.fromBoolean(true)])]);
  mockAccounting(17, 80, token);
}

export function marketCreated(memeIsToken0: boolean = true, token: Address = TOKEN, pool: Bytes = POOL, createdLog: i32 = 10): MarketCreated {
  const registered = changetype<MarketRegistered>(baseEvent(CORE, createdLog - 9));
  registered.parameters = [
    new ethereum.EventParam("token", ethereum.Value.fromAddress(token)),
    new ethereum.EventParam("pairedAsset", ethereum.Value.fromAddress(ASSET)),
    new ethereum.EventParam("poolId", ethereum.Value.fromFixedBytes(pool))
  ];
  handleMarketRegistered(registered);
  handleModifyLiquidity(modifyLiquidity(500, memeIsToken0 ? 0 : -60, memeIsToken0 ? 60 : 0, createdLog - 7, pool));
  const event = changetype<MarketCreated>(baseEvent(FACTORY, createdLog));
  event.parameters = [
    new ethereum.EventParam("token", ethereum.Value.fromAddress(token)),
    new ethereum.EventParam("pairedAsset", ethereum.Value.fromAddress(ASSET)),
    new ethereum.EventParam("poolId", ethereum.Value.fromFixedBytes(pool)),
    new ethereum.EventParam("creator", ethereum.Value.fromAddress(USER)),
    new ethereum.EventParam("devRecipient", ethereum.Value.fromAddress(USER)),
    new ethereum.EventParam("initialSupply", uint(1000)),
    new ethereum.EventParam("initialSqrtPriceX96", ethereum.Value.fromUnsignedBigInt(Q96)),
    new ethereum.EventParam("initialTick", ethereum.Value.fromI32(0)),
    new ethereum.EventParam("liquidity", uint(500)),
    new ethereum.EventParam("burnedTail", uint(7))
  ];
  return event;
}

export function transfer(from: Address, to: Address, amount: i32, log: i32, block: i32 = 100): Transfer {
  const event = changetype<Transfer>(baseEvent(TOKEN, log, block));
  event.parameters = [
    new ethereum.EventParam("from", ethereum.Value.fromAddress(from)),
    new ethereum.EventParam("to", ethereum.Value.fromAddress(to)),
    new ethereum.EventParam("amount", uint(amount))
  ];
  return event;
}

export function poolSwap(multiplier: i32, tick: i32, log: i32): Swap {
  const event = changetype<Swap>(baseEvent(MANAGER, log));
  event.parameters = [
    new ethereum.EventParam("id", ethereum.Value.fromFixedBytes(POOL)),
    new ethereum.EventParam("sender", ethereum.Value.fromAddress(EXECUTOR)),
    new ethereum.EventParam("amount0", ethereum.Value.fromSignedBigInt(BigInt.fromI32(-10))),
    new ethereum.EventParam("amount1", uint(20)),
    new ethereum.EventParam("sqrtPriceX96", ethereum.Value.fromUnsignedBigInt(Q96.times(BigInt.fromI32(multiplier)))),
    new ethereum.EventParam("liquidity", uint(600)),
    new ethereum.EventParam("tick", ethereum.Value.fromI32(tick)),
    new ethereum.EventParam("fee", uint(0))
  ];
  return event;
}

export function modifyLiquidity(delta: i32, lower: i32, upper: i32, log: i32, pool: Bytes = POOL): ModifyLiquidity {
  const event = changetype<ModifyLiquidity>(baseEvent(MANAGER, log));
  event.parameters = [
    new ethereum.EventParam("id", ethereum.Value.fromFixedBytes(pool)),
    new ethereum.EventParam("sender", ethereum.Value.fromAddress(OTHER)),
    new ethereum.EventParam("tickLower", ethereum.Value.fromI32(lower)),
    new ethereum.EventParam("tickUpper", ethereum.Value.fromI32(upper)),
    new ethereum.EventParam("liquidityDelta", ethereum.Value.fromSignedBigInt(BigInt.fromI32(delta))),
    new ethereum.EventParam("salt", ethereum.Value.fromFixedBytes(pool))
  ];
  return event;
}
