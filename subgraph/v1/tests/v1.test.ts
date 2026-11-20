import { Address, BigInt, Bytes, DataSourceContext, ethereum } from "@graphprotocol/graph-ts";
import { assert, beforeEach, clearStore, dataSourceMock, newMockEvent, test } from "matchstick-as/assembly/index";
import { LaunchCreated, PoolRegistered } from "../generated/Factory/CookV1Factory";
import { Swap } from "../generated/PoolManager/PoolManager";
import { TradeExecuted } from "../generated/CookStoveGateway/CookStoveGateway";
import { QuotePolicyChanged } from "../generated/Policy/CookV1Policy";
import { CompoundSkipped, FeesHarvested, RevenueAllocated } from "../generated/Vault/CookV1Vault";
import { MemeBurned, Transfer } from "../generated/templates/MemeToken/CookV1Token";
import { Launch } from "../generated/schema";
import { logId } from "../src/common";
import { handleLaunch, handlePool } from "../src/factory";
import { handlePolicyChanged } from "../src/policy";
import { handleSwap } from "../src/pool";
import { handleStoveTrade } from "../src/stove-gateway";
import { handleBurn, handleTransfer } from "../src/token";
import { handleAllocated, handleCompoundSkipped, handleHarvest } from "../src/vault";

const MEME = Address.fromString("0x0000000000000000000000000000000000002000");
const STOCK_A = Address.fromString("0x0000000000000000000000000000000000001000");
const STOCK_B = Address.fromString("0x0000000000000000000000000000000000003000");
const VAULT = Address.fromString("0x0000000000000000000000000000000000004000");
const MANAGER = Address.fromString("0x0000000000000000000000000000000000005000");
const USER = Address.fromString("0x0000000000000000000000000000000000006000");
const POOL_A = Bytes.fromHexString("0x00000000000000000000000000000000000000000000000000000000000000a1");
const POOL_B = Bytes.fromHexString("0x00000000000000000000000000000000000000000000000000000000000000b1");
const OTHER = Bytes.fromHexString("0x00000000000000000000000000000000000000000000000000000000000000ff");
let sequence = 0;

function uint(value: i32): ethereum.Value {
  return ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(value));
}
function int(value: i32): ethereum.Value {
  return ethereum.Value.fromSignedBigInt(BigInt.fromI32(value));
}
function address(value: Address): ethereum.Value {
  return ethereum.Value.fromAddress(value);
}
function bytes(value: Bytes): ethereum.Value {
  return ethereum.Value.fromFixedBytes(value);
}
function event(values: ethereum.Value[]): ethereum.Event {
  const e = newMockEvent();
  e.logIndex = BigInt.fromI32(sequence++);
  e.parameters = [];
  for (let i = 0; i < values.length; ++i) {
    e.parameters.push(new ethereum.EventParam(i.toString(), values[i]));
  }
  return e;
}

beforeEach(() => {
  clearStore();
  sequence = 0;
  const context = new DataSourceContext();
  context.setString("chainId", "31337");
  context.setString("vault", VAULT.toHexString());
  dataSourceMock.setContext(context);
  handleLaunch(changetype<LaunchCreated>(event([
    address(MEME), address(USER), address(USER), ethereum.Value.fromString("Meme"),
    ethereum.Value.fromString("MEME"), uint(1000), uint(10000), uint(4000), uint(2000), uint(1000), bytes(OTHER),
    ethereum.Value.fromAddressArray([STOCK_B, STOCK_A])
  ])));
  handlePool(changetype<PoolRegistered>(event([
    bytes(POOL_B), address(MEME), address(STOCK_B), address(MEME), address(STOCK_B), uint(10000), int(60),
    int(-60), int(60), uint(100), uint(101), uint(100), uint(500), uint(496), uint(234), uint(4), uint(5000), uint(2)
  ])));
  handlePool(changetype<PoolRegistered>(event([
    bytes(POOL_A), address(MEME), address(STOCK_A), address(STOCK_A), address(MEME), uint(10000), int(60),
    int(-60), int(60), uint(100), uint(101), uint(100), uint(500), uint(497), uint(123), uint(3), uint(5000), uint(1)
  ])));
});

