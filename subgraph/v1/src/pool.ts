import { BigInt, log } from "@graphprotocol/graph-ts";
import { ModifyLiquidity, Swap as SwapLog } from "../generated/PoolManager/PoolManager";
import { Launch, LaunchPool, Swap } from "../generated/schema";
import { ONE, ZERO, chainId, ledgerEvent, logId } from "./common";

function magnitude(x: BigInt): BigInt {
  return x.lt(ZERO) ? x.neg() : x;
}

export function handleSwap(e: SwapLog): void {
  const p = e.params;
  const pool = LaunchPool.load(p.id);
  if (pool == null) return;
  const launch = Launch.load(pool.launch);
  if (launch == null) {
    log.critical("Registered pool has no launch {}", [p.id.toHexString()]);
    return;
  }
  const stockIs0 = pool.stock.equals(pool.currency0);
  const stockDelta = stockIs0 ? p.amount0 : p.amount1;
  const memeDelta = stockIs0 ? p.amount1 : p.amount0;
  const buy = stockDelta.lt(ZERO);
  const stockVolume = magnitude(stockDelta);
  const memeVolume = magnitude(memeDelta);
  pool.sqrtPriceX96 = p.sqrtPriceX96;
  pool.activeLiquidity = p.liquidity;
  pool.tick = p.tick;
  pool.stockVolume = pool.stockVolume.plus(stockVolume);
  pool.memeVolume = pool.memeVolume.plus(memeVolume);
  pool.swapCount = pool.swapCount.plus(ONE);
  if (buy) pool.buyCount = pool.buyCount.plus(ONE);
  else if (memeDelta.lt(ZERO)) pool.sellCount = pool.sellCount.plus(ONE);
  pool.save();
  launch.memeVolume = launch.memeVolume.plus(memeVolume);
  launch.save();

  const swap = new Swap(logId(e));
  swap.pool = pool.id;
  swap.sender = p.sender;
  swap.amount0 = p.amount0;
  swap.amount1 = p.amount1;
  swap.stockAmount = stockVolume;
  swap.memeAmount = memeVolume;
  swap.isBuy = buy;
  swap.fee = p.fee;
  swap.sqrtPriceX96 = p.sqrtPriceX96;
  swap.tick = p.tick;
  swap.activeLiquidity = p.liquidity;
  swap.chainId = chainId();
  swap.timestamp = e.block.timestamp;
  swap.blockNumber = e.block.number;
  swap.blockHash = e.block.hash;
  swap.txHash = e.transaction.hash;
  swap.logIndex = e.logIndex;
  swap.save();
}

export function handleModifyLiquidity(e: ModifyLiquidity): void {
  const p = e.params;
  const pool = LaunchPool.load(p.id);
  if (pool == null) return;
  if (p.tickLower <= pool.tick && pool.tick < p.tickUpper) {
    pool.activeLiquidity = pool.activeLiquidity.plus(p.liquidityDelta);
    pool.save();
  }
  const event = ledgerEvent(e, "ModifyLiquidity");
  event.pool = pool.id;
  event.launch = pool.launch;
  event.account = p.sender;
  event.liquidity = p.liquidityDelta;
  event.save();
}
