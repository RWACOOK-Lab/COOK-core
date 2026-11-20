import { BigInt, Bytes, Value, ethereum, log } from "@graphprotocol/graph-ts";
import {
  BuybackExecuted, BuybackSkipped, CompoundExecuted, CompoundSkipped, DividendClaimed,
  EmptyEpochRolled, FeesHarvested, RevenueAllocated, RevenueClaimed, RewardBudgetFunded
} from "../generated/Vault/CookV1Vault";
import { AssetLedger, DevLedger, FeeLedger, Launch, LaunchPool, RewardEpoch } from "../generated/schema";
import { ONE, ZERO, ZERO_ADDRESS, ledgerEvent } from "./common";

function poolAt(id: Bytes): LaunchPool {
  const pool = LaunchPool.load(id);
  if (pool == null) log.critical("Vault event for missing registered pool {}", [id.toHexString()]);
  return pool!;
}

function fee(pool: LaunchPool, asset: Bytes): FeeLedger {
  const key = pool.id.concat(asset);
  let ledger = FeeLedger.load(key);
  if (ledger == null) {
    ledger = new FeeLedger(key);
    ledger.pool = pool.id;
    ledger.asset = asset;
    ledger.received = ZERO;
    ledger.allocated = [ZERO, ZERO, ZERO, ZERO, ZERO, ZERO];
    ledger.rounding = ZERO;
    ledger.lpAvailable = ZERO;
    ledger.buybackAvailable = ZERO;
    ledger.compounded = ZERO;
    ledger.buybackSpent = ZERO;
  }
  return ledger;
}

function assetAt(asset: Bytes): AssetLedger {
  let ledger = AssetLedger.load(asset);
  if (ledger == null) {
    ledger = new AssetLedger(asset);
    ledger.liability = ZERO;
    ledger.platformAvailable = ZERO;
    ledger.platformPaid = ZERO;
  }
  return ledger;
}

function devAt(meme: Bytes, asset: Bytes): DevLedger {
  const id = meme.concat(asset);
  let ledger = DevLedger.load(id);
  if (ledger == null) {
    const launch = Launch.load(meme);
    if (launch == null) log.critical("Missing launch for Dev ledger {}", [meme.toHexString()]);
    ledger = new DevLedger(id);
    ledger.launch = meme;
    ledger.asset = asset;
    ledger.dev = launch!.dev;
    ledger.available = ZERO;
    ledger.paid = ZERO;
  }
  return ledger;
}

function epochAt(meme: Bytes, asset: Bytes, day: BigInt): RewardEpoch {
  const id = meme.concat(asset).concat(Bytes.fromUTF8(day.toString()));
  let epoch = RewardEpoch.load(id);
  if (epoch == null) {
    epoch = new RewardEpoch(id);
    epoch.launch = meme;
    epoch.asset = asset;
    epoch.epoch = day;
    epoch.budget = ZERO;
    epoch.paid = ZERO;
    epoch.rolled = false;
  }
  return epoch;
}

export function handleHarvest(e: FeesHarvested): void {
  const p = e.params;
  const pool = poolAt(p.poolId);
  const ledger0 = fee(pool, pool.currency0);
  const ledger1 = fee(pool, pool.currency1);
  ledger0.received = ledger0.received.plus(p.amount0);
  ledger1.received = ledger1.received.plus(p.amount1);
  ledger0.save();
  ledger1.save();
  const backing0 = assetAt(pool.currency0);
  const backing1 = assetAt(pool.currency1);
  backing0.liability = backing0.liability.plus(p.amount0);
  backing1.liability = backing1.liability.plus(p.amount1);
  backing0.save();
  backing1.save();
  const event = ledgerEvent(e, "FeesHarvested");
  event.pool = pool.id;
  event.launch = pool.launch;
  event.amount0 = p.amount0;
  event.amount1 = p.amount1;
  event.save();
}

export function handleAllocated(e: RevenueAllocated): void {
  const p = e.params;
  const pool = poolAt(p.poolId);
  const ledger = fee(pool, p.asset);
  const total = ledger.allocated;
  const delta = p.allocated;
  for (let i = 0; i < 6; ++i) total[i] = total[i].plus(delta[i]);
  ledger.allocated = total;
  ledger.rounding = p.rounding;
  ledger.lpAvailable = ledger.lpAvailable.plus(delta[1]);
  ledger.buybackAvailable = ledger.buybackAvailable.plus(delta[3]);
  ledger.save();

  const backing = assetAt(p.asset);
  backing.platformAvailable = backing.platformAvailable.plus(delta[0]);
  backing.liability = backing.liability.minus(delta[5]);
  backing.save();
  const dev = devAt(pool.launch, p.asset);
  dev.available = dev.available.plus(delta[4]);
  dev.save();

  const event = ledgerEvent(e, "RevenueAllocated");
  event.pool = pool.id;
  event.launch = pool.launch;
  event.asset = p.asset;
  event.allocated = delta;
  event.remainder = p.rounding;
  event.save();
}

