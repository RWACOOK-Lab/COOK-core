import { Address, BigInt, Bytes, Entity, Value, ethereum } from "@graphprotocol/graph-ts";
import {
  BuybackExecuted,
  CreatorIncomeClaimed,
  CreatorRewardsAccrued,
  HolderBudgetRedirected,
  HolderDividendsClaimed,
  LpRewardsDonated,
  MarketRegistered,
  PairedIncomeClaimed,
  SwapExecuted,
  TradeFeeAllocated
} from "../generated/CookCore/CookCore";
import {
  Buyback,
  Asset,
  CreatorIncomeClaim,
  FeeAllocation,
  HolderBudgetRedirection,
  HolderDividendClaim,
  IncomeClaim,
  LaunchSettlement,
  LpRewardDonation,
  Market,
  PendingMarket,
  Swap
} from "../generated/schema";
import {
  eventId,
  getOrCreateAsset,
  getOrCreateProtocol,
  loadMarket,
  refreshMarketAccounting,
  refreshMarketConfiguration,
  refreshMarketObservation,
  touchMarket
} from "./common";
import { updateUserSwapSnapshots } from "./snapshots";
import { getOrCreateHolder } from "./holders";
import { matchQuickReceipt } from "./quick-receipt";

export function handleMarketRegistered(event: MarketRegistered): void {
  const pending = new PendingMarket(event.params.poolId);
  pending.token = event.params.token;
  pending.liquidityChangeCount = BigInt.zero();
  pending.save();
  const protocol = getOrCreateProtocol(event);
  protocol.core = event.address;
  protocol.save();
  const asset = getOrCreateAsset(event.params.pairedAsset, event);
  asset.save();
}

export function handleSwapExecuted(event: SwapExecuted): void {
  const market = loadMarket(event.params.token);
  if (market == null) return;
  refreshMarketObservation(market, event);
  touchMarket(market, event);

  const memeAmount = event.params.buyMeme
    ? event.params.amountOut
    : event.params.actualAmountIn;
  const pairedAmount = event.params.buyMeme
    ? event.params.actualAmountIn.minus(event.params.cookFee)
    : event.params.amountOut.plus(event.params.cookFee);

  market.swapCount = market.swapCount.plus(BigInt.fromI32(1));
  market.buyCount = event.params.buyMeme
    ? market.buyCount.plus(BigInt.fromI32(1))
    : market.buyCount;
  market.sellCount = event.params.buyMeme
    ? market.sellCount
    : market.sellCount.plus(BigInt.fromI32(1));
  market.cumulativeMemeVolume = market.cumulativeMemeVolume.plus(memeAmount);
  market.cumulativePairedVolume = market.cumulativePairedVolume.plus(pairedAmount);
  market.save();

  const asset = getOrCreateAsset(Address.fromBytes(market.pairedAsset), event);
  asset.swapCount = asset.swapCount.plus(BigInt.fromI32(1));
  asset.cumulativeVolume = asset.cumulativeVolume.plus(pairedAmount);
  asset.save();

  const protocol = getOrCreateProtocol(event);
  protocol.core = event.address;
  protocol.swapCount = protocol.swapCount.plus(BigInt.fromI32(1));
  protocol.buyCount = event.params.buyMeme
    ? protocol.buyCount.plus(BigInt.fromI32(1))
    : protocol.buyCount;
  protocol.sellCount = event.params.buyMeme
    ? protocol.sellCount
    : protocol.sellCount.plus(BigInt.fromI32(1));
  protocol.save();

  const swap = new Swap(eventId(event));
  swap.market = market.id;
  swap.pairedAsset = market.pairedAsset;
  swap.payer = event.params.payer;
  swap.recipient = event.params.recipient;
  swap.trader = event.params.buyMeme ? event.params.recipient : event.params.payer;
  const quick = matchQuickReceipt(event, event.params.token, market.pairedAsset, event.params.payer);
  if (quick !== null && quick.coreIndex.equals(event.logIndex)) {
    swap.trader = Bytes.fromUint8Array(quick.final.topics[3].slice(12));
    swap.quickTrade = event.transaction.hash.concatI32(quick.final.logIndex.toI32());
  }
  swap.buyMeme = event.params.buyMeme;
  swap.amountIn = event.params.actualAmountIn;
  swap.amountOut = event.params.amountOut;
  swap.memeAmount = memeAmount;
  swap.pairedAmount = pairedAmount;
  swap.cookFee = event.params.cookFee;
  swap.unusedAmountIn = event.params.unusedAmountIn;
  swap.tickAfter = market.currentTick;
  swap.pricePairedPerMemeAfter = market.currentPricePairedPerMeme;
  swap.transactionHash = event.transaction.hash;
  swap.logIndex = event.logIndex;
  swap.blockNumber = event.block.number;
  swap.timestamp = event.block.timestamp;
  swap.save();

  updateUserSwapSnapshots(
    market,
    memeAmount,
    pairedAmount,
    event.params.cookFee,
    event.params.buyMeme,
    event
  );
}

