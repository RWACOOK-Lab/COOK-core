import { Address, BigInt, dataSource, ethereum, store } from "@graphprotocol/graph-ts";
import {
  MarketCreated,
  IssuanceFeesClaimed,
  IssuanceFeeRecipientChanged,
  TradeFeeRecipientChanged,
  CookFactory
} from "../generated/CookFactory/CookFactory";
import { CookCore } from "../generated/CookFactory/CookCore";
import { CookToken as CookTokenContract } from "../generated/CookFactory/CookToken";
import { ERC20 } from "../generated/CookFactory/ERC20";
import { CookToken as CookTokenTemplate } from "../generated/templates";
import { FeeRecipientChange, Market, IssuanceFeeClaim, PendingMarket, Pool, Protocol } from "../generated/schema";
import {
  contractInitialFdv,
  decimalExponent,
  eventId,
  getOrCreateAsset,
  getOrCreateProtocol,
  getOrCreateProtocolAt,
  refreshMarketState,
  sqrtPriceX96ToPairedPrice
} from "./common";
import { ZERO_BI } from "./constants";
import { getOrCreateHolder } from "./holders";

export function handleMarketCreated(event: MarketCreated): void {
  const pending = PendingMarket.load(event.params.poolId);
  assert(pending != null, "Missing MarketRegistered: check Core startBlock and address");
  const initialChanges = pending!.liquidityChangeCount;
  const protocol = getOrCreateProtocol(event);
  refreshProtocolConfig(protocol, event.address);
  protocol.save();
  const core = CookCore.bind(Address.fromBytes(protocol.core));
  // Mandatory identity/configuration calls: failing must stop indexing, not fabricate a market.
  const configuration = core.market(event.params.token);
  const launch = core.launchPosition(event.params.token);
  const pairedDecimals = ERC20.bind(event.params.pairedAsset).decimals();
  assert(pairedDecimals == 6 || pairedDecimals == 8 || pairedDecimals == 18, "Unsupported paired decimals");
  const asset = getOrCreateAsset(event.params.pairedAsset, event);
  asset.marketCount = asset.marketCount.plus(BigInt.fromI32(1));
  asset.save();

  const token = CookTokenContract.bind(event.params.token);
  const name = token.try_name();
  const symbol = token.try_symbol();
  const decimals = token.try_decimals();

  const market = new Market(event.params.token);
  market.poolId = event.params.poolId;
  market.pool = event.params.poolId;
  market.pairedAsset = event.params.pairedAsset;
  market.pairedDecimals = pairedDecimals;
  market.creator = event.params.creator;
  market.devRecipient = event.params.devRecipient;
  market.name = name.reverted ? "Unknown COOK token" : name.value;
  market.symbol = symbol.reverted ? "UNKNOWN" : symbol.value;
  market.decimals = decimals.reverted ? 18 : decimals.value;
  market.initialSupply = event.params.initialSupply;
  // Seed at the MarketCreated log boundary; later Transfer replay advances this state.
  market.totalSupply = event.params.initialSupply.minus(event.params.burnedTail);
  market.eligibleSupply = ZERO_BI;
  market.burnedTail = event.params.burnedTail;
  market.pooledMeme = event.params.initialSupply.minus(event.params.burnedTail);
  market.cumulativeBurned = event.params.burnedTail;
  market.cumulativeCreatorMemeRevenue = ZERO_BI;
  market.initialSqrtPriceX96 = event.params.initialSqrtPriceX96;
  market.initialTick = event.params.initialTick;
  market.currentTick = event.params.initialTick;
  market.currentSqrtPriceX96 = event.params.initialSqrtPriceX96;
  market.activeLiquidity = launch.getTickLower() <= event.params.initialTick
    && event.params.initialTick < launch.getTickUpper() ? event.params.liquidity : ZERO_BI;
  market.launchLiquidity = event.params.liquidity;
  market.launchTickLower = launch.getTickLower();
  market.launchTickUpper = launch.getTickUpper();
  market.launchPositionSalt = launch.getSalt();
  market.launchInitialized = launch.getInitialized();
  market.tradeFeeBps = configuration.tradeFeeBps;
  market.holderWeight = configuration.holderWeight;
  market.buybackWeight = configuration.buybackWeight;
  market.devWeight = configuration.devWeight;
  market.memeIsToken0 = configuration.memeIsToken0;
  market.initialPricePairedPerMeme = sqrtPriceX96ToPairedPrice(
    event.params.initialSqrtPriceX96,
    pairedDecimals,
    market.memeIsToken0
  );
  market.currentPricePairedPerMeme = market.initialPricePairedPerMeme;
  market.actualInitialFdvPaired = contractInitialFdv(
    market.initialSupply,
    event.params.initialSqrtPriceX96,
    pairedDecimals,
    market.memeIsToken0
  );
  market.initialPoolValuationPaired = market.initialPricePairedPerMeme
    .times(market.pooledMeme.toBigDecimal())
    .div(decimalExponent(18));
  market.currentFdvPaired = market.initialPricePairedPerMeme
    .times(market.totalSupply.toBigDecimal())
    .div(decimalExponent(18));
  market.createdAtBlock = event.block.number;
  market.createdAtTimestamp = event.block.timestamp;
  market.createdTx = event.transaction.hash;
  market.createdLogIndex = event.logIndex;
  market.swapCount = ZERO_BI;
  market.poolSwapCount = ZERO_BI;
  market.liquidityChangeCount = initialChanges;
  market.buyCount = ZERO_BI;
  market.sellCount = ZERO_BI;
  market.holderCount = ZERO_BI;
  market.cumulativeMemeVolume = ZERO_BI;
  market.cumulativePairedVolume = ZERO_BI;
  market.cumulativeTradeFees = ZERO_BI;
  market.cumulativeLaunchRevenue = ZERO_BI;
  market.cumulativeCreatorPairedClaimed = ZERO_BI;
  market.cumulativeCreatorMemeClaimed = ZERO_BI;
  market.creatorPairedClaimable = ZERO_BI;
  market.creatorMemeClaimable = ZERO_BI;
  market.cumulativeBuybackSpent = ZERO_BI;
  market.cumulativeBuybackBurned = ZERO_BI;
  market.cumulativeLpRewardsDonated = ZERO_BI;
  market.cumulativeHolderBudgetRedirected = ZERO_BI;
  market.cumulativeHolderDividendsClaimed = ZERO_BI;
  market.cumulativeDevIncomeClaimed = ZERO_BI;
  market.cumulativePlatformIncomeClaimed = ZERO_BI;
  market.holderCollecting = ZERO_BI;
  market.holderReleasing = ZERO_BI;
  market.holderRescheduleReserve = ZERO_BI;
  market.buybackBudget = ZERO_BI;
  market.devClaimable = ZERO_BI;
  market.platformClaimable = ZERO_BI;
  market.tradeSplitReserve = ZERO_BI;
  market.lastSuccessfulBuyback = ZERO_BI;
  market.buybackIncomeCheckpoint = ZERO_BI;
  market.buybackIncomeRefreshMinimum = ZERO_BI;
  market.consecutiveBuybacks = 0;
  market.observationCount = 0;
  market.observationIndex = 0;
  market.observationValidSince = ZERO_BI;
  market.observationLatestTimestamp = ZERO_BI;
  market.observationTickCumulative = ZERO_BI;
  market.observationTickAfter = event.params.initialTick;
  market.observationActiveAfter = true;
  market.lastUpdatedBlock = event.block.number;
  market.lastUpdatedTimestamp = event.block.timestamp;

  market.save();

  const pool = new Pool(event.params.poolId);
  pool.market = market.id;
  const memeIsToken0 = market.memeIsToken0;
  pool.currency0 = memeIsToken0 ? event.params.token : event.params.pairedAsset;
  pool.currency1 = memeIsToken0 ? event.params.pairedAsset : event.params.token;
  pool.hook = protocol.core;
  pool.fee = 0;
  pool.tickSpacing = 60;
  pool.sqrtPriceX96 = event.params.initialSqrtPriceX96;
  pool.tick = event.params.initialTick;
  pool.liquidity = market.activeLiquidity;
  pool.swapCount = ZERO_BI;
  pool.liquidityChangeCount = initialChanges;
  pool.lastUpdatedBlock = event.block.number;
  pool.lastUpdatedTimestamp = event.block.timestamp;
  pool.save();

  const poolManager = Address.fromBytes(protocol.poolManager);
  if (!poolManager.equals(Address.zero())) {
    const holder = getOrCreateHolder(market, poolManager, event);
    holder.balance = market.pooledMeme;
    holder.save();
  }
  refreshMarketState(market, event);
  market.save();

  protocol.marketCount = protocol.marketCount.plus(BigInt.fromI32(1));
  protocol.save();
  CookTokenTemplate.create(event.params.token);
  store.remove("PendingMarket", event.params.poolId.toHexString());
}

