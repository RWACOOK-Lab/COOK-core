import { Address, BigDecimal, BigInt, Bytes, ethereum, store } from "@graphprotocol/graph-ts";
import { assert, clearStore, createMockedFunction, describe, test } from "matchstick-as/assembly/index";
import { PairedIncomeClaimed, SwapExecuted, TradeFeeAllocated } from "../generated/CookCore/CookCore";
import { eventId } from "../src/common";
import { handlePairedIncomeClaimed, handleSwapExecuted, handleTradeFeeAllocated } from "../src/core";
import { handleMarketCreated } from "../src/factory";
import { handlePoolSwap } from "../src/pool-manager";
import { handleTransfer } from "../src/token";
import { ASSET, CORE, FACTORY, MANAGER, OTHER, POOL, TOKEN, USER, baseEvent, marketCreated, mockContracts, poolSwap, transfer, uint } from "./fixtures";

const SECOND_TOKEN = Address.fromString("0x11000000000000000000000000000000000000ff");
const SECOND_POOL = Bytes.fromHexString("0x00000000000000000000000000000000000000000000000000000000000000bb");

describe("multiple markets in a creation block", () => {
  test("static swaps and income claims survive delayed Transfer replay", () => {
    clearStore();
    mockContracts();
    mockContracts(true, 18, SECOND_TOKEN, SECOND_POOL);
    createMockedFunction(FACTORY, "nativeIssuanceFeesAccrued", "nativeIssuanceFeesAccrued():(uint256)").returns([uint(20)]);

    // Existing sources process the block before either new Token template replays Transfers.
    handleMarketCreated(marketCreated());
    // Synthetic prices/ticks exercise handler/store behavior, without simulating AMM geometry.
    runPoolSwap(POOL, 2, 20, 11, 100, 495);
    allocateFee(TOKEN, 5, 5, 13);
    const firstSwap = userSwap(TOKEN, 100, 495, 5, 15);
    handleSwapExecuted(firstSwap);

    handleMarketCreated(marketCreated(true, SECOND_TOKEN, SECOND_POOL, 30));
    runPoolSwap(SECOND_POOL, 3, 30, 31, 200, 990);
    allocateFee(SECOND_TOKEN, 10, 10, 33);
    const secondSwap = userSwap(SECOND_TOKEN, 200, 990, 10, 35);
    handleSwapExecuted(secondSwap);

    runPoolSwap(POOL, 4, 40, 40, 50, 198);
    allocateFee(TOKEN, 2, 7, 42);
    const lastSwap = userSwap(TOKEN, 50, 198, 2, 44, OTHER);
    handleSwapExecuted(lastSwap);
    claimDev(TOKEN, 1, 45);
    claimDev(SECOND_TOKEN, 2, 46);
    assert.fieldEquals("Protocol", "COOK", "holderCount", "0");

    // Replay both creation prefixes and subsequent Transfers in their original log order.
    replay(TOKEN, Address.zero(), FACTORY, 1000, 0);
    replay(TOKEN, FACTORY, CORE, 993, 2);
    replay(TOKEN, CORE, MANAGER, 993, 4);
    replay(TOKEN, FACTORY, Address.zero(), 7, 5);
    replay(TOKEN, MANAGER, USER, 100, 12);
    replay(TOKEN, USER, OTHER, 40, 16);
    replay(TOKEN, USER, Address.zero(), 10, 17);
    replay(SECOND_TOKEN, Address.zero(), FACTORY, 1000, 20);
    replay(SECOND_TOKEN, FACTORY, CORE, 993, 22);
    replay(SECOND_TOKEN, CORE, MANAGER, 993, 24);
    replay(SECOND_TOKEN, FACTORY, Address.zero(), 7, 25);
    replay(SECOND_TOKEN, MANAGER, USER, 200, 32);
    replay(SECOND_TOKEN, USER, OTHER, 200, 36);
    replay(SECOND_TOKEN, OTHER, Address.zero(), 25, 37);
    replay(TOKEN, MANAGER, OTHER, 50, 41);

    assert.fieldEquals("Market", TOKEN.toHexString(), "totalSupply", "983");
    assert.fieldEquals("Market", TOKEN.toHexString(), "cumulativeBurned", "17");
    assert.fieldEquals("Market", TOKEN.toHexString(), "eligibleSupply", "140");
    assert.fieldEquals("Market", TOKEN.toHexString(), "holderCount", "2");
    assert.fieldEquals("Market", TOKEN.toHexString(), "swapCount", "2");
    assert.fieldEquals("Market", TOKEN.toHexString(), "cumulativePairedVolume", "693");
    assert.fieldEquals("Market", TOKEN.toHexString(), "cumulativeTradeFees", "7");
    assert.fieldEquals("Holder", TOKEN.concat(MANAGER).toHexString(), "balance", "843");
    assert.fieldEquals("Holder", TOKEN.concat(USER).toHexString(), "balance", "50");
    assert.fieldEquals("Holder", TOKEN.concat(OTHER).toHexString(), "balance", "90");
    assert.fieldEquals("Market", TOKEN.toHexString(), "cumulativeDevIncomeClaimed", "1");
    assert.fieldEquals("Holder", TOKEN.concat(MANAGER).toHexString(), "cumulativeSent", "150");

    assert.fieldEquals("Market", SECOND_TOKEN.toHexString(), "totalSupply", "968");
    assert.fieldEquals("Market", SECOND_TOKEN.toHexString(), "cumulativeBurned", "32");
    assert.fieldEquals("Market", SECOND_TOKEN.toHexString(), "eligibleSupply", "175");
    assert.fieldEquals("Market", SECOND_TOKEN.toHexString(), "holderCount", "1");
    assert.fieldEquals("Market", SECOND_TOKEN.toHexString(), "swapCount", "1");
    assert.fieldEquals("Market", SECOND_TOKEN.toHexString(), "cumulativePairedVolume", "990");
    assert.fieldEquals("Market", SECOND_TOKEN.toHexString(), "cumulativeTradeFees", "10");
    assert.fieldEquals("Holder", SECOND_TOKEN.concat(MANAGER).toHexString(), "balance", "793");
    assert.fieldEquals("Holder", SECOND_TOKEN.concat(USER).toHexString(), "balance", "0");
    assert.fieldEquals("Holder", SECOND_TOKEN.concat(OTHER).toHexString(), "balance", "175");
    assert.fieldEquals("Market", SECOND_TOKEN.toHexString(), "cumulativeDevIncomeClaimed", "2");

    assert.fieldEquals("Protocol", "COOK", "marketCount", "2");
    assert.fieldEquals("Protocol", "COOK", "swapCount", "3");
    assert.fieldEquals("Protocol", "COOK", "buyCount", "3");
    assert.fieldEquals("Protocol", "COOK", "sellCount", "0");
    assert.fieldEquals("Protocol", "COOK", "holderCount", "3");
    assert.fieldEquals("Protocol", "COOK", "nativeIssuanceFeesAccrued", "20");
    assert.fieldEquals("Asset", ASSET.toHexString(), "marketCount", "2");
    assert.fieldEquals("Asset", ASSET.toHexString(), "swapCount", "3");
    assert.fieldEquals("Asset", ASSET.toHexString(), "cumulativeVolume", "1683");
    assert.fieldEquals("Asset", ASSET.toHexString(), "cumulativeTradeFees", "17");
    assert.fieldEquals("Asset", ASSET.toHexString(), "cumulativeDevIncomeClaimed", "3");
    assert.entityCount("TokenTransfer", 15);
    assert.entityCount("LiquidityChange", 2);
    assert.entityCount("PendingMarket", 0);
    assert.fieldEquals("MarketDayData", TOKEN.toHexString() + "-1", "pairedVolume", "693");
    assert.fieldEquals("MarketDayData", TOKEN.toHexString() + "-1", "poolPairedVolume", "693");
    assert.fieldEquals("MarketDayData", SECOND_TOKEN.toHexString() + "-1", "pairedVolume", "990");
    assert.fieldEquals("MarketDayData", SECOND_TOKEN.toHexString() + "-1", "poolPairedVolume", "990");

    assertPrice("Swap", eventId(firstSwap).toHexString(), "pricePairedPerMemeAfter", "4");
    assertPrice("Swap", eventId(secondSwap).toHexString(), "pricePairedPerMemeAfter", "9");
    assertPrice("Swap", eventId(lastSwap).toHexString(), "pricePairedPerMemeAfter", "16");
    assert.fieldEquals("Swap", eventId(firstSwap).toHexString(), "tickAfter", "20");
    assert.fieldEquals("Swap", eventId(secondSwap).toHexString(), "tickAfter", "30");
    assert.fieldEquals("Swap", eventId(lastSwap).toHexString(), "tickAfter", "40");
    assertPrice("Market", TOKEN.toHexString(), "currentFdvPaired", "0.000000000000015728");
    assertPrice("Market", SECOND_TOKEN.toHexString(), "currentFdvPaired", "0.000000000000008712");
  });
});

