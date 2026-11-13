import { Address, BigInt, Bytes, Wrapped, ethereum } from "@graphprotocol/graph-ts";
import { assert, beforeEach, clearStore, createMockedFunction, describe, test } from "matchstick-as/assembly/index";
import { AssetSupportUpdated, OwnershipTransferred, Paused, TradeExecuted, Unpaused } from "../generated/CookStoveGateway/CookStoveGateway";
import { handleStoveAssetSupportUpdated, handleStoveOwnershipTransferred, handleStovePaused, handleStoveTradeExecuted, handleStoveUnpaused } from "../src/stove-gateway";
import { handleMarketCreated } from "../src/factory";
import { eventId } from "../src/common";
import { StoveTrade } from "../generated/schema";
import { ASSET, EXECUTOR, OTHER, POOL, TOKEN, USER, baseEvent, marketCreated, mockContracts, uint } from "./fixtures";

const GATEWAY = Address.fromString("0x0000000000000000000000000000000000000010");
const SECOND_ASSET = Address.fromString("0x0000000000000000000000000000000000000011");

function topic(address: Address): Bytes {
  return Bytes.fromHexString("0x000000000000000000000000" + address.toHexString().slice(2));
}

// Exact StoveRouter event ABI shape; reconstructed logs, not a historical receipt replay.
function routerLog(event: TradeExecuted, isBuy: boolean, fee: string = "3", extended: boolean = false): ethereum.Log {
  const signature = extended
    ? "0x14ff04ecaa0a171ca6bd90ff8c0f85c2e5bb90d2093565b7cdd20871fe79ca20"
    : isBuy
    ? "0x26a68bfaca32c249ce4285d42e67981843d6bb3a1d2aa7043e32f7ab44be5d50"
    : "0x90f41575cc0b4dc1bee0c86316ebfe25823adb874970471bd19181d518ec626a";
  const stock = event.params.isBuy ? event.params.amountOutReceived : event.params.amountInSpent;
  const fields = [
    ethereum.Value.fromString("TSLAs"), uint(0), ethereum.Value.fromUnsignedBigInt(stock),
    ethereum.Value.fromUnsignedBigInt(isBuy ? event.params.amountInSpent : event.params.amountOutReceived),
    ethereum.Value.fromUnsignedBigInt(BigInt.fromString(fee)), uint(2000000000)
  ];
  if (extended) fields.push(uint(0));
  const encoded = ethereum.encode(ethereum.Value.fromTuple(changetype<ethereum.Tuple>(fields)))!;
  const data = Bytes.fromUint8Array(encoded.slice(32));
  return new ethereum.Log(EXECUTOR, [Bytes.fromHexString(signature), event.params.quoteId, topic(GATEWAY), topic(USER)],
    data, event.block.hash, Bytes.fromI32(event.block.number.toI32()), event.transaction.hash,
    event.transaction.index, event.logIndex.minus(BigInt.fromI32(1)), event.transactionLogIndex, "mined", new Wrapped(false));
}

function receiptLogs(event: TradeExecuted, logs: ethereum.Log[]): void {
  event.receipt!.logs = logs;
}

function assertUnknownFee(event: TradeExecuted): void {
  const saved = StoveTrade.load(eventId(event))!;
  assert.booleanEquals(saved.feeAmount === null, true);
  assert.booleanEquals(saved.feeToken === null, true);
}

function trade(isBuy: boolean, log: i32, asset: Address = ASSET, assetAmount: string = "", stock: Address = TOKEN, stockAmount: string = "20"): TradeExecuted {
  const event = changetype<TradeExecuted>(baseEvent(GATEWAY, log));
  const amount = assetAmount.length == 0
    ? uint(isBuy ? 90 : 85)
    : ethereum.Value.fromUnsignedBigInt(BigInt.fromString(assetAmount));
  const stockRaw = ethereum.Value.fromUnsignedBigInt(BigInt.fromString(stockAmount));
  event.parameters = [
    new ethereum.EventParam("quoteId", ethereum.Value.fromFixedBytes(POOL)),
    new ethereum.EventParam("caller", ethereum.Value.fromAddress(USER)),
    new ethereum.EventParam("stockToken", ethereum.Value.fromAddress(stock)),
    new ethereum.EventParam("isBuy", ethereum.Value.fromBoolean(isBuy)),
    new ethereum.EventParam("inputToken", ethereum.Value.fromAddress(isBuy ? asset : stock)),
    new ethereum.EventParam("outputToken", ethereum.Value.fromAddress(isBuy ? stock : asset)),
    new ethereum.EventParam("amountInSpent", isBuy ? amount : stockRaw),
    new ethereum.EventParam("amountOutReceived", isBuy ? stockRaw : amount),
    new ethereum.EventParam("amountRefunded", uint(isBuy ? 10 : 0))
  ];
  return event;
}