export function handleTradeFeeAllocated(event: TradeFeeAllocated): void {
  const market = loadMarket(event.params.token);
  if (market == null) return;
  market.cumulativeTradeFees = event.params.cumulativeTradeFees;
  refreshMarketAccounting(market, event);
  touchMarket(market, event);
  market.save();

  const asset = getOrCreateAssetFromMarket(market, event);
  asset.cumulativeTradeFees = asset.cumulativeTradeFees.plus(event.params.fee);
  asset.save();
  const protocol = getOrCreateProtocol(event);
  protocol.save();

  const allocation = new FeeAllocation(eventId(event));
  allocation.market = market.id;
  allocation.amount = event.params.fee;
  allocation.cumulativeTradeFees = event.params.cumulativeTradeFees;
  setEventFields(allocation, event);
  allocation.save();
}

export function handleHolderBudgetRedirected(event: HolderBudgetRedirected): void {
  const market = loadMarket(event.params.token);
  if (market == null) return;
  market.cumulativeHolderBudgetRedirected = market.cumulativeHolderBudgetRedirected.plus(
    event.params.amount
  );
  refreshMarketAccounting(market, event);
  touchMarket(market, event);
  market.save();

  const redirection = new HolderBudgetRedirection(eventId(event));
  redirection.market = market.id;
  redirection.amount = event.params.amount;
  setEventFields(redirection, event);
  redirection.save();
}

export function handleHolderDividendsClaimed(event: HolderDividendsClaimed): void {
  const market = loadMarket(event.params.token);
  if (market == null) return;
  market.cumulativeHolderDividendsClaimed = market.cumulativeHolderDividendsClaimed.plus(
    event.params.amount
  );
  refreshMarketAccounting(market, event);
  touchMarket(market, event);
  market.save();

  const asset = getOrCreateAssetFromMarket(market, event);
  asset.cumulativeHolderDividendsClaimed = asset.cumulativeHolderDividendsClaimed.plus(
    event.params.amount
  );
  asset.save();
  const protocol = getOrCreateProtocol(event);
  protocol.save();

  // Static Core handlers may run before a new Token template's same-block Transfer replay.
  const holder = getOrCreateHolder(market, event.params.holder, event);
  holder.cumulativeDividendsClaimed = holder.cumulativeDividendsClaimed.plus(event.params.amount);
  holder.lastUpdatedBlock = event.block.number;
  holder.lastUpdatedTimestamp = event.block.timestamp;
  holder.save();

  const claim = new HolderDividendClaim(eventId(event));
  claim.market = market.id;
  claim.holder = event.params.holder;
  claim.amount = event.params.amount;
  setEventFields(claim, event);
  claim.save();
}

export function handleLpRewardsDonated(event: LpRewardsDonated): void {
  const market = loadMarket(event.params.token);
  if (market == null) return;
  market.cumulativeLpRewardsDonated = market.cumulativeLpRewardsDonated.plus(event.params.amount);
  refreshMarketAccounting(market, event);
  touchMarket(market, event);
  market.save();
  const asset = getOrCreateAssetFromMarket(market, event);
  asset.cumulativeLpRewardsDonated = asset.cumulativeLpRewardsDonated.plus(event.params.amount);
  asset.save();
  const protocol = getOrCreateProtocol(event);
  protocol.save();

  const donation = new LpRewardDonation(eventId(event));
  donation.market = market.id;
  donation.amount = event.params.amount;
  setEventFields(donation, event);
  donation.save();
}

export function handleCreatorRewardsAccrued(event: CreatorRewardsAccrued): void {
  const market = loadMarket(event.params.token);
  if (market == null) return;
  market.cumulativeLaunchRevenue = market.cumulativeLaunchRevenue.plus(event.params.pairedAmount);
  market.cumulativeCreatorMemeRevenue = market.cumulativeCreatorMemeRevenue.plus(
    event.params.memeAmount
  );
  refreshMarketAccounting(market, event);
  touchMarket(market, event);
  market.save();
  const asset = getOrCreateAssetFromMarket(market, event);
  asset.cumulativeLaunchRevenue = asset.cumulativeLaunchRevenue.plus(event.params.pairedAmount);
  asset.save();
  const protocol = getOrCreateProtocol(event);
  protocol.save();

  const settlement = new LaunchSettlement(eventId(event));
  settlement.market = market.id;
  settlement.pairedRevenue = event.params.pairedAmount;
  settlement.memeRevenue = event.params.memeAmount;
  setEventFields(settlement, event);
  settlement.save();
}