function swap(pool: Bytes, amount0: i32, amount1: i32): void {
  handleSwap(changetype<Swap>(event([
    bytes(pool), address(USER), int(amount0), int(amount1), uint(120), uint(123), int(0), uint(10000)
  ])));
}

function transfer(from: Address, to: Address, value: i32): void {
  const e = changetype<Transfer>(event([address(from), address(to), uint(value)]));
  e.address = MEME;
  handleTransfer(e);
}

function burn(pool: Bytes, source: i32, value: i32, supply: i32): void {
  handleBurn(changetype<MemeBurned>(event([
    address(MEME), uint(source), bytes(pool), address(USER), uint(value), uint(supply)
  ])));
}

test("nullable reason preserves explicit zero for revoke and skip events", () => {
  const revoke = changetype<QuotePolicyChanged>(event([address(USER), uint(2), ethereum.Value.fromBoolean(false)]));
  handlePolicyChanged(revoke);
  assert.fieldEquals("LedgerEvent", logId(revoke).toHexString(), "reason", "0");
  const skip = changetype<CompoundSkipped>(event([bytes(POOL_A), uint(0)]));
  handleCompoundSkipped(skip);
  assert.fieldEquals("LedgerEvent", logId(skip).toHexString(), "reason", "0");
});

test("dual-pool volume handles both token orders and excludes unrelated swaps", () => {
  const stocks = Launch.load(MEME)!.stocks;
  assert.i32Equals(stocks.length, 2);
  assert.bytesEquals(stocks[0], STOCK_B);
  assert.bytesEquals(stocks[1], STOCK_A);
  swap(POOL_A, -10, 100);
  swap(POOL_B, -200, 20);
  swap(OTHER, -500, 600);
  assert.entityCount("Swap", 2);
  assert.fieldEquals("LaunchPool", POOL_A.toHexString(), "stockVolume", "10");
  assert.fieldEquals("LaunchPool", POOL_A.toHexString(), "buyCount", "1");
  assert.fieldEquals("LaunchPool", POOL_B.toHexString(), "stockVolume", "20");
  assert.fieldEquals("LaunchPool", POOL_B.toHexString(), "sellCount", "1");
  assert.fieldEquals("Launch", MEME.toHexString(), "memeVolume", "300");
});

test("native zero-delta Swap updates pool state and history without counting a trade", () => {
  swap(POOL_A, -10, 100);
  swap(POOL_A, 5, -50);
  const zero = changetype<Swap>(event([
    bytes(POOL_A), address(USER), int(0), int(0), uint(135), uint(156), int(-7), uint(10000)
  ]));
  handleSwap(zero);

  const poolId = POOL_A.toHexString();
  assert.fieldEquals("LaunchPool", poolId, "sqrtPriceX96", "135");
  assert.fieldEquals("LaunchPool", poolId, "tick", "-7");
  assert.fieldEquals("LaunchPool", poolId, "activeLiquidity", "156");
  assert.fieldEquals("LaunchPool", poolId, "stockVolume", "15");
  assert.fieldEquals("LaunchPool", poolId, "memeVolume", "150");
  assert.fieldEquals("LaunchPool", poolId, "buyCount", "1");
  assert.fieldEquals("LaunchPool", poolId, "sellCount", "1");
  assert.fieldEquals("LaunchPool", poolId, "swapCount", "3");
  assert.fieldEquals("Launch", MEME.toHexString(), "memeVolume", "150");
  assert.entityCount("Swap", 3);
  const swapId = logId(zero).toHexString();
  assert.fieldEquals("Swap", swapId, "stockAmount", "0");
  assert.fieldEquals("Swap", swapId, "memeAmount", "0");
  assert.fieldEquals("Swap", swapId, "isBuy", "false");
});

