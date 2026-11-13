import { Address, BigInt, Bytes, DataSourceContext, ethereum } from "@graphprotocol/graph-ts";
import { assert, beforeEach, clearStore, createMockedFunction, dataSourceMock, describe, test } from "matchstick-as/assembly/index";
import { SwapExecuted } from "../generated/CookCore/CookCore";
import { QuickTradeExecuted } from "../generated/CookQuickTradeRouter/CookQuickTradeRouter";
import { TradeExecuted } from "../generated/CookStoveGateway/CookStoveGateway";
import { handleSwapExecuted } from "../src/core";
import { handleMarketCreated } from "../src/factory";
import { handleQuickTradeExecuted } from "../src/quick-trade";
import { handleStoveTradeExecuted } from "../src/stove-gateway";
import { eventId } from "../src/common";
import { ASSET, CORE, EXECUTOR, OTHER, POOL, TOKEN, USER, baseEvent, marketCreated, mockContracts, tuple, uint } from "./fixtures";

const ROUTER = Address.fromString("0x0000000000000000000000000000000000000011");
const GATEWAY = Address.fromString("0x0000000000000000000000000000000000000010");
const USDT = Address.fromString("0x0000000000000000000000000000000000000012");
const QUOTE = Bytes.fromHexString("0x00000000000000000000000000000000000000000000000000000000000000bb");
const CORE_EVENT = "0x87c4b7f3e23986532538300c26a7be43bc9cd12ad0053720bb9bcd0d8cb1234d";
const GATEWAY_EVENT = "0xc941dfe2dfafda94ebe3cb8ec9f46705098b1b4268b12904ca494a2599a935fb";
const QUICK_EVENT = "0xe30d2c1ff47dfbf66e92af9bf245bfb093baf4ca57ec2a91c7f56c5a809ecefc";

function topic(address: Address): Bytes {
  return Bytes.fromHexString("0x000000000000000000000000" + address.toHexString().slice(2));
}

function entry(event: ethereum.Event, address: Address, index: i32, signature: string, indexed: Bytes[], values: ethereum.Value[]): ethereum.Log {
  return new ethereum.Log(address, [Bytes.fromHexString(signature)].concat(indexed), ethereum.encode(tuple(values))!,
    event.block.hash, Bytes.fromI32(event.block.number.toI32()), event.transaction.hash, event.transaction.index,
    BigInt.fromI32(index), BigInt.fromI32(index), "mined", null);
}