export function handleFactoryOnce(block: ethereum.Block): void {
  const protocol = getOrCreateProtocolAt(block);
  refreshProtocolConfig(protocol, dataSource.address());
  protocol.save();
}

function refreshProtocolConfig(protocol: Protocol, factoryAddress: Address): void {
  const factory = CookFactory.bind(factoryAddress);
  protocol.factory = factoryAddress;
  const coreCall = factory.try_core();
  if (!coreCall.reverted) {
    protocol.core = coreCall.value;
    const core = CookCore.bind(coreCall.value);
    const poolManagerCall = core.try_poolManager();
    if (!poolManagerCall.reverted) protocol.poolManager = poolManagerCall.value;
    const swapExecutorCall = core.try_swapExecutor();
    if (!swapExecutorCall.reverted) protocol.swapExecutor = swapExecutorCall.value;
  }
  const registryCall = factory.try_assetRegistry();
  if (!registryCall.reverted) protocol.assetRegistry = registryCall.value;
  const issuanceRecipientCall = factory.try_issuanceFeeRecipient();
  if (!issuanceRecipientCall.reverted) protocol.issuanceFeeRecipient = issuanceRecipientCall.value;
  const tradeRecipientCall = factory.try_tradeFeeRecipient();
  if (!tradeRecipientCall.reverted) protocol.tradeFeeRecipient = tradeRecipientCall.value;
  const issuanceFeeCall = factory.try_nativeIssuanceFee();
  if (!issuanceFeeCall.reverted) protocol.nativeIssuanceFee = issuanceFeeCall.value;
  const nativeFeesCall = factory.try_nativeIssuanceFeesAccrued();
  if (!nativeFeesCall.reverted) protocol.nativeIssuanceFeesAccrued = nativeFeesCall.value;
}

