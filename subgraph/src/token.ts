import { BigInt } from "@graphprotocol/graph-ts";
import { Transfer } from "../generated/templates/CookToken/CookToken";
import { Market, TokenTransfer } from "../generated/schema";
import {
  eventId,
  getOrCreateProtocol,
  refreshMarketAccounting,
  updateMarketFdv
} from "./common";
import { ZERO_ADDRESS, ZERO_BI } from "./constants";
import { getOrCreateHolder } from "./holders";

export function handleTransfer(event: Transfer): void {
  const market = Market.load(event.address);
  if (market == null) return;
  const transfer = new TokenTransfer(eventId(event));
  transfer.market = market.id;
  transfer.from = event.params.from;
  transfer.to = event.params.to;
  transfer.amount = event.params.amount;
  transfer.transactionHash = event.transaction.hash;
  transfer.logIndex = event.logIndex;
  transfer.blockNumber = event.block.number;
  transfer.timestamp = event.block.timestamp;
  transfer.save();

  // Dynamic sources replay their entire creation block, including the mint, seed and tail burn.
  // Those balances/supply are already seeded by MarketCreated; keep raw history without recounting.
  if (event.block.number.equals(market.createdAtBlock)
    && event.logIndex.le(market.createdLogIndex)) return;

  if (event.params.from.equals(event.params.to) && !event.params.from.equals(ZERO_ADDRESS)) {
    const holder = getOrCreateHolder(market, event.params.from, event);
    const hadBalance = holder.balance.gt(ZERO_BI);
    holder.transferCount = holder.transferCount.plus(BigInt.fromI32(1));
    holder.cumulativeReceived = holder.cumulativeReceived.plus(event.params.amount);
    holder.cumulativeSent = holder.cumulativeSent.plus(event.params.amount);
    holder.lastUpdatedBlock = event.block.number;
    holder.lastUpdatedTimestamp = event.block.timestamp;
    syncHolderCount(market, hadBalance, holder.balance.gt(ZERO_BI), holder.isExcluded, event);
    holder.save();
  } else {
    if (!event.params.from.equals(ZERO_ADDRESS)) {
      const sender = getOrCreateHolder(market, event.params.from, event);
      const hadBalance = sender.balance.gt(ZERO_BI);
      assert(sender.balance.ge(event.params.amount), "Transfer history has a balance gap");
      sender.balance = sender.balance.minus(event.params.amount);
      if (!sender.isExcluded) market.eligibleSupply = market.eligibleSupply.minus(event.params.amount);
      sender.transferCount = sender.transferCount.plus(BigInt.fromI32(1));
      sender.cumulativeSent = sender.cumulativeSent.plus(event.params.amount);
      sender.lastUpdatedBlock = event.block.number;
      sender.lastUpdatedTimestamp = event.block.timestamp;
      syncHolderCount(market, hadBalance, sender.balance.gt(ZERO_BI), sender.isExcluded, event);
      sender.save();
    }

    if (!event.params.to.equals(ZERO_ADDRESS)) {
      const recipient = getOrCreateHolder(market, event.params.to, event);
      const hadBalance = recipient.balance.gt(ZERO_BI);
      recipient.balance = recipient.balance.plus(event.params.amount);
      if (!recipient.isExcluded) market.eligibleSupply = market.eligibleSupply.plus(event.params.amount);
      recipient.transferCount = recipient.transferCount.plus(BigInt.fromI32(1));
      recipient.cumulativeReceived = recipient.cumulativeReceived.plus(event.params.amount);
      recipient.lastUpdatedBlock = event.block.number;
      recipient.lastUpdatedTimestamp = event.block.timestamp;
      syncHolderCount(
        market,
        hadBalance,
        recipient.balance.gt(ZERO_BI),
        recipient.isExcluded,
        event
      );
      recipient.save();
    }
  }

  if (event.params.to.equals(ZERO_ADDRESS)) {
    market.totalSupply = market.totalSupply.minus(event.params.amount);
    market.cumulativeBurned = market.cumulativeBurned.plus(event.params.amount);
  }
  // Even a self/zero transfer can advance holder streams without a Core event.
  refreshMarketAccounting(market, event);
  market.lastUpdatedBlock = event.block.number;
  market.lastUpdatedTimestamp = event.block.timestamp;
  updateMarketFdv(market);
  market.save();
}

export function holderCountDelta(
  hadBalance: boolean,
  hasBalance: boolean,
  isExcluded: boolean
): i32 {
  if (isExcluded || hadBalance == hasBalance) return 0;
  return hasBalance ? 1 : -1;
}

function syncHolderCount(
  market: Market,
  hadBalance: boolean,
  hasBalance: boolean,
  isExcluded: boolean,
  event: Transfer
): void {
  const delta = holderCountDelta(hadBalance, hasBalance, isExcluded);
  if (delta == 0) return;
  const protocol = getOrCreateProtocol(event);
  if (delta > 0) {
    market.holderCount = market.holderCount.plus(BigInt.fromI32(1));
    protocol.holderCount = protocol.holderCount.plus(BigInt.fromI32(1));
  } else {
    market.holderCount = market.holderCount.minus(BigInt.fromI32(1));
    protocol.holderCount = protocol.holderCount.minus(BigInt.fromI32(1));
  }
  protocol.save();
}