export function handleRewardFunded(e: RewardBudgetFunded): void {
  const p = e.params;
  const epoch = epochAt(p.meme, p.asset, p.epoch);
  epoch.budget = epoch.budget.plus(p.amount);
  epoch.save();
  const event = ledgerEvent(e, "RewardBudgetFunded");
  event.pool = p.poolId;
  event.launch = p.meme;
  event.asset = p.asset;
  event.epoch = p.epoch;
  event.amount = p.amount;
  event.save();
}

export function handleRevenueClaimed(e: RevenueClaimed): void {
  const p = e.params;
  const backing = assetAt(p.asset);
  backing.liability = backing.liability.minus(p.amount);
  const event = ledgerEvent(e, "RevenueClaimed");
  if (p.meme.equals(ZERO_ADDRESS)) {
    backing.platformAvailable = backing.platformAvailable.minus(p.amount);
    backing.platformPaid = backing.platformPaid.plus(p.amount);
  } else {
    const dev = devAt(p.meme, p.asset);
    dev.available = dev.available.minus(p.amount);
    dev.paid = dev.paid.plus(p.amount);
    dev.save();
    event.launch = p.meme;
  }
  backing.save();
  event.asset = p.asset;
  event.account = p.recipient;
  event.amount = p.amount;
  event.save();
}

export function handleDividendClaimed(e: DividendClaimed): void {
  const p = e.params;
  const epoch = epochAt(p.meme, p.asset, p.epoch);
  epoch.paid = epoch.paid.plus(p.amount);
  epoch.save();
  const backing = assetAt(p.asset);
  backing.liability = backing.liability.minus(p.amount);
  backing.save();
  const event = ledgerEvent(e, "DividendClaimed");
  event.launch = p.meme;
  event.asset = p.asset;
  event.account = p.holder;
  event.epoch = p.epoch;
  event.amount = p.amount;
  event.save();
}

export function handleEmptyRolled(e: EmptyEpochRolled): void {
  const p = e.params;
  const source = epochAt(p.meme, p.asset, p.fromEpoch);
  source.budget = source.budget.minus(p.amount);
  source.rolled = true;
  source.save();
  const target = epochAt(p.meme, p.asset, p.toEpoch);
  target.budget = target.budget.plus(p.amount);
  target.save();
  const event = ledgerEvent(e, "EmptyEpochRolled");
  event.launch = p.meme;
  event.asset = p.asset;
  event.epoch = p.fromEpoch;
  event.targetEpoch = p.toEpoch;
  event.amount = p.amount;
  event.save();
}

function deductLp(pool: LaunchPool, asset: Bytes, amount: BigInt): void {
  const feeLedger = fee(pool, asset);
  feeLedger.lpAvailable = feeLedger.lpAvailable.minus(amount);
  feeLedger.compounded = feeLedger.compounded.plus(amount);
  feeLedger.save();
  const assetLedger = assetAt(asset);
  assetLedger.liability = assetLedger.liability.minus(amount);
  assetLedger.save();
}

export function handleCompound(e: CompoundExecuted): void {
  const p = e.params;
  const pool = poolAt(p.poolId);
  pool.positionLiquidity = p.liquidity;
  pool.compoundNonce = p.nonce.plus(ONE);
  pool.save();
  deductLp(pool, pool.currency0, p.amount0);
  deductLp(pool, pool.currency1, p.amount1);
  const event = ledgerEvent(e, "CompoundExecuted");
  event.pool = pool.id;
  event.launch = pool.launch;
  event.amount0 = p.amount0;
  event.amount1 = p.amount1;
  event.liquidity = p.addedLiquidity;
  event.tokenId = p.tokenId;
  event.nonce = p.nonce;
  event.save();
}

export function handleBuyback(e: BuybackExecuted): void {
  const p = e.params;
  const pool = poolAt(p.poolId);
  pool.buybackNonce = p.nonce.plus(ONE);
  pool.lastBuyback = p.timestamp;
  pool.save();
  const feeLedger = fee(pool, pool.stock);
  feeLedger.buybackAvailable = feeLedger.buybackAvailable.minus(p.amountIn);
  feeLedger.buybackSpent = feeLedger.buybackSpent.plus(p.amountIn);
  feeLedger.save();
  const stock = assetAt(pool.stock);
  stock.liability = stock.liability.minus(p.amountIn);
  stock.save();
  const event = ledgerEvent(e, "BuybackExecuted");
  event.pool = pool.id;
  event.launch = pool.launch;
  event.asset = pool.stock;
  event.amount0 = p.amountIn;
  event.amount1 = p.burned;
  event.nonce = p.nonce;
  event.save();
}

function skip(e: ethereum.Event, kind: string, poolId: Bytes, reason: i32): void {
  const pool = poolAt(poolId);
  const event = ledgerEvent(e, kind);
  event.pool = pool.id;
  event.launch = pool.launch;
  event.set("reason", Value.fromI32(reason));
  event.save();
}

export function handleCompoundSkipped(e: CompoundSkipped): void {
  skip(e, "CompoundSkipped", e.params.poolId, e.params.reason);
}

export function handleBuybackSkipped(e: BuybackSkipped): void {
  skip(e, "BuybackSkipped", e.params.poolId, e.params.reason);
}