export function handleCreatorIncomeClaimed(event: CreatorIncomeClaimed): void {
  const market = loadMarket(event.params.token);
  if (market == null) return;
  market.cumulativeCreatorPairedClaimed = market.cumulativeCreatorPairedClaimed.plus(
    event.params.pairedAmount
  );
  market.cumulativeCreatorMemeClaimed = market.cumulativeCreatorMemeClaimed.plus(
    event.params.memeAmount
  );
  refreshMarketAccounting(market, event);
  touchMarket(market, event);
  market.save();

  const asset = getOrCreateAssetFromMarket(market, event);
  asset.save();
  const protocol = getOrCreateProtocol(event);
  protocol.save();

  const claim = new CreatorIncomeClaim(eventId(event));
  claim.market = market.id;
  claim.creator = event.params.creator;
  claim.pairedAmount = event.params.pairedAmount;
  claim.memeAmount = event.params.memeAmount;
  setEventFields(claim, event);
  claim.save();
}

export function handleBuybackExecuted(event: BuybackExecuted): void {
  const market = loadMarket(event.params.token);
  if (market == null) return;
  market.cumulativeBuybackSpent = market.cumulativeBuybackSpent.plus(event.params.spent);
  market.cumulativeBuybackBurned = market.cumulativeBuybackBurned.plus(event.params.burned);
  refreshMarketAccounting(market, event);
  refreshMarketConfiguration(market, event);
  refreshMarketObservation(market, event);
  touchMarket(market, event);
  market.save();

  const asset = getOrCreateAssetFromMarket(market, event);
  asset.save();

  const buyback = new Buyback(eventId(event));
  buyback.market = market.id;
  buyback.caller = event.params.caller;
  buyback.pairedSpent = event.params.spent;
  buyback.memeBurned = event.params.burned;
  buyback.remainingBudget = event.params.remainingBudget;
  setEventFields(buyback, event);
  buyback.save();
}

export function handlePairedIncomeClaimed(event: PairedIncomeClaimed): void {
  const market = loadMarket(event.params.token);
  if (market == null) return;
  const isPlatform = event.params.purpose == 1;
  const isDev = event.params.purpose == 4;
  if (isPlatform) {
    market.cumulativePlatformIncomeClaimed = market.cumulativePlatformIncomeClaimed.plus(
      event.params.amount
    );
  }
  if (isDev) {
    market.cumulativeDevIncomeClaimed = market.cumulativeDevIncomeClaimed.plus(event.params.amount);
  }
  refreshMarketAccounting(market, event);
  touchMarket(market, event);
  market.save();

  const asset = getOrCreateAssetFromMarket(market, event);
  const protocol = getOrCreateProtocol(event);
  if (isPlatform) {
    asset.cumulativePlatformIncomeClaimed = asset.cumulativePlatformIncomeClaimed.plus(
      event.params.amount
    );
  }
  if (isDev) {
    asset.cumulativeDevIncomeClaimed = asset.cumulativeDevIncomeClaimed.plus(event.params.amount);
  }
  asset.save();
  protocol.save();

  const claim = new IncomeClaim(eventId(event));
  claim.market = market.id;
  claim.beneficiary = event.params.beneficiary;
  claim.purpose = event.params.purpose;
  claim.purposeName = purposeName(event.params.purpose);
  claim.amount = event.params.amount;
  setEventFields(claim, event);
  claim.save();
}

function getOrCreateAssetFromMarket(market: Market, event: ethereum.Event): Asset {
  return getOrCreateAsset(Address.fromBytes(market.pairedAsset), event);
}

function setEventFields(entity: Entity, event: ethereum.Event): void {
  entity.set("transactionHash", Value.fromBytes(event.transaction.hash));
  entity.set("logIndex", Value.fromBigInt(event.logIndex));
  entity.set("blockNumber", Value.fromBigInt(event.block.number));
  entity.set("timestamp", Value.fromBigInt(event.block.timestamp));
}

function purposeName(purpose: i32): string {
  if (purpose == 0) return "LP";
  if (purpose == 1) return "PLATFORM";
  if (purpose == 2) return "HOLDER";
  if (purpose == 3) return "BUYBACK";
  if (purpose == 4) return "DEV";
  return "UNKNOWN";
}