test("creation block seeds mint exactly once and counts multiple native burns", () => {
  transfer(Address.zero(), VAULT, 1000);
  transfer(VAULT, MANAGER, 497);
  transfer(VAULT, Address.zero(), 3);
  burn(POOL_A, 1, 3, 997);
  transfer(VAULT, MANAGER, 496);
  transfer(VAULT, Address.zero(), 4);
  burn(POOL_B, 1, 4, 993);
  transfer(MANAGER, USER, 101);
  transfer(USER, Address.zero(), 1);
  burn(OTHER, 0, 1, 992);
  assert.entityCount("Burn", 3);
  assert.fieldEquals("Launch", MEME.toHexString(), "totalSupply", "992");
  assert.fieldEquals("Launch", MEME.toHexString(), "burned", "8");
  assert.fieldEquals("Holder", MEME.concat(VAULT).toHexString(), "balance", "0");
  assert.fieldEquals("Holder", MEME.concat(MANAGER).toHexString(), "balance", "892");
  assert.fieldEquals("Holder", MEME.concat(USER).toHexString(), "balance", "100");
});

test("harvest and allocation update each raw currency once", () => {
  handleHarvest(changetype<FeesHarvested>(event([bytes(POOL_A), uint(9), uint(10)])));
  handleAllocated(changetype<RevenueAllocated>(event([
    bytes(POOL_A), address(STOCK_A), ethereum.Value.fromArray([uint(0), uint(1), uint(3), uint(1), uint(0), uint(0)]), uint(4)
  ])));
  handleAllocated(changetype<RevenueAllocated>(event([
    bytes(POOL_A), address(MEME), ethereum.Value.fromArray([uint(1), uint(2), uint(0), uint(0), uint(1), uint(6)]), uint(0)
  ])));
  assert.fieldEquals("FeeLedger", POOL_A.concat(STOCK_A).toHexString(), "received", "9");
  assert.fieldEquals("FeeLedger", POOL_A.concat(STOCK_A).toHexString(), "rounding", "4");
  assert.fieldEquals("FeeLedger", POOL_A.concat(MEME).toHexString(), "received", "10");
  assert.fieldEquals("AssetLedger", STOCK_A.toHexString(), "liability", "9");
  assert.fieldEquals("AssetLedger", MEME.toHexString(), "liability", "4");
  assert.entityCount("Swap", 0);
});

test("a Stove fill in a Cook swap transaction never changes Cook accounting", () => {
  swap(POOL_A, 60, -50);
  handleHarvest(changetype<FeesHarvested>(event([bytes(POOL_A), uint(9), uint(10)])));
  const context = new DataSourceContext();
  context.setString("chainId", "31337");
  context.setString("router", MANAGER.toHexString());
  dataSourceMock.setContext(context);
  const fill = changetype<TradeExecuted>(event([
    bytes(OTHER), address(USER), address(STOCK_A), ethereum.Value.fromBoolean(true),
    address(STOCK_B), address(STOCK_A), uint(75), uint(60), uint(25)
  ]));

  handleStoveTrade(fill);

  assert.entityCount("StoveTrade", 1);
  assert.entityCount("Swap", 1);
  assert.fieldEquals("LaunchPool", POOL_A.toHexString(), "stockVolume", "60");
  assert.fieldEquals("LaunchPool", POOL_A.toHexString(), "positionLiquidity", "123");
  assert.fieldEquals("LaunchPool", POOL_A.toHexString(), "buybackNonce", "0");
  assert.fieldEquals("Launch", MEME.toHexString(), "memeVolume", "50");
  assert.fieldEquals("FeeLedger", POOL_A.concat(STOCK_A).toHexString(), "received", "9");
  assert.entityCount("RewardEpoch", 0);
  assert.entityCount("LedgerEvent", 1);
});
