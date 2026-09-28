import { BigInt, Bytes } from "@graphprotocol/graph-ts";
import { ModifyLiquidity, Swap } from "../generated/PoolManager/PoolManager";
import { LiquidityChange, Market, PendingMarket, Pool, PoolSwap } from "../generated/schema";
import {
  eventId,
  getOrCreateProtocol,
  refreshMarketAccounting,
  refreshMarketObservation,
  sqrtPriceX96ToPairedPrice,
  touchMarket,
  updateMarketFdv
} from "./common";
import { updatePoolSwapSnapshots } from "./snapshots";

export function handlePoolSwap(event: Swap): void {
  const pool = Pool.load(event.params.id);
  if (pool == null) return;
  const market = Market.load(pool.market);
  if (market == null) return;
  const price = sqrtPriceX96ToPairedPrice(
    event.params.sqrtPriceX96,
    market.pairedDecimals,
    market.memeIsToken0
  );

  pool.sqrtPriceX96 = event.params.sqrtPriceX96;
  pool.tick = event.params.tick;
  pool.liquidity = event.params.liquidity;
  pool.swapCount = pool.swapCount.plus(BigInt.fromI32(1));
  pool.lastUpdatedBlock = event.block.number;
  pool.lastUpdatedTimestamp = event.block.timestamp;
  pool.save();

  market.currentSqrtPriceX96 = event.params.sqrtPriceX96;
  market.currentTick = event.params.tick;
  market.currentPricePairedPerMeme = price;
  market.activeLiquidity = event.params.liquidity;
  market.poolSwapCount = market.poolSwapCount.plus(BigInt.fromI32(1));
  market.lastUpdatedBlock = event.block.number;
  market.lastUpdatedTimestamp = event.block.timestamp;
  updateMarketFdv(market);
  market.save();
  const amount0 = event.params.amount0.lt(BigInt.zero())
    ? event.params.amount0.neg()
    : event.params.amount0;
  const amount1 = event.params.amount1.lt(BigInt.zero())
    ? event.params.amount1.neg()
    : event.params.amount1;
  updatePoolSwapSnapshots(
    market,
    market.memeIsToken0 ? amount0 : amount1,
    market.memeIsToken0 ? amount1 : amount0,
    event
  );

  const protocol = getOrCreateProtocol(event);
  protocol.poolManager = event.address;
  protocol.save();

  const swap = new PoolSwap(eventId(event));
  swap.pool = pool.id;
  swap.market = market.id;
  swap.sender = event.params.sender;
  swap.amount0 = event.params.amount0;
  swap.amount1 = event.params.amount1;
  swap.sqrtPriceX96 = event.params.sqrtPriceX96;
  swap.tick = event.params.tick;
  swap.liquidity = event.params.liquidity;
  swap.fee = event.params.fee;
  swap.pricePairedPerMeme = price;
  swap.transactionHash = event.transaction.hash;
  swap.logIndex = event.logIndex;
  swap.blockNumber = event.block.number;
  swap.timestamp = event.block.timestamp;
  swap.save();
}

export function handleModifyLiquidity(event: ModifyLiquidity): void {
  const pool = Pool.load(event.params.id);
  if (pool == null) {
    // Core registers identity before the launch liquidity log, Factory announces the market later.
    const pending = PendingMarket.load(event.params.id);
    if (pending == null) return;
    pending.liquidityChangeCount = pending.liquidityChangeCount.plus(BigInt.fromI32(1));
    pending.save();
    saveLiquidityChange(event, pending.token);
    return;
  }
  const market = Market.load(pool.market);
  if (market == null) return;

  if (event.params.tickLower <= pool.tick && pool.tick < event.params.tickUpper) {
    pool.liquidity = pool.liquidity.plus(event.params.liquidityDelta);
    market.activeLiquidity = pool.liquidity;
  }
  pool.liquidityChangeCount = pool.liquidityChangeCount.plus(BigInt.fromI32(1));
  pool.lastUpdatedBlock = event.block.number;
  pool.lastUpdatedTimestamp = event.block.timestamp;
  pool.save();
  market.liquidityChangeCount = market.liquidityChangeCount.plus(BigInt.fromI32(1));
  market.lastUpdatedBlock = event.block.number;
  market.lastUpdatedTimestamp = event.block.timestamp;
  refreshMarketAccounting(market, event);
  refreshMarketObservation(market, event);
  touchMarket(market, event);
  market.save();

  const protocol = getOrCreateProtocol(event);
  protocol.poolManager = event.address;
  protocol.save();

  saveLiquidityChange(event, market.id);
}

function saveLiquidityChange(event: ModifyLiquidity, token: Bytes): void {
  const change = new LiquidityChange(eventId(event));
  change.pool = event.params.id;
  change.market = token;
  change.sender = event.params.sender;
  change.tickLower = event.params.tickLower;
  change.tickUpper = event.params.tickUpper;
  change.liquidityDelta = event.params.liquidityDelta;
  change.salt = event.params.salt;
  change.transactionHash = event.transaction.hash;
  change.logIndex = event.logIndex;
  change.blockNumber = event.block.number;
  change.timestamp = event.block.timestamp;
  change.save();
}
