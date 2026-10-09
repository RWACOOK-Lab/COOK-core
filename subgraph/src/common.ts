import {
  Address,
  BigDecimal,
  BigInt,
  Bytes,
  ethereum
} from "@graphprotocol/graph-ts";
import { Asset, Market, Protocol } from "../generated/schema";
import { ERC20 } from "../generated/CookFactory/ERC20";
import { CookCore } from "../generated/CookFactory/CookCore";
import { ONE_BD, PROTOCOL_ID, ZERO_ADDRESS, ZERO_BI } from "./constants";

export function eventId(event: ethereum.Event): Bytes {
  return event.transaction.hash.concatI32(event.logIndex.toI32());
}

export function getOrCreateProtocolAt(block: ethereum.Block): Protocol {
  let protocol = Protocol.load(PROTOCOL_ID);
  if (protocol == null) {
    protocol = new Protocol(PROTOCOL_ID);
    protocol.factory = ZERO_ADDRESS;
    protocol.core = ZERO_ADDRESS;
    protocol.assetRegistry = ZERO_ADDRESS;
    protocol.poolManager = ZERO_ADDRESS;
    protocol.swapExecutor = ZERO_ADDRESS;
    protocol.issuanceFeeRecipient = ZERO_ADDRESS;
    protocol.tradeFeeRecipient = ZERO_ADDRESS;
    protocol.nativeIssuanceFee = ZERO_BI;
    protocol.nativeIssuanceFeesAccrued = ZERO_BI;
    protocol.marketCount = ZERO_BI;
    protocol.registeredAssetCount = ZERO_BI;
    protocol.swapCount = ZERO_BI;
    protocol.buyCount = ZERO_BI;
    protocol.sellCount = ZERO_BI;
    protocol.holderCount = ZERO_BI;
    protocol.cumulativeIssuanceFeesClaimed = ZERO_BI;
  }
  protocol.lastUpdatedBlock = block.number;
  protocol.lastUpdatedTimestamp = block.timestamp;
  return protocol;
}

export function getOrCreateProtocol(event: ethereum.Event): Protocol {
  return getOrCreateProtocolAt(event.block);
}

export function getOrCreateAsset(address: Address, event: ethereum.Event): Asset {
  let asset = Asset.load(address);
  if (asset == null) {
    asset = new Asset(address);
    asset.name = "Unknown asset";
    asset.symbol = "UNKNOWN";
    asset.decimals = 18;
    asset.decimalsResolved = false;
    asset.metadataResolved = false;
    asset.registered = false;
    asset.registrationCount = ZERO_BI;
    asset.unregistrationCount = ZERO_BI;
    asset.marketCount = ZERO_BI;
    asset.swapCount = ZERO_BI;
    asset.cumulativeVolume = ZERO_BI;
    asset.cumulativeTradeFees = ZERO_BI;
    asset.cumulativeLaunchRevenue = ZERO_BI;
    asset.cumulativeLpRewardsDonated = ZERO_BI;
    asset.cumulativeHolderDividendsClaimed = ZERO_BI;
    asset.cumulativeDevIncomeClaimed = ZERO_BI;
    asset.cumulativePlatformIncomeClaimed = ZERO_BI;
    asset.currentLiability = ZERO_BI;
    refreshAssetMetadata(asset, address);
  } else if (!asset.metadataResolved) {
    refreshAssetMetadata(asset, address);
  }
  asset.lastUpdatedBlock = event.block.number;
  asset.lastUpdatedTimestamp = event.block.timestamp;
  const protocol = Protocol.load(PROTOCOL_ID);
  if (protocol != null) {
    const coreAddress = Address.fromBytes(protocol.core);
    if (!coreAddress.equals(ZERO_ADDRESS)) {
      const liability = CookCore.bind(coreAddress).try_pairedAssetLiability(address);
      if (!liability.reverted) asset.currentLiability = liability.value;
    }
  }
  return asset;
}

export function refreshAssetMetadata(asset: Asset, address: Address): void {
  const token = ERC20.bind(address);
  const name = token.try_name();
  const symbol = token.try_symbol();
  const decimals = token.try_decimals();
  if (!name.reverted) asset.name = name.value;
  if (!symbol.reverted) asset.symbol = symbol.value;
  if (!decimals.reverted) {
    asset.decimals = decimals.value;
    asset.decimalsResolved = true;
  }
  asset.metadataResolved = !name.reverted && !symbol.reverted && !decimals.reverted;
}

export function decimalExponent(exponent: i32): BigDecimal {
  let result = ONE_BD;
  const ten = BigDecimal.fromString("10");
  let remaining = exponent < 0 ? -exponent : exponent;
  while (remaining > 0) {
    result = result.times(ten);
    remaining -= 1;
  }
  return exponent < 0 ? ONE_BD.div(result) : result;
}

