import { Address, BigInt, Bytes, DataSourceContext, ethereum } from "@graphprotocol/graph-ts";
import { assert, beforeEach, clearStore, dataSourceMock, newMockEvent, test } from "matchstick-as/assembly/index";
import {
  AssetSupportUpdated,
  OwnershipTransferred,
  Paused,
  TradeExecuted,
  Unpaused
} from "../generated/CookStoveGateway/CookStoveGateway";
import { logId } from "../src/common";
import {
  handleStoveAssetSupport,
  handleStoveOwnership,
  handleStovePaused,
  handleStoveTrade,
  handleStoveUnpaused
} from "../src/stove-gateway";

const GATEWAY = Address.fromString("0x0000000000000000000000000000000000000010");
const ROUTER = Address.fromString("0x0000000000000000000000000000000000000011");
const OWNER = Address.fromString("0x0000000000000000000000000000000000000012");
const CALLER = Address.fromString("0x0000000000000000000000000000000000000013");
const USD6 = Address.fromString("0x0000000000000000000000000000000000000006");
const USD18 = Address.fromString("0x0000000000000000000000000000000000000018");
const STOCK_A = Address.fromString("0x0000000000000000000000000000000000000021");
const STOCK_B = Address.fromString("0x0000000000000000000000000000000000000022");
const QUOTE = Bytes.fromHexString("0xba00000000000000000000000000000000000000000000000000000000000025");
const address = (a: Address): ethereum.Value => ethereum.Value.fromAddress(a);
const amount = (n: string): ethereum.Value => ethereum.Value.fromUnsignedBigInt(BigInt.fromString(n));

function event(log: i32, values: ethereum.Value[]): ethereum.Event {
  const e = newMockEvent();
  e.address = GATEWAY;
  e.logIndex = BigInt.fromI32(log);
  e.transaction.from = OWNER;
  e.parameters = [];
  for (let i = 0; i < values.length; i++) e.parameters.push(new ethereum.EventParam(i.toString(), values[i]));
  return e;
}

function supported(log: i32, token: Address, active: boolean): AssetSupportUpdated {
  return changetype<AssetSupportUpdated>(event(log, [address(token), ethereum.Value.fromBoolean(active)]));
}

function trade(log: i32, buy: boolean, asset: Address, stock: Address, spent: string, received: string): TradeExecuted {
  return changetype<TradeExecuted>(event(log, [
    ethereum.Value.fromFixedBytes(QUOTE), address(CALLER), address(stock), ethereum.Value.fromBoolean(buy),
    address(buy ? asset : stock), address(buy ? stock : asset), amount(spent), amount(received), amount("17")
  ]));
}

beforeEach(() => {
  clearStore();
  const context = new DataSourceContext();
  context.setString("chainId", "97");
  context.setString("router", ROUTER.toHexString());
  dataSourceMock.setContext(context);
});

test("constructor initializes registry router, owner and settlement asset before Cook", () => {
  const initialOwner = changetype<OwnershipTransferred>(event(0, [address(Address.zero()), address(OWNER)]));
  handleStoveOwnership(initialOwner);
  handleStoveAssetSupport(supported(1, USD6, true));
  const gateway = GATEWAY.toHexString();
  assert.fieldEquals("StoveGateway", gateway, "chainId", "97");
  assert.fieldEquals("StoveGateway", gateway, "router", ROUTER.toHexString());
  assert.fieldEquals("StoveGateway", gateway, "owner", OWNER.toHexString());
  assert.fieldEquals("StoveGateway", gateway, "paused", "false");
  assert.fieldEquals("StoveGatewayAsset", GATEWAY.concat(USD6).toHexString(), "supported", "true");
  assert.fieldEquals("StoveGatewayChange", logId(initialOwner).toHexString(), "previousOwner", Address.zero().toHexString());
  assert.entityCount("StoveGatewayChange", 2);
  assert.entityCount("Protocol", 0);
  assert.entityCount("Launch", 0);
});