function runPoolSwap(pool: Bytes, multiplier: i32, tick: i32, log: i32, meme: i32, paired: i32): void {
  const event = poolSwap(multiplier, tick, log);
  event.parameters[0] = new ethereum.EventParam("id", ethereum.Value.fromFixedBytes(pool));
  event.parameters[2] = new ethereum.EventParam("amount0", ethereum.Value.fromSignedBigInt(BigInt.fromI32(meme)));
  event.parameters[3] = new ethereum.EventParam("amount1", ethereum.Value.fromSignedBigInt(BigInt.fromI32(-paired)));
  handlePoolSwap(event);
}

function userSwap(token: Address, meme: i32, paired: i32, fee: i32, log: i32, recipient: Address = USER): SwapExecuted {
  const event = changetype<SwapExecuted>(baseEvent(CORE, log));
  event.parameters = [
    new ethereum.EventParam("token", ethereum.Value.fromAddress(token)),
    new ethereum.EventParam("payer", ethereum.Value.fromAddress(USER)),
    new ethereum.EventParam("recipient", ethereum.Value.fromAddress(recipient)),
    new ethereum.EventParam("buyMeme", ethereum.Value.fromBoolean(true)),
    new ethereum.EventParam("actualAmountIn", uint(paired + fee)),
    new ethereum.EventParam("amountOut", uint(meme)),
    new ethereum.EventParam("cookFee", uint(fee)),
    new ethereum.EventParam("unusedAmountIn", uint(0))
  ];
  return event;
}

