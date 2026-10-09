import { Address, BigDecimal, BigInt } from "@graphprotocol/graph-ts";
import { assert, beforeEach, clearStore, describe, newMockEvent, test } from "matchstick-as/assembly/index";
import { Market } from "../generated/schema";
import { contractInitialFdv, sqrtPriceX96ToPairedPrice } from "../src/common";
import { updatePoolSwapSnapshots, updateUserSwapSnapshots } from "../src/snapshots";

const MARKET_ADDRESS = Address.fromString("0x00000000000000000000000000000000000000a1");

function market(price: string, tick: i32): Market {
  const entity = new Market(MARKET_ADDRESS);
  entity.currentPricePairedPerMeme = BigDecimal.fromString(price);
  entity.currentTick = tick;
  return entity;
}

describe("market snapshots", () => {
  beforeEach(() => {
    clearStore();
  });

  test("separates raw pool movement from COOK user volume", () => {
    const event = newMockEvent();
    event.block.timestamp = BigInt.fromI32(86410);
    event.block.number = BigInt.fromI32(100);
    const current = market("2", 10);

    updatePoolSwapSnapshots(current, BigInt.fromI32(50), BigInt.fromI32(100), event);
    updateUserSwapSnapshots(
      current,
      BigInt.fromI32(50),
      BigInt.fromI32(95),
      BigInt.fromI32(5),
      true,
      event
    );

    const id = MARKET_ADDRESS.toHexString() + "-1";
    assert.fieldEquals("MarketDayData", id, "poolSwapCount", "1");
    assert.fieldEquals("MarketDayData", id, "swapCount", "1");
    assert.fieldEquals("MarketDayData", id, "poolPairedVolume", "100");
    assert.fieldEquals("MarketDayData", id, "pairedVolume", "95");
    assert.fieldEquals("MarketDayData", id, "tradeFees", "5");
  });

  test("updates OHLC for protocol pool swaps without adding user volume", () => {
    const event = newMockEvent();
    event.block.timestamp = BigInt.fromI32(3601);
    event.block.number = BigInt.fromI32(200);
    const current = market("2", 10);
    updatePoolSwapSnapshots(current, BigInt.fromI32(1), BigInt.fromI32(2), event);

    current.currentPricePairedPerMeme = BigDecimal.fromString("3");
    current.currentTick = 20;
    event.block.number = BigInt.fromI32(201);
    updatePoolSwapSnapshots(current, BigInt.fromI32(1), BigInt.fromI32(3), event);

    const id = MARKET_ADDRESS.toHexString() + "-1";
    assert.fieldEquals("MarketHourData", id, "open", "2");
    assert.fieldEquals("MarketHourData", id, "high", "3");
    assert.fieldEquals("MarketHourData", id, "close", "3");
    assert.fieldEquals("MarketHourData", id, "maxTick", "20");
    assert.fieldEquals("MarketHourData", id, "swapCount", "0");
    assert.fieldEquals("MarketHourData", id, "poolSwapCount", "2");
  });

  test("hour and day boundaries isolate OHLC, counts and volumes", () => {
    const event = newMockEvent();
    const current = market("2", 10);
    const times = [86399, 86400, 90000];
    const prices = ["2", "3", "1"];
    const ticks = [10, 20, 5];
    const memes = [2, 3, 5];
    const paired = [4, 9, 5];
    for (let i = 0; i < times.length; i++) {
      event.block.timestamp = BigInt.fromI32(times[i]);
      event.block.number = BigInt.fromI32(100 + i);
      current.currentPricePairedPerMeme = BigDecimal.fromString(prices[i]);
      current.currentTick = ticks[i];
      updatePoolSwapSnapshots(current, BigInt.fromI32(memes[i]), BigInt.fromI32(paired[i]), event);
      updateUserSwapSnapshots(current, BigInt.fromI32(memes[i]), BigInt.fromI32(paired[i]), BigInt.fromI32(i + 1), i != 1, event);
    }

    const previousDay = MARKET_ADDRESS.toHexString() + "-0";
    const nextDay = MARKET_ADDRESS.toHexString() + "-1";
    assert.fieldEquals("MarketDayData", previousDay, "date", "0");
    assert.fieldEquals("MarketDayData", previousDay, "close", "2");
    assert.fieldEquals("MarketDayData", previousDay, "swapCount", "1");
    assert.fieldEquals("MarketDayData", previousDay, "pairedVolume", "4");
    assert.fieldEquals("MarketDayData", previousDay, "tradeFees", "1");
    assert.fieldEquals("MarketDayData", previousDay, "lastBlock", "100");
    assert.fieldEquals("MarketDayData", nextDay, "date", "86400");
    assert.fieldEquals("MarketDayData", nextDay, "open", "3");
    assert.fieldEquals("MarketDayData", nextDay, "high", "3");
    assert.fieldEquals("MarketDayData", nextDay, "low", "1");
    assert.fieldEquals("MarketDayData", nextDay, "close", "1");
    assert.fieldEquals("MarketDayData", nextDay, "swapCount", "2");
    assert.fieldEquals("MarketDayData", nextDay, "poolSwapCount", "2");
    assert.fieldEquals("MarketDayData", nextDay, "pairedVolume", "14");
    assert.fieldEquals("MarketDayData", nextDay, "poolPairedVolume", "14");
    assert.fieldEquals("MarketDayData", nextDay, "tradeFees", "5");
    assert.fieldEquals("MarketDayData", nextDay, "firstBlock", "101");
    assert.fieldEquals("MarketDayData", nextDay, "lastBlock", "102");
    for (let i = 0; i < prices.length; i++) {
      const id = MARKET_ADDRESS.toHexString() + "-" + (23 + i).toString();
      assert.fieldEquals("MarketHourData", id, "periodStartUnix", (82800 + i * 3600).toString());
      assert.fieldEquals("MarketHourData", id, "open", prices[i]);
      assert.fieldEquals("MarketHourData", id, "close", prices[i]);
      assert.fieldEquals("MarketHourData", id, "swapCount", "1");
      assert.fieldEquals("MarketHourData", id, "poolSwapCount", "1");
      assert.fieldEquals("MarketHourData", id, "memeVolume", memes[i].toString());
      assert.fieldEquals("MarketHourData", id, "tradeFees", (i + 1).toString());
    }
    assert.entityCount("MarketHourData", 3);
    assert.entityCount("MarketDayData", 2);
  });
});