test("asset removal, pause and ownership changes retain event history", () => {
  const add = supported(1, USD6, true);
  const remove = supported(2, USD6, false);
  const pause = changetype<Paused>(event(3, [address(OWNER)]));
  const handoff = changetype<OwnershipTransferred>(event(4, [address(OWNER), address(CALLER)]));
  const unpause = changetype<Unpaused>(event(5, [address(CALLER)]));
  handleStoveAssetSupport(add);
  handleStoveAssetSupport(remove);
  handleStoveAssetSupport(supported(6, USD18, true));
  handleStovePaused(pause);
  assert.fieldEquals("StoveGateway", GATEWAY.toHexString(), "paused", "true");
  handleStoveOwnership(handoff);
  handleStoveUnpaused(unpause);
  assert.fieldEquals("StoveGateway", GATEWAY.toHexString(), "paused", "false");
  assert.fieldEquals("StoveGateway", GATEWAY.toHexString(), "owner", CALLER.toHexString());
  assert.fieldEquals("StoveGatewayAsset", GATEWAY.concat(USD6).toHexString(), "supported", "false");
  assert.fieldEquals("StoveGatewayAsset", GATEWAY.concat(USD18).toHexString(), "supported", "true");
  assert.fieldEquals("StoveGatewayChange", logId(add).toHexString(), "supported", "true");
  assert.fieldEquals("StoveGatewayChange", logId(remove).toHexString(), "supported", "false");
  assert.fieldEquals("StoveGatewayChange", logId(pause).toHexString(), "kind", "PAUSED");
  assert.fieldEquals("StoveGatewayChange", logId(unpause).toHexString(), "account", CALLER.toHexString());
  assert.fieldEquals("StoveGatewayChange", logId(handoff).toHexString(), "newOwner", CALLER.toHexString());
  assert.entityCount("StoveGatewayChange", 6);
});

test("mint and redeem in one transaction use event caller, raw units and input refunds", () => {
  const mint = trade(2, true, USD6, STOCK_A, "2000000", "2000000000000000000");
  const redeem = trade(3, false, USD6, STOCK_A, "1000000000000000000", "900001");
  const other = trade(4, true, USD18, STOCK_B, "2000000000000000000", "2000000");
  assert.bytesEquals(mint.transaction.hash, redeem.transaction.hash);
  handleStoveTrade(mint);
  handleStoveTrade(redeem);
  handleStoveTrade(other);

  assert.entityCount("StoveTrade", 3);
  assert.fieldEquals("StoveGateway", GATEWAY.toHexString(), "mintCount", "2");
  assert.fieldEquals("StoveGateway", GATEWAY.toHexString(), "redeemCount", "1");
  const usd6 = GATEWAY.concat(USD6).toHexString();
  const usd18 = GATEWAY.concat(USD18).toHexString();
  assert.fieldEquals("StoveGatewayAsset", usd6, "mintAmountIn", "2000000");
  assert.fieldEquals("StoveGatewayAsset", usd6, "redeemAmountOut", "900001");
  assert.fieldEquals("StoveGatewayAsset", usd18, "mintAmountIn", "2000000000000000000");
  assert.fieldEquals("StoveGatewayAsset", usd18, "redeemAmountOut", "0");

  for (let i = 0; i < 3; i++) {
    const e = [mint, redeem, other][i];
    const id = logId(e).toHexString();
    assert.fieldEquals("StoveTrade", id, "gateway", GATEWAY.toHexString());
    assert.fieldEquals("StoveTrade", id, "chainId", "97");
    assert.fieldEquals("StoveTrade", id, "quoteId", QUOTE.toHexString());
    assert.fieldEquals("StoveTrade", id, "caller", CALLER.toHexString());
    assert.fieldEquals("StoveTrade", id, "amountRefunded", "17");
    assert.fieldEquals("StoveTrade", id, "blockHash", e.block.hash.toHexString());
    assert.fieldEquals("StoveTrade", id, "txHash", e.transaction.hash.toHexString());
    assert.fieldEquals("StoveTrade", id, "logIndex", e.logIndex.toString());
    assert.fieldEquals("StoveTrade", id, "blockNumber", e.block.number.toString());
    assert.fieldEquals("StoveTrade", id, "timestamp", e.block.timestamp.toString());
  }
  assert.fieldEquals("StoveTrade", logId(mint).toHexString(), "inputToken", USD6.toHexString());
  assert.fieldEquals("StoveTrade", logId(mint).toHexString(), "stockAmount", "2000000000000000000");
  assert.fieldEquals("StoveTrade", logId(redeem).toHexString(), "inputToken", STOCK_A.toHexString());
  assert.fieldEquals("StoveTrade", logId(redeem).toHexString(), "settlementToken", USD6.toHexString());
  assert.fieldEquals("StoveTrade", logId(redeem).toHexString(), "settlementAmount", "900001");
  assert.fieldEquals("StoveTrade", logId(other).toHexString(), "stockToken", STOCK_B.toHexString());
});