function allocateFee(token: Address, fee: i32, cumulative: i32, log: i32): void {
  const event = changetype<TradeFeeAllocated>(baseEvent(CORE, log));
  event.parameters = [
    new ethereum.EventParam("token", ethereum.Value.fromAddress(token)),
    new ethereum.EventParam("fee", uint(fee)),
    new ethereum.EventParam("cumulativeTradeFees", uint(cumulative))
  ];
  handleTradeFeeAllocated(event);
}

function claimDev(token: Address, amount: i32, log: i32): void {
  const event = changetype<PairedIncomeClaimed>(baseEvent(CORE, log));
  event.parameters = [
    new ethereum.EventParam("token", ethereum.Value.fromAddress(token)),
    new ethereum.EventParam("beneficiary", ethereum.Value.fromAddress(USER)),
    new ethereum.EventParam("purpose", uint(4)),
    new ethereum.EventParam("amount", uint(amount))
  ];
  handlePairedIncomeClaimed(event);
}

function replay(token: Address, from: Address, to: Address, amount: i32, log: i32): void {
  const event = transfer(from, to, amount, log);
  event.address = token;
  handleTransfer(event);
}

function assertPrice(type: string, id: string, field: string, expected: string): void {
  const actual = store.get(type, id)!.get(field)!.toBigDecimal();
  let relative = actual.div(BigDecimal.fromString(expected)).minus(BigDecimal.fromString("1"));
  if (relative.lt(BigDecimal.zero())) relative = relative.times(BigDecimal.fromString("-1"));
  assert.assertTrue(relative.lt(BigDecimal.fromString("0.000000000000000000000000000001")));
}