describe("issuance valuation", () => {
  test("matches contract FDV orientation at Q96 price", () => {
    const q96 = BigInt.fromString("79228162514264337593543950336");
    const supply = BigInt.fromString("1000000000000000000000");
    assert.stringEquals(contractInitialFdv(supply, q96, 18, true).toString(), "1000");
    assert.stringEquals(contractInitialFdv(supply, q96, 18, false).toString(), "1000");
  });

  test("eight-decimal pricing respects both directions and contract FDV floor order", () => {
    const q96 = BigInt.fromString("79228162514264337593543950336");
    const doubled = q96.times(BigInt.fromI32(2));
    const expected = ["40000000000", "2500000000"];
    for (let i = 0; i < expected.length; i++) {
      const price = sqrtPriceX96ToPairedPrice(doubled, 8, i == 0);
      let error = price.div(BigDecimal.fromString(expected[i])).minus(BigDecimal.fromString("1"));
      if (error.lt(BigDecimal.zero())) error = error.times(BigDecimal.fromString("-1"));
      assert.assertTrue(error.lt(BigDecimal.fromString("0.000000000000000000000000000001")));
    }
    // TickMath ticks -436020/+436020, valid 10B supply and 8-decimal FDV near 11.61.
    // For token0, skipping the intermediate floor would produce 11.61017437 instead.
    const supply = BigInt.fromString("10000000000000000000000000000");
    const token0Price = BigInt.fromString("26995971122832042786");
    const token1Price = BigInt.fromString("232519945543939903636870619599254195761");
    assert.stringEquals(contractInitialFdv(supply, token0Price, 8, true).toString(), "11.61017436");
    assert.stringEquals(contractInitialFdv(supply, token1Price, 8, false).toString(), "11.61017437");
  });
});