function fill(emitter: Address, redeemed: i32, duplicate: bool = false): void {
  const swap = changetype<SwapExecuted>(baseEvent(CORE, 20));
  const gateway = changetype<TradeExecuted>(baseEvent(GATEWAY, 22));
  const final = changetype<QuickTradeExecuted>(baseEvent(ROUTER, 23));
  const addresses = [
    ethereum.Value.fromAddress(TOKEN), ethereum.Value.fromAddress(ASSET), ethereum.Value.fromBoolean(false),
    uint(100), uint(90), uint(0), uint(44), uint(40), uint(4), uint(2)
  ];
  final.parameters = [
    new ethereum.EventParam("operationId", ethereum.Value.fromFixedBytes(POOL)),
    new ethereum.EventParam("quoteId", ethereum.Value.fromFixedBytes(QUOTE)),
    new ethereum.EventParam("user", ethereum.Value.fromAddress(USER))
  ];
  for (let i = 0; i < addresses.length; i++) final.parameters.push(new ethereum.EventParam("", addresses[i]));
  const coreFields = [ethereum.Value.fromBoolean(false), uint(100), uint(44), uint(2), uint(0)];
  swap.parameters = [
    new ethereum.EventParam("token", ethereum.Value.fromAddress(TOKEN)),
    new ethereum.EventParam("payer", ethereum.Value.fromAddress(ROUTER)),
    new ethereum.EventParam("recipient", ethereum.Value.fromAddress(ROUTER))
  ];
  for (let i = 0; i < coreFields.length; i++) swap.parameters.push(new ethereum.EventParam("", coreFields[i]));
  const gatewayFields = [ethereum.Value.fromBoolean(false), ethereum.Value.fromAddress(ASSET),
    ethereum.Value.fromAddress(USDT), uint(redeemed), uint(90), uint(0)];
  gateway.parameters = [
    new ethereum.EventParam("quoteId", ethereum.Value.fromFixedBytes(QUOTE)),
    new ethereum.EventParam("caller", ethereum.Value.fromAddress(ROUTER)),
    new ethereum.EventParam("stockToken", ethereum.Value.fromAddress(ASSET))
  ];
  for (let i = 0; i < gatewayFields.length; i++) gateway.parameters.push(new ethereum.EventParam("", gatewayFields[i]));
  const logs = [
    entry(final, CORE, 20, CORE_EVENT, [topic(TOKEN), topic(ROUTER), topic(ROUTER)], coreFields),
    entry(final, GATEWAY, 22, GATEWAY_EVENT, [QUOTE, topic(ROUTER), topic(ASSET)], gatewayFields),
    entry(final, emitter, 23, QUICK_EVENT, [POOL, QUOTE, topic(USER)], addresses)
  ];
  const stove = entry(final, EXECUTOR, 21, "0x90f41575cc0b4dc1bee0c86316ebfe25823adb874970471bd19181d518ec626a",
    [QUOTE, topic(GATEWAY), topic(ROUTER)], [ethereum.Value.fromString("TESTs"), uint(3), uint(40), uint(93), uint(3), uint(90000)]);
  stove.data = Bytes.fromUint8Array(stove.data.slice(32));
  logs.push(stove);
  if (duplicate) logs.push(entry(final, CORE, 19, CORE_EVENT, [topic(TOKEN), topic(ROUTER), topic(ROUTER)], coreFields));
  swap.receipt!.logs = logs;
  gateway.receipt!.logs = logs;
  final.receipt!.logs = logs;
  handleSwapExecuted(swap);
  handleStoveTradeExecuted(gateway);
  handleQuickTradeExecuted(final);
  const accepted = emitter.equals(ROUTER) && redeemed == 40 && !duplicate;
  assert.entityCount("QuickTrade", accepted ? 1 : 0);
  assert.fieldEquals("Swap", eventId(swap).toHexString(), "payer", ROUTER.toHexString());
  assert.fieldEquals("StoveTrade", eventId(gateway).toHexString(), "caller", ROUTER.toHexString());
  assert.fieldEquals("Swap", eventId(swap).toHexString(), "trader", (accepted ? USER : ROUTER).toHexString());
  assert.fieldEquals("Market", TOKEN.toHexString(), "swapCount", "1");
  if (accepted) {
    assert.fieldEquals("QuickTrade", eventId(final).toHexString(), "stockRefunded", "4");
    assert.fieldEquals("QuickTrade", eventId(final).toHexString(), "coreLogIndex", "20");
    assert.fieldEquals("QuickTrade", eventId(final).toHexString(), "stoveFee", "3");
    assert.fieldEquals("StoveTrade", eventId(gateway).toHexString(), "quickTrade", eventId(final).toHexString());
  }
}

describe("Quick trade receipt attribution", () => {
  beforeEach(() => {
    clearStore();
    mockContracts();
    createMockedFunction(GATEWAY, "stoveRouter", "stoveRouter():(address)").returns([ethereum.Value.fromAddress(EXECUTOR)]);
    handleMarketCreated(marketCreated());
    const context = new DataSourceContext();
    context.setBytes("quickTradeRouter", ROUTER);
    context.setBytes("quickCore", CORE);
    context.setBytes("quickGateway", GATEWAY);
    context.setBytes("quickUSDT", USDT);
    context.setBytes("quickStove", EXECUTOR);
    dataSourceMock.setContext(context);
  });

  test("attributes a verified fill once and preserves the onchain payer", () => { fill(ROUTER, 40); });
  test("ignores an unrelated emitter", () => { fill(OTHER, 40); });
  test("ignores inconsistent Gateway settlement", () => { fill(ROUTER, 39); });
  test("ignores ambiguous Core fills", () => { fill(ROUTER, 40, true); });
});
