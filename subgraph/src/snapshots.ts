import { BigInt, ethereum } from "@graphprotocol/graph-ts";
import { Market, MarketDayData, MarketHourData } from "../generated/schema";
import { DAY_SECONDS, HOUR_SECONDS, ZERO_BI } from "./constants";
import { maxDecimal, maxI32, minDecimal, minI32 } from "./common";

function getOrCreateDay(market: Market, event: ethereum.Event): MarketDayData {
  const period = event.block.timestamp.div(BigInt.fromI32(DAY_SECONDS));
  const id = market.id.toHexString() + "-" + period.toString();
  let data = MarketDayData.load(id);
  if (data == null) {
    data = new MarketDayData(id);
    data.market = market.id;
    data.date = period.times(BigInt.fromI32(DAY_SECONDS));
    data.swapCount = ZERO_BI;
    data.poolSwapCount = ZERO_BI;
    data.buyCount = ZERO_BI;
    data.sellCount = ZERO_BI;
    data.memeVolume = ZERO_BI;
    data.pairedVolume = ZERO_BI;
    data.poolMemeVolume = ZERO_BI;
    data.poolPairedVolume = ZERO_BI;
    data.tradeFees = ZERO_BI;
    data.open = market.currentPricePairedPerMeme;
    data.high = market.currentPricePairedPerMeme;
    data.low = market.currentPricePairedPerMeme;
    data.close = market.currentPricePairedPerMeme;
    data.openTick = market.currentTick;
    data.maxTick = market.currentTick;
    data.minTick = market.currentTick;
    data.closeTick = market.currentTick;
    data.firstBlock = event.block.number;
  }
  return data;
}

function getOrCreateHour(market: Market, event: ethereum.Event): MarketHourData {
  const period = event.block.timestamp.div(BigInt.fromI32(HOUR_SECONDS));
  const id = market.id.toHexString() + "-" + period.toString();
  let data = MarketHourData.load(id);
  if (data == null) {
    data = new MarketHourData(id);
    data.market = market.id;
    data.periodStartUnix = period.times(BigInt.fromI32(HOUR_SECONDS));
    data.swapCount = ZERO_BI;
    data.poolSwapCount = ZERO_BI;
    data.buyCount = ZERO_BI;
    data.sellCount = ZERO_BI;
    data.memeVolume = ZERO_BI;
    data.pairedVolume = ZERO_BI;
    data.poolMemeVolume = ZERO_BI;
    data.poolPairedVolume = ZERO_BI;
    data.tradeFees = ZERO_BI;
    data.open = market.currentPricePairedPerMeme;
    data.high = market.currentPricePairedPerMeme;
    data.low = market.currentPricePairedPerMeme;
    data.close = market.currentPricePairedPerMeme;
    data.openTick = market.currentTick;
    data.maxTick = market.currentTick;
    data.minTick = market.currentTick;
    data.closeTick = market.currentTick;
    data.firstBlock = event.block.number;
  }
  return data;
}

export function updatePoolSwapSnapshots(
  market: Market,
  memeAmount: BigInt,
  pairedAmount: BigInt,
  event: ethereum.Event
): void {
  const day = getOrCreateDay(market, event);
  day.poolSwapCount = day.poolSwapCount.plus(BigInt.fromI32(1));
  day.poolMemeVolume = day.poolMemeVolume.plus(memeAmount);
  day.poolPairedVolume = day.poolPairedVolume.plus(pairedAmount);
  day.high = maxDecimal(day.high, market.currentPricePairedPerMeme);
  day.low = minDecimal(day.low, market.currentPricePairedPerMeme);
  day.close = market.currentPricePairedPerMeme;
  day.maxTick = maxI32(day.maxTick, market.currentTick);
  day.minTick = minI32(day.minTick, market.currentTick);
  day.closeTick = market.currentTick;
  day.lastBlock = event.block.number;
  day.save();

  const hour = getOrCreateHour(market, event);
  hour.poolSwapCount = hour.poolSwapCount.plus(BigInt.fromI32(1));
  hour.poolMemeVolume = hour.poolMemeVolume.plus(memeAmount);
  hour.poolPairedVolume = hour.poolPairedVolume.plus(pairedAmount);
  hour.high = maxDecimal(hour.high, market.currentPricePairedPerMeme);
  hour.low = minDecimal(hour.low, market.currentPricePairedPerMeme);
  hour.close = market.currentPricePairedPerMeme;
  hour.maxTick = maxI32(hour.maxTick, market.currentTick);
  hour.minTick = minI32(hour.minTick, market.currentTick);
  hour.closeTick = market.currentTick;
  hour.lastBlock = event.block.number;
  hour.save();
}

export function updateUserSwapSnapshots(
  market: Market,
  memeAmount: BigInt,
  pairedAmount: BigInt,
  fee: BigInt,
  buyMeme: boolean,
  event: ethereum.Event
): void {
  const day = getOrCreateDay(market, event);
  day.swapCount = day.swapCount.plus(BigInt.fromI32(1));
  day.buyCount = buyMeme ? day.buyCount.plus(BigInt.fromI32(1)) : day.buyCount;
  day.sellCount = buyMeme ? day.sellCount : day.sellCount.plus(BigInt.fromI32(1));
  day.memeVolume = day.memeVolume.plus(memeAmount);
  day.pairedVolume = day.pairedVolume.plus(pairedAmount);
  day.tradeFees = day.tradeFees.plus(fee);
  day.lastBlock = event.block.number;
  day.save();

  const hour = getOrCreateHour(market, event);
  hour.swapCount = hour.swapCount.plus(BigInt.fromI32(1));
  hour.buyCount = buyMeme ? hour.buyCount.plus(BigInt.fromI32(1)) : hour.buyCount;
  hour.sellCount = buyMeme ? hour.sellCount : hour.sellCount.plus(BigInt.fromI32(1));
  hour.memeVolume = hour.memeVolume.plus(memeAmount);
  hour.pairedVolume = hour.pairedVolume.plus(pairedAmount);
  hour.tradeFees = hour.tradeFees.plus(fee);
  hour.lastBlock = event.block.number;
  hour.save();
}
