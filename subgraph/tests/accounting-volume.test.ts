import { BigDecimal, BigInt, ethereum, store } from "@graphprotocol/graph-ts";
import { assert, beforeEach, clearStore, createMockedFunction, describe, test } from "matchstick-as/assembly/index";
import { LpRewardsDonated, PairedIncomeClaimed, SwapExecuted, TradeFeeAllocated } from "../generated/CookCore/CookCore";
import { Swap as PoolSwapEvent } from "../generated/PoolManager/PoolManager";
import { handleLpRewardsDonated, handlePairedIncomeClaimed, handleSwapExecuted, handleTradeFeeAllocated } from "../src/core";
import { handleMarketCreated } from "../src/factory";
import { handlePoolSwap } from "../src/pool-manager";
import { eventId } from "../src/common";
import { ASSET, CORE, OTHER, POOL, TOKEN, USER, baseEvent, marketCreated, mockContracts, poolSwap, tuple, uint } from "./fixtures";

describe("settled volume and accounting", () => {
  beforeEach(() => { clearStore(); mockContracts(); });

  test("partial buys and sells count one user settlement after multiple signed pool segments", () => {
    mockFinalAccounting(0, 0, 3, 3, 3);
    handleMarketCreated(marketCreated());
    handlePoolSwap(poolSegment(12, 2, 10, 5, -20));
    handlePoolSwap(poolSegment(13, 3, 20, 10, -80));
    // Partial buy: ceil(100 * 10000 / 9900) = 102 gross, fee 2, requested 1000.
    allocateFee(14, 2, 2);
    const buy = userSwap(15, true, 102, 15, 2, 898);
    handleSwapExecuted(buy);

    assert.fieldEquals("Swap", eventId(buy).toHexString(), "amountIn", "102");
    assert.fieldEquals("Swap", eventId(buy).toHexString(), "pairedAmount", "100");
    assert.fieldEquals("Swap", eventId(buy).toHexString(), "cookFee", "2");
    assert.fieldEquals("Swap", eventId(buy).toHexString(), "unusedAmountIn", "898");
    assert.fieldEquals("Swap", eventId(buy).toHexString(), "tickAfter", "20");
    assertPrice(eventId(buy).toHexString(), "9");

    handlePoolSwap(poolSegment(16, 2, 10, -3, 18));
    handlePoolSwap(poolSegment(17, 1, 0, -5, 12));
    allocateFee(18, 1, 3);
    const sell = userSwap(19, false, 8, 29, 1, 92);
    handleSwapExecuted(sell);

    assert.fieldEquals("Swap", eventId(sell).toHexString(), "amountIn", "8");
    assert.fieldEquals("Swap", eventId(sell).toHexString(), "amountOut", "29");
    assert.fieldEquals("Swap", eventId(sell).toHexString(), "pairedAmount", "30");
    assert.fieldEquals("Swap", eventId(sell).toHexString(), "unusedAmountIn", "92");
    assert.fieldEquals("Swap", eventId(sell).toHexString(), "tickAfter", "0");
    assertPrice(eventId(sell).toHexString(), "1");
    assertPrice(eventId(buy).toHexString(), "9");
    assert.fieldEquals("Pool", POOL.toHexString(), "swapCount", "4");
    assert.fieldEquals("Market", TOKEN.toHexString(), "poolSwapCount", "4");
    assert.fieldEquals("Market", TOKEN.toHexString(), "swapCount", "2");
    assert.fieldEquals("Market", TOKEN.toHexString(), "buyCount", "1");
    assert.fieldEquals("Market", TOKEN.toHexString(), "sellCount", "1");
    assert.fieldEquals("Market", TOKEN.toHexString(), "cumulativeMemeVolume", "23");
    assert.fieldEquals("Market", TOKEN.toHexString(), "cumulativePairedVolume", "130");
    assert.fieldEquals("Asset", ASSET.toHexString(), "cumulativeVolume", "130");
    assert.fieldEquals("Asset", ASSET.toHexString(), "swapCount", "2");
    assert.fieldEquals("Market", TOKEN.toHexString(), "cumulativeTradeFees", "3");
    assert.fieldEquals("Market", TOKEN.toHexString(), "tradeSplitReserve", "3");
    assert.fieldEquals("Asset", ASSET.toHexString(), "currentLiability", "3");
    const day = TOKEN.toHexString() + "-1";
    const hour = TOKEN.toHexString() + "-24";
    for (let i = 0; i < 2; i++) {
      const entity = i == 0 ? "MarketDayData" : "MarketHourData";
      const id = i == 0 ? day : hour;
      assert.fieldEquals(entity, id, "poolSwapCount", "4");
      assert.fieldEquals(entity, id, "swapCount", "2");
      assert.fieldEquals(entity, id, "poolMemeVolume", "23");
      assert.fieldEquals(entity, id, "memeVolume", "23");
      assert.fieldEquals(entity, id, "poolPairedVolume", "130");
      assert.fieldEquals(entity, id, "pairedVolume", "130");
      assert.fieldEquals(entity, id, "tradeFees", "3");
    }
  });

  test("fee allocations, LP donations and both income purposes accumulate once per event", () => {
    // 100 fees = 30 donated + 20 Dev + 10 platform + 20 holder + 20 buyback.
    // All claims finish in this block: each eth_call already sees the remaining 40 liability.
    mockFinalAccounting(20, 20, 0, 100, 40);
    handleMarketCreated(marketCreated());
    handlePoolSwap(poolSegment(12, 2, 10, 100, -3960));
    allocateFee(13, 40, 40);
    donate(14, 12);
    const first = userSwap(15, true, 4000, 100, 40, 0);
    handleSwapExecuted(first);
    claimIncome(16, 4, 8);
    claimIncome(17, 1, 4);
    handlePoolSwap(poolSegment(18, 3, 20, 100, -5940));
    allocateFee(19, 60, 100);
    donate(20, 18);
    const second = userSwap(21, true, 6000, 100, 60, 0);
    handleSwapExecuted(second);
    const dev = claimIncome(22, 4, 12);
    const platform = claimIncome(23, 1, 6);

    assert.fieldEquals("Swap", eventId(first).toHexString(), "amountIn", "4000");
    assert.fieldEquals("Swap", eventId(first).toHexString(), "pairedAmount", "3960");
    assert.fieldEquals("Swap", eventId(first).toHexString(), "cookFee", "40");
    assert.fieldEquals("Swap", eventId(first).toHexString(), "unusedAmountIn", "0");
    assert.fieldEquals("Swap", eventId(second).toHexString(), "amountIn", "6000");
    assert.fieldEquals("Swap", eventId(second).toHexString(), "pairedAmount", "5940");
    assert.fieldEquals("Swap", eventId(second).toHexString(), "cookFee", "60");
    assert.fieldEquals("Swap", eventId(second).toHexString(), "unusedAmountIn", "0");
    assert.fieldEquals("Market", TOKEN.toHexString(), "cumulativePairedVolume", "9900");
    assert.fieldEquals("Asset", ASSET.toHexString(), "cumulativeVolume", "9900");

    for (let i = 0; i < 2; i++) {
      const entity = i == 0 ? "Market" : "Asset";
      const id = i == 0 ? TOKEN.toHexString() : ASSET.toHexString();
      assert.fieldEquals(entity, id, "cumulativeTradeFees", "100");
      assert.fieldEquals(entity, id, "cumulativeLpRewardsDonated", "30");
      assert.fieldEquals(entity, id, "cumulativeDevIncomeClaimed", "20");
      assert.fieldEquals(entity, id, "cumulativePlatformIncomeClaimed", "10");
    }
    assert.fieldEquals("Asset", ASSET.toHexString(), "currentLiability", "40");
    assert.fieldEquals("Market", TOKEN.toHexString(), "holderCollecting", "20");
    assert.fieldEquals("Market", TOKEN.toHexString(), "buybackBudget", "20");
    assert.fieldEquals("Market", TOKEN.toHexString(), "devClaimable", "0");
    assert.fieldEquals("Market", TOKEN.toHexString(), "platformClaimable", "0");
    assert.fieldEquals("MarketDayData", TOKEN.toHexString() + "-1", "tradeFees", "100");
    assert.fieldEquals("IncomeClaim", eventId(dev).toHexString(), "purposeName", "DEV");
    assert.fieldEquals("IncomeClaim", eventId(dev).toHexString(), "beneficiary", USER.toHexString());
    assert.fieldEquals("IncomeClaim", eventId(platform).toHexString(), "purposeName", "PLATFORM");
    assert.fieldEquals("IncomeClaim", eventId(platform).toHexString(), "beneficiary", OTHER.toHexString());
    assert.entityCount("FeeAllocation", 2);
    assert.entityCount("LpRewardDonation", 2);
    assert.entityCount("IncomeClaim", 4);
  });
});

