import { Address, BigDecimal, BigInt } from "@graphprotocol/graph-ts";
import { assert, beforeEach, clearStore, describe, newMockEvent, test } from "matchstick-as/assembly/index";
import { Market } from "../generated/schema";
import { contractInitialFdv } from "../src/common";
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
});

describe("issuance valuation", () => {
  test("matches contract FDV orientation at Q96 price", () => {
    const q96 = BigInt.fromString("79228162514264337593543950336");
    const supply = BigInt.fromString("1000000000000000000000");
    assert.stringEquals(contractInitialFdv(supply, q96, 18, true).toString(), "1000");
    assert.stringEquals(contractInitialFdv(supply, q96, 18, false).toString(), "1000");
  });
});