function ownership(owner: Address, log: i32): OwnershipTransferred {
  const event = changetype<OwnershipTransferred>(baseEvent(GATEWAY, log));
  event.parameters = [
    new ethereum.EventParam("previousOwner", ethereum.Value.fromAddress(Address.zero())),
    new ethereum.EventParam("newOwner", ethereum.Value.fromAddress(owner))
  ];
  return event;
}

function support(asset: Address, supported: boolean, log: i32): AssetSupportUpdated {
  const event = changetype<AssetSupportUpdated>(baseEvent(GATEWAY, log));
  event.parameters = [
    new ethereum.EventParam("assetToken", ethereum.Value.fromAddress(asset)),
    new ethereum.EventParam("supported", ethereum.Value.fromBoolean(supported))
  ];
  return event;
}

describe("Stove gateway indexing", () => {
  beforeEach(() => {
    clearStore();
    createMockedFunction(GATEWAY, "stoveRouter", "stoveRouter():(address)").returns([ethereum.Value.fromAddress(EXECUTOR)]);
  });

  test("reads uniquely matched Router fees in both directions, including real zero fees", () => {
    const buy = trade(true, 20);
    receiptLogs(buy, [routerLog(buy, true, "2031093279839518484")]);
    // Calldata belongs to an enclosing smart wallet; receipt matching does not decode it.
    buy.transaction.input = Bytes.fromHexString("0x12345678");
    handleStoveTradeExecuted(buy);
    assert.fieldEquals("StoveTrade", eventId(buy).toHexString(), "feeAmount", "2031093279839518484");
    assert.fieldEquals("StoveTrade", eventId(buy).toHexString(), "feeToken", ASSET.toHexString());
    const sell = trade(false, 22, SECOND_ASSET);
    receiptLogs(sell, [routerLog(sell, false, "0")]);
    handleStoveTradeExecuted(sell);
    assert.fieldEquals("StoveTrade", eventId(sell).toHexString(), "feeAmount", "0");
    assert.fieldEquals("StoveTrade", eventId(sell).toHexString(), "feeToken", SECOND_ASSET.toHexString());
  });

  test("matches each trade independently in a transaction with several Gateway executions", () => {
    const first = trade(true, 20);
    const second = trade(true, 22);
    second.parameters[0] = new ethereum.EventParam("quoteId", ethereum.Value.fromFixedBytes(Bytes.fromHexString("0x" + "02".repeat(32))));
    const firstLog = routerLog(first, true, "11");
    const secondLog = routerLog(second, true, "22");
    receiptLogs(first, [secondLog, firstLog]);
    receiptLogs(second, [secondLog, firstLog]);
    handleStoveTradeExecuted(first);
    handleStoveTradeExecuted(second);
    assert.fieldEquals("StoveTrade", eventId(first).toHexString(), "feeAmount", "11");
    assert.fieldEquals("StoveTrade", eventId(second).toHexString(), "feeAmount", "22");
  });

  test("never invents fees from missing, malformed, forged or unrelated receipt logs", () => {
    for (let mode = 0; mode < 13; mode++) {
      const event = trade(true, 30 + mode);
      const entry = routerLog(event, true);
      if (mode == 0) entry.address = OTHER;
      if (mode == 1) entry.topics[0] = Bytes.fromHexString("0x90f41575cc0b4dc1bee0c86316ebfe25823adb874970471bd19181d518ec626a");
      if (mode == 2) entry.topics[1] = Bytes.fromHexString("0x" + "ff".repeat(32));
      if (mode == 3) entry.topics[2] = topic(OTHER);
      if (mode == 4) entry.topics[3] = topic(OTHER);
      if (mode == 5) entry.transactionHash = Bytes.fromHexString("0x" + "ff".repeat(32));
      if (mode == 6) entry.blockHash = Bytes.fromHexString("0x" + "ff".repeat(32));
      if (mode == 7) entry.logIndex = event.logIndex.plus(BigInt.fromI32(1));
      if (mode == 8) entry.removed = new Wrapped(true);
      if (mode == 9) entry.data = Bytes.fromHexString("0x01");
      if (mode == 10) entry.topics.pop();
      receiptLogs(event, [entry]);
      if (mode == 11) event.receipt = null;
      if (mode == 12) event.receipt!.status = BigInt.fromI32(0);
      handleStoveTradeExecuted(event);
      assertUnknownFee(event);
    }
  });

  test("keeps ambiguous duplicate Router evidence unknown and rejects wrong stock amounts", () => {
    const duplicate = trade(true, 50);
    receiptLogs(duplicate, [routerLog(duplicate, true, "1"), routerLog(duplicate, true, "2")]);
    handleStoveTradeExecuted(duplicate);
    assertUnknownFee(duplicate);
    const wrongAmount = trade(true, 52);
    const entry = routerLog(wrongAmount, true);
    wrongAmount.parameters[7] = new ethereum.EventParam("amountOutReceived", uint(999));
    receiptLogs(wrongAmount, [entry]);
    handleStoveTradeExecuted(wrongAmount);
    assertUnknownFee(wrongAmount);
  });

  test("records raw buy/sell settlement without changing COOK AMM volume", () => {
    mockContracts();
    handleMarketCreated(marketCreated());
    handleStoveOwnershipTransferred(ownership(USER, 9));
    handleStoveAssetSupportUpdated(support(ASSET, true, 10));
    const buy = trade(true, 12);
    const sell = trade(false, 13);
    handleStoveTradeExecuted(buy);
    handleStoveTradeExecuted(sell);
    assert.entityCount("StoveTrade", 2);
    assert.fieldEquals("StoveTrade", eventId(buy).toHexString(), "quoteId", POOL.toHexString());
    assert.fieldEquals("StoveTrade", eventId(buy).toHexString(), "caller", USER.toHexString());
    assert.fieldEquals("StoveTrade", eventId(buy).toHexString(), "assetToken", ASSET.toHexString());
    assert.fieldEquals("StoveTrade", eventId(buy).toHexString(), "gatewayAsset", GATEWAY.concat(ASSET).toHexString());
    assert.fieldEquals("StoveTrade", eventId(buy).toHexString(), "stockToken", TOKEN.toHexString());
    assert.fieldEquals("StoveTrade", eventId(buy).toHexString(), "amountInSpent", "90");
    assert.fieldEquals("StoveTrade", eventId(buy).toHexString(), "amountRefunded", "10");
    assert.fieldEquals("StoveTrade", eventId(sell).toHexString(), "inputToken", TOKEN.toHexString());
    assert.fieldEquals("StoveTrade", eventId(sell).toHexString(), "outputToken", ASSET.toHexString());
    assert.fieldEquals("StoveTrade", eventId(sell).toHexString(), "assetToken", ASSET.toHexString());
    assert.fieldEquals("StoveTrade", eventId(sell).toHexString(), "amountOutReceived", "85");
    assert.fieldEquals("StoveGateway", GATEWAY.toHexString(), "tradeCount", "2");
    assert.fieldEquals("StoveGateway", GATEWAY.toHexString(), "buyCount", "1");
    assert.fieldEquals("StoveGateway", GATEWAY.toHexString(), "sellCount", "1");
    assert.fieldEquals("StoveGatewayAsset", GATEWAY.concat(ASSET).toHexString(), "cumulativeAssetVolume", "175");
    assert.entityCount("StoveGatewayAsset", 1);
    assert.fieldEquals("StoveGatewayAsset", GATEWAY.concat(ASSET).toHexString(), "supported", "true");
    assert.fieldEquals("Protocol", "COOK", "swapCount", "0");
    assert.fieldEquals("Market", TOKEN.toHexString(), "cumulativePairedVolume", "0");
    assert.fieldEquals("Asset", ASSET.toHexString(), "cumulativeVolume", "0");
    assert.entityCount("Swap", 0);
    assert.entityCount("PoolSwap", 0);
  });

  test("keeps both assets' raw settlement volumes and trade counts separate", () => {
    handleStoveAssetSupportUpdated(support(ASSET, true, 16));
    handleStoveAssetSupportUpdated(support(SECOND_ASSET, true, 17));
    const buy = trade(true, 20, SECOND_ASSET, "9000000000000000000");
    const sell = trade(false, 21, SECOND_ASSET, "8500000000000000000");
    handleStoveTradeExecuted(trade(true, 18, ASSET, "90000000"));
    handleStoveTradeExecuted(trade(false, 19, ASSET, "85000000"));
    handleStoveTradeExecuted(buy);
    handleStoveTradeExecuted(sell);
    assert.entityCount("StoveGatewayAsset", 2);
    assert.fieldEquals("StoveGateway", GATEWAY.toHexString(), "tradeCount", "4");
    assert.fieldEquals("StoveGateway", GATEWAY.toHexString(), "buyCount", "2");
    assert.fieldEquals("StoveGateway", GATEWAY.toHexString(), "sellCount", "2");
    const firstId = GATEWAY.concat(ASSET).toHexString();
    const secondId = GATEWAY.concat(SECOND_ASSET).toHexString();
    assert.fieldEquals("StoveGatewayAsset", firstId, "cumulativeAssetVolume", "175000000");
    assert.fieldEquals("StoveGatewayAsset", secondId, "cumulativeAssetVolume", "17500000000000000000");
    assert.fieldEquals("StoveGatewayAsset", secondId, "assetToken", SECOND_ASSET.toHexString());
    assert.fieldEquals("StoveGatewayAsset", secondId, "gateway", GATEWAY.toHexString());
    assert.fieldEquals("StoveGatewayAsset", secondId, "tradeCount", "2");
    assert.fieldEquals("StoveGatewayAsset", secondId, "buyCount", "1");
    assert.fieldEquals("StoveGatewayAsset", secondId, "sellCount", "1");
    assert.fieldEquals("StoveTrade", eventId(buy).toHexString(), "assetToken", SECOND_ASSET.toHexString());
    assert.fieldEquals("StoveTrade", eventId(sell).toHexString(), "gatewayAsset", secondId);
    assert.entityCount("Protocol", 0);
    assert.entityCount("Market", 0);
    assert.entityCount("Asset", 0);
  });

  test("indexes deployment allowlists and final owner while only USDT trades", () => {
    handleStoveOwnershipTransferred(ownership(USER, 1));
    handleStoveAssetSupportUpdated(support(ASSET, true, 2));
    handleStoveAssetSupportUpdated(support(SECOND_ASSET, true, 3));
    const transfer = ownership(OTHER, 4);
    transfer.parameters[0] = new ethereum.EventParam("previousOwner", ethereum.Value.fromAddress(USER));
    handleStoveOwnershipTransferred(transfer);
    // Synthetic settlement for the current two-share funding flow, not a receipt replay.
    const buy = trade(true, 5, ASSET, "700000000000000000000", TOKEN, "2000000000000000000");
    handleStoveTradeExecuted(buy);

    const usdt = GATEWAY.concat(ASSET).toHexString();
    const usdc = GATEWAY.concat(SECOND_ASSET).toHexString();
    assert.fieldEquals("StoveGateway", GATEWAY.toHexString(), "owner", OTHER.toHexString());
    assert.fieldEquals("StoveGateway", GATEWAY.toHexString(), "tradeCount", "1");
    assert.fieldEquals("StoveGateway", GATEWAY.toHexString(), "sellCount", "0");
    assert.entityCount("StoveAssetSupportChange", 2);
    assert.entityCount("StoveGatewayAsset", 2);
    assert.entityCount("StoveTrade", 1);
    assert.fieldEquals("StoveTrade", eventId(buy).toHexString(), "amountOutReceived", "2000000000000000000");
    assert.fieldEquals("StoveGatewayAsset", usdt, "supported", "true");
    assert.fieldEquals("StoveGatewayAsset", usdt, "tradeCount", "1");
    assert.fieldEquals("StoveGatewayAsset", usdt, "cumulativeAssetVolume", "700000000000000000000");
    assert.fieldEquals("StoveGatewayAsset", usdc, "supported", "true");
    assert.fieldEquals("StoveGatewayAsset", usdc, "tradeCount", "0");
    assert.fieldEquals("StoveGatewayAsset", usdc, "cumulativeAssetVolume", "0");
    assert.entityCount("Protocol", 0);
    assert.entityCount("Swap", 0);
    assert.entityCount("PoolSwap", 0);
  });

  test("preserves TSLA zero-decimal and TSLAs 18-decimal fork settlement values", () => {
    // Settlement values from deployments/stove-fork-test/1792058096056-*/evidence.json
    // and 1792066272210-*/evidence.json; reconstructed events, not receipt-log replay.
    const asset = Address.fromString("0x09671802Cc9Bbf6402f2e7a07b220Aa7b43D8c91");
    const stocks = [
      Address.fromString("0x504fCD24e5B229B514F1647623Da5Fd3DAb42de7"),
      Address.fromString("0x0389323a59C289111808d167B080253150948231")
    ];
    const buySpent = ["1820871464393179127941", "1824246238716148295426"];
    const buyReceived = ["5", "5000000000000000000"];
    const buyRefunds = ["181169658976931202685", "177794884653962035200"];
    const sellSpent = ["1", "1000000000000000000"];
    const sellReceived = ["356975047249889637868", "356423496879889668350"];
    handleStoveAssetSupportUpdated(support(asset, true, 1));
    for (let i = 0; i < stocks.length; i++) {
      const buy = trade(true, 2 + i * 2, asset, buySpent[i], stocks[i], buyReceived[i]);
      buy.parameters[8] = new ethereum.EventParam("amountRefunded", ethereum.Value.fromUnsignedBigInt(BigInt.fromString(buyRefunds[i])));
      const sell = trade(false, 3 + i * 2, asset, sellReceived[i], stocks[i], sellSpent[i]);
      handleStoveTradeExecuted(buy);
      handleStoveTradeExecuted(sell);
      assert.fieldEquals("StoveTrade", eventId(buy).toHexString(), "stockToken", stocks[i].toHexString());
      assert.fieldEquals("StoveTrade", eventId(buy).toHexString(), "amountInSpent", buySpent[i]);
      assert.fieldEquals("StoveTrade", eventId(buy).toHexString(), "amountOutReceived", buyReceived[i]);
      assert.fieldEquals("StoveTrade", eventId(buy).toHexString(), "amountRefunded", buyRefunds[i]);
      assert.fieldEquals("StoveTrade", eventId(sell).toHexString(), "amountInSpent", sellSpent[i]);
      assert.fieldEquals("StoveTrade", eventId(sell).toHexString(), "amountOutReceived", sellReceived[i]);
      assert.fieldEquals("StoveTrade", eventId(sell).toHexString(), "assetToken", asset.toHexString());
    }
    // Both stocks settle in the same USDT; stock raw amounts and refunds are not asset volume.
    assert.entityCount("StoveGatewayAsset", 1);
    assert.entityCount("StoveTrade", 4);
    assert.fieldEquals("StoveGatewayAsset", GATEWAY.concat(asset).toHexString(), "cumulativeAssetVolume", "4358516247239106729585");
    assert.fieldEquals("StoveGatewayAsset", GATEWAY.concat(asset).toHexString(), "tradeCount", "4");
    assert.entityCount("Protocol", 0);
    assert.entityCount("Asset", 0);
    assert.entityCount("Market", 0);
  });

  test("reads the fee from the extended QA buy event", () => {
    const buy = trade(true, 2, ASSET, "2999999999999999655", TOKEN, "2090696401015481");
    receiptLogs(buy, [routerLog(buy, true, "2031093279839518484", true)]);
    handleStoveTradeExecuted(buy);
    assert.fieldEquals("StoveTrade", eventId(buy).toHexString(), "feeAmount", "2031093279839518484");
  });

  test("keeps fees unknown when an extended QA buy reports another debit", () => {
    const buy = trade(true, 2, ASSET, "3000000000000000000", TOKEN, "2090696401015481");
    const other = trade(true, 2, ASSET, "2999999999999999655", TOKEN, "2090696401015481");
    receiptLogs(buy, [routerLog(other, true, "2031093279839518484", true)]);
    handleStoveTradeExecuted(buy);
    assertUnknownFee(buy);
  });

  test("tracks deployment ownership, rotations and pause events independently", () => {
    handleStoveOwnershipTransferred(ownership(USER, 1));
    assert.fieldEquals("StoveGateway", GATEWAY.toHexString(), "router", EXECUTOR.toHexString());
    assert.entityCount("StoveGatewayAsset", 0);
    assert.fieldEquals("StoveGateway", GATEWAY.toHexString(), "owner", USER.toHexString());
    assert.fieldEquals("StoveGateway", GATEWAY.toHexString(), "paused", "false");
    handleStoveOwnershipTransferred(ownership(OTHER, 2));
    const paused = changetype<Paused>(baseEvent(GATEWAY, 3));
    paused.parameters = [new ethereum.EventParam("account", ethereum.Value.fromAddress(OTHER))];
    handleStovePaused(paused);
    assert.fieldEquals("StoveGateway", GATEWAY.toHexString(), "owner", OTHER.toHexString());
    assert.fieldEquals("StoveGateway", GATEWAY.toHexString(), "paused", "true");
    const unpaused = changetype<Unpaused>(baseEvent(GATEWAY, 4));
    unpaused.parameters = paused.parameters;
    handleStoveUnpaused(unpaused);
    assert.fieldEquals("StoveGateway", GATEWAY.toHexString(), "paused", "false");
    assert.entityCount("Protocol", 0);
    assert.entityCount("Market", 0);
    assert.entityCount("Asset", 0);
  });

  test("indexes initial support, additions, removals and re-additions without losing history", () => {
    handleStoveOwnershipTransferred(ownership(USER, 1));
    const initial = support(ASSET, true, 2);
    handleStoveAssetSupportUpdated(initial);
    const firstId = GATEWAY.concat(ASSET).toHexString();
    const secondId = GATEWAY.concat(SECOND_ASSET).toHexString();
    assert.entityCount("StoveGatewayAsset", 1);
    assert.fieldEquals("StoveGatewayAsset", firstId, "supported", "true");
    assert.fieldEquals("StoveGatewayAsset", firstId, "cumulativeAssetVolume", "0");
    assert.fieldEquals("StoveGatewayAsset", firstId, "tradeCount", "0");

    handleStoveAssetSupportUpdated(support(SECOND_ASSET, true, 3));
    handleStoveTradeExecuted(trade(true, 4, ASSET));
    handleStoveTradeExecuted(trade(false, 5, SECOND_ASSET));
    const removal = support(ASSET, false, 6);
    handleStoveAssetSupportUpdated(removal);
    assert.entityCount("StoveGatewayAsset", 2);
    assert.fieldEquals("StoveGatewayAsset", firstId, "supported", "false");
    assert.fieldEquals("StoveGatewayAsset", firstId, "tradeCount", "1");
    assert.fieldEquals("StoveGatewayAsset", firstId, "cumulativeAssetVolume", "90");
    assert.fieldEquals("StoveGatewayAsset", secondId, "supported", "true");
    assert.fieldEquals("StoveGatewayAsset", secondId, "cumulativeAssetVolume", "85");
    assert.entityCount("StoveTrade", 2);
    assert.fieldEquals("StoveAssetSupportChange", eventId(initial).toHexString(), "supported", "true");
    assert.fieldEquals("StoveAssetSupportChange", eventId(removal).toHexString(), "supported", "false");
    assert.fieldEquals("StoveAssetSupportChange", eventId(removal).toHexString(), "gatewayAsset", firstId);
    assert.fieldEquals("StoveAssetSupportChange", eventId(removal).toHexString(), "assetToken", ASSET.toHexString());
    assert.fieldEquals("StoveAssetSupportChange", eventId(removal).toHexString(), "transactionHash", removal.transaction.hash.toHexString());
    assert.fieldEquals("StoveAssetSupportChange", eventId(removal).toHexString(), "logIndex", "6");
    assert.fieldEquals("StoveAssetSupportChange", eventId(removal).toHexString(), "blockNumber", removal.block.number.toString());
    assert.fieldEquals("StoveAssetSupportChange", eventId(removal).toHexString(), "timestamp", removal.block.timestamp.toString());

    handleStoveAssetSupportUpdated(support(ASSET, true, 7));
    assert.entityCount("StoveAssetSupportChange", 4);
    assert.fieldEquals("StoveGatewayAsset", firstId, "supported", "true");
    assert.fieldEquals("StoveGatewayAsset", firstId, "cumulativeAssetVolume", "90");
    assert.fieldEquals("StoveGateway", GATEWAY.toHexString(), "tradeCount", "2");
  });
});