function mockFinalAccounting(holder: i32, buyback: i32, reserve: i32, fees: i32, liability: i32): void {
  createMockedFunction(CORE, "accounting", "accounting(address):((uint128,uint128,uint128,uint128,uint128,uint128,uint128,uint256,uint256))")
    .withArgs([ethereum.Value.fromAddress(TOKEN)])
    .returns([tuple([uint(holder), uint(0), uint(0), uint(buyback), uint(0), uint(0), uint(reserve), uint(fees), uint(0)])]);
  createMockedFunction(CORE, "pairedAssetLiability", "pairedAssetLiability(address):(uint256)")
    .withArgs([ethereum.Value.fromAddress(ASSET)]).returns([uint(liability)]);
}

function poolSegment(log: i32, multiplier: i32, tick: i32, meme: i32, paired: i32): PoolSwapEvent {
  const event = poolSwap(multiplier, tick, log);
  event.parameters[2] = new ethereum.EventParam("amount0", ethereum.Value.fromSignedBigInt(BigInt.fromI32(meme)));
  event.parameters[3] = new ethereum.EventParam("amount1", ethereum.Value.fromSignedBigInt(BigInt.fromI32(paired)));
  return event;
}

function userSwap(log: i32, buy: boolean, amountIn: i32, amountOut: i32, fee: i32, unused: i32): SwapExecuted {
  const event = changetype<SwapExecuted>(baseEvent(CORE, log));
  event.parameters = [
    new ethereum.EventParam("token", ethereum.Value.fromAddress(TOKEN)),
    new ethereum.EventParam("payer", ethereum.Value.fromAddress(USER)),
    new ethereum.EventParam("recipient", ethereum.Value.fromAddress(USER)),
    new ethereum.EventParam("buyMeme", ethereum.Value.fromBoolean(buy)),
    new ethereum.EventParam("actualAmountIn", uint(amountIn)),
    new ethereum.EventParam("amountOut", uint(amountOut)),
    new ethereum.EventParam("cookFee", uint(fee)),
    new ethereum.EventParam("unusedAmountIn", uint(unused))
  ];
  return event;
}