export function handleIssuanceFeesClaimed(event: IssuanceFeesClaimed): void {
  const protocol = getOrCreateProtocol(event);
  protocol.factory = event.address;
  const accrued = CookFactory.bind(event.address).try_nativeIssuanceFeesAccrued();
  if (!accrued.reverted) protocol.nativeIssuanceFeesAccrued = accrued.value;
  protocol.cumulativeIssuanceFeesClaimed = protocol.cumulativeIssuanceFeesClaimed.plus(
    event.params.amount
  );
  protocol.save();

  const claim = new IssuanceFeeClaim(eventId(event));
  claim.beneficiary = event.params.beneficiary;
  claim.amount = event.params.amount;
  claim.transactionHash = event.transaction.hash;
  claim.logIndex = event.logIndex;
  claim.blockNumber = event.block.number;
  claim.timestamp = event.block.timestamp;
  claim.save();
}

export function handleIssuanceFeeRecipientChanged(event: IssuanceFeeRecipientChanged): void {
  const protocol = getOrCreateProtocol(event);
  protocol.factory = event.address;
  protocol.issuanceFeeRecipient = event.params.newRecipient;
  protocol.save();
  recordFeeRecipientChange(event, "ISSUANCE", event.params.previousRecipient, event.params.newRecipient);
}

export function handleTradeFeeRecipientChanged(event: TradeFeeRecipientChanged): void {
  const protocol = getOrCreateProtocol(event);
  protocol.factory = event.address;
  protocol.tradeFeeRecipient = event.params.newRecipient;
  protocol.save();
  recordFeeRecipientChange(event, "TRADE", event.params.previousRecipient, event.params.newRecipient);
}

function recordFeeRecipientChange(
  event: ethereum.Event,
  feeType: string,
  previousRecipient: Address,
  newRecipient: Address
): void {
  const change = new FeeRecipientChange(eventId(event));
  change.protocol = getOrCreateProtocol(event).id;
  change.feeType = feeType;
  change.previousRecipient = previousRecipient;
  change.newRecipient = newRecipient;
  change.transactionHash = event.transaction.hash;
  change.logIndex = event.logIndex;
  change.blockNumber = event.block.number;
  change.timestamp = event.block.timestamp;
  change.save();
}