export function sqrtPriceX96ToPairedPrice(
  sqrtPriceX96: BigInt,
  pairedDecimals: i32,
  memeIsToken0: boolean
): BigDecimal {
  const ratio = sqrtPriceX96
    .times(sqrtPriceX96)
    .toBigDecimal()
    .div(BigInt.fromI32(2).pow(192).toBigDecimal());
  const oriented = memeIsToken0 ? ratio : ONE_BD.div(ratio);
  return oriented.times(decimalExponent(18 - pairedDecimals));
}

export function contractInitialFdv(
  initialSupply: BigInt,
  sqrtPriceX96: BigInt,
  pairedDecimals: i32,
  memeIsToken0: boolean
): BigDecimal {
  const q96 = BigInt.fromI32(2).pow(96);
  const priceX96 = sqrtPriceX96.times(sqrtPriceX96).div(q96);
  const rawFdv = memeIsToken0
    ? initialSupply.times(priceX96).div(q96)
    : initialSupply.times(q96).div(priceX96);
  return rawFdv.toBigDecimal().div(decimalExponent(pairedDecimals));
}

export function updateMarketFdv(market: Market): void {
  market.currentFdvPaired = market.currentPricePairedPerMeme
    .times(market.totalSupply.toBigDecimal())
    .div(decimalExponent(18));
}

export function refreshMarketConfiguration(market: Market, event: ethereum.Event): void {
  const coreAddress = getOrCreateProtocol(event).core;
  if (!Address.fromBytes(coreAddress).equals(ZERO_ADDRESS)) {
    const core = CookCore.bind(Address.fromBytes(coreAddress));
    const marketCall = core.try_market(Address.fromBytes(market.id));
    if (!marketCall.reverted) {
      const state = marketCall.value;
      market.creator = state.creator;
      market.devRecipient = state.devRecipient;
      market.poolId = state.poolId;
      market.tradeFeeBps = state.tradeFeeBps;
      market.holderWeight = state.holderWeight;
      market.buybackWeight = state.buybackWeight;
      market.devWeight = state.devWeight;
      market.lastSuccessfulBuyback = state.lastSuccessfulBuyback;
      market.buybackIncomeCheckpoint = state.buybackIncomeCheckpoint;
      market.buybackIncomeRefreshMinimum = state.buybackIncomeRefreshMinimum;
      market.consecutiveBuybacks = state.consecutiveBuybacks;
      market.memeIsToken0 = state.memeIsToken0;
    }
  }
}

export function refreshMarketAccounting(market: Market, event: ethereum.Event): void {
  const coreAddress = getOrCreateProtocol(event).core;
  if (!Address.fromBytes(coreAddress).equals(ZERO_ADDRESS)) {
    const core = CookCore.bind(Address.fromBytes(coreAddress));
    const accounting = core.try_accounting(Address.fromBytes(market.id));
    if (!accounting.reverted) {
      const state = accounting.value;
      market.holderCollecting = state.holderCollecting;
      market.holderReleasing = state.holderReleasing;
      market.holderRescheduleReserve = state.holderRescheduleReserve;
      market.buybackBudget = state.buybackBudget;
      market.devClaimable = state.devClaimable;
      market.platformClaimable = state.platformClaimable;
      market.tradeSplitReserve = state.tradeSplitReserve;
    }
    const creatorRewards = core.try_creatorClaimable(Address.fromBytes(market.id));
    if (!creatorRewards.reverted) {
      market.creatorPairedClaimable = creatorRewards.value.value0;
      market.creatorMemeClaimable = creatorRewards.value.value1;
    }
  }
}

export function refreshMarketObservation(market: Market, event: ethereum.Event): void {
  const coreAddress = getOrCreateProtocol(event).core;
  if (!Address.fromBytes(coreAddress).equals(ZERO_ADDRESS)) {
    const core = CookCore.bind(Address.fromBytes(coreAddress));
    const observation = core.try_observation(Address.fromBytes(market.id));
    if (!observation.reverted) {
      const state = observation.value;
      market.observationCount = state.count;
      market.observationIndex = state.index;
      market.observationValidSince = state.validSince;
      market.observationLatestTimestamp = state.latestTimestamp;
      market.observationTickCumulative = state.tickCumulative;
      market.observationTickAfter = state.tickAfter;
      market.observationActiveAfter = state.activeAfter;
    }
  }
}

export function touchMarket(market: Market, event: ethereum.Event): void {
  market.lastUpdatedBlock = event.block.number;
  market.lastUpdatedTimestamp = event.block.timestamp;
}

export function refreshMarketState(market: Market, event: ethereum.Event): void {
  refreshMarketConfiguration(market, event);
  refreshMarketAccounting(market, event);
  refreshMarketObservation(market, event);
  updateMarketFdv(market);
  touchMarket(market, event);
}

export function loadMarket(token: Address): Market | null {
  return Market.load(token);
}

export function minDecimal(a: BigDecimal, b: BigDecimal): BigDecimal {
  return a.lt(b) ? a : b;
}

export function maxDecimal(a: BigDecimal, b: BigDecimal): BigDecimal {
  return a.gt(b) ? a : b;
}

export function minI32(a: i32, b: i32): i32 {
  return a < b ? a : b;
}

export function maxI32(a: i32, b: i32): i32 {
  return a > b ? a : b;
}