function allocateFee(log: i32, fee: i32, cumulative: i32): void {
  const event = changetype<TradeFeeAllocated>(baseEvent(CORE, log));
  event.parameters = [
    new ethereum.EventParam("token", ethereum.Value.fromAddress(TOKEN)),
    new ethereum.EventParam("fee", uint(fee)),
    new ethereum.EventParam("cumulativeTradeFees", uint(cumulative))
  ];
  handleTradeFeeAllocated(event);
}

function donate(log: i32, amount: i32): void {
  const event = changetype<LpRewardsDonated>(baseEvent(CORE, log));
  event.parameters = [
    new ethereum.EventParam("token", ethereum.Value.fromAddress(TOKEN)),
    new ethereum.EventParam("amount", uint(amount))
  ];
  handleLpRewardsDonated(event);
}

function claimIncome(log: i32, purpose: i32, amount: i32): PairedIncomeClaimed {
  const event = changetype<PairedIncomeClaimed>(baseEvent(CORE, log));
  event.parameters = [
    new ethereum.EventParam("token", ethereum.Value.fromAddress(TOKEN)),
    new ethereum.EventParam("beneficiary", ethereum.Value.fromAddress(purpose == 1 ? OTHER : USER)),
    new ethereum.EventParam("purpose", uint(purpose)),
    new ethereum.EventParam("amount", uint(amount))
  ];
  handlePairedIncomeClaimed(event);
  return event;
}

function assertPrice(id: string, expected: string): void {
  const actual = store.get("Swap", id)!.get("pricePairedPerMemeAfter")!.toBigDecimal();
  let relative = actual.div(BigDecimal.fromString(expected)).minus(BigDecimal.fromString("1"));
  if (relative.lt(BigDecimal.zero())) relative = relative.times(BigDecimal.fromString("-1"));
  assert.assertTrue(relative.lt(BigDecimal.fromString("0.000000000000000000000000000001")));
}
