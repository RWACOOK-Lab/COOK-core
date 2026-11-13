import { Address, BigInt, Bytes, ethereum } from "@graphprotocol/graph-ts";
import {
  CookStoveGateway,
  AssetSupportUpdated,
  OwnershipTransferred,
  Paused,
  TradeExecuted,
  Unpaused
} from "../generated/CookStoveGateway/CookStoveGateway";
import { StoveAssetSupportChange, StoveGateway, StoveGatewayAsset, StoveTrade } from "../generated/schema";
import { eventId, loadMarket } from "./common";
import { ONE_BI, ZERO_ADDRESS, ZERO_BI } from "./constants";
import { decodeStoveReceiptAmounts, isExtendedStoveBuy, isStoveTradeTopic, matchQuickReceipt } from "./quick-receipt";

function addressTopic(address: Address): Bytes {
  return Bytes.fromHexString("0x000000000000000000000000" + address.toHexString().slice(2));
}

// Receipt logs preserve smart-wallet/multicall execution and avoid staging
// entities whose cleanup would depend on cross-data-source handler ordering.
function routerFee(event: TradeExecuted, router: Bytes): BigInt | null {
  const receipt = event.receipt;
  if (receipt == null || !receipt.transactionHash.equals(event.transaction.hash)
    || !receipt.blockHash.equals(event.block.hash) || !receipt.status.equals(ONE_BI)) return null;
  const caller = addressTopic(event.address);
  const recipient = addressTopic(event.params.caller);
  let matched = false;
  let fee: BigInt | null = null;
  for (let i = 0; i < receipt.logs.length; i++) {
    const entry = receipt.logs[i];
    if (!entry.address.equals(router) || entry.topics.length != 4 || !isStoveTradeTopic(entry.topics[0], event.params.isBuy)
      || !entry.topics[1].equals(event.params.quoteId) || !entry.topics[2].equals(caller)
      || !entry.topics[3].equals(recipient) || !entry.transactionHash.equals(event.transaction.hash)
      || !entry.blockHash.equals(event.block.hash) || entry.logIndex.ge(event.logIndex)
      || (entry.removed != null && entry.removed!.inner)) continue;
    if (matched) return null;
    matched = true;
    const fields = decodeStoveReceiptAmounts(entry);
    if (fields === null) continue;
    const stockAmount = event.params.isBuy ? event.params.amountOutReceived : event.params.amountInSpent;
    if (!fields[2].toBigInt().equals(stockAmount)) continue;
    if (isExtendedStoveBuy(entry.topics[0]) && (!fields[3].toBigInt().equals(event.params.amountInSpent)
      || fields[4].toBigInt().gt(event.params.amountInSpent))) continue;
    fee = fields[4].toBigInt();
  }
  return fee;
}

function getGateway(event: ethereum.Event): StoveGateway {
  let gateway = StoveGateway.load(event.address);
  if (gateway == null) {
    const contract = CookStoveGateway.bind(event.address);
    gateway = new StoveGateway(event.address);
    gateway.router = contract.stoveRouter();
    gateway.owner = ZERO_ADDRESS;
    gateway.paused = false;
    gateway.tradeCount = ZERO_BI;
    gateway.buyCount = ZERO_BI;
    gateway.sellCount = ZERO_BI;
  }
  gateway.lastUpdatedBlock = event.block.number;
  gateway.lastUpdatedTimestamp = event.block.timestamp;
  return gateway;
}

function getGatewayAsset(gateway: Bytes, assetToken: Bytes, event: ethereum.Event): StoveGatewayAsset {
  const id = gateway.concat(assetToken);
  let asset = StoveGatewayAsset.load(id);
  if (asset == null) {
    asset = new StoveGatewayAsset(id);
    asset.gateway = gateway;
    asset.assetToken = assetToken;
    asset.supported = false;
    asset.tradeCount = ZERO_BI;
    asset.buyCount = ZERO_BI;
    asset.sellCount = ZERO_BI;
    asset.cumulativeAssetVolume = ZERO_BI;
  }
  asset.lastUpdatedBlock = event.block.number;
  asset.lastUpdatedTimestamp = event.block.timestamp;
  return asset;
}

export function handleStoveAssetSupportUpdated(event: AssetSupportUpdated): void {
  const gateway = getGateway(event);
  const asset = getGatewayAsset(gateway.id, event.params.assetToken, event);
  asset.supported = event.params.supported;
  asset.save();
  gateway.save();

  const change = new StoveAssetSupportChange(eventId(event));
  change.gateway = gateway.id;
  change.gatewayAsset = asset.id;
  change.assetToken = event.params.assetToken;
  change.supported = event.params.supported;
  change.transactionHash = event.transaction.hash;
  change.logIndex = event.logIndex;
  change.blockNumber = event.block.number;
  change.timestamp = event.block.timestamp;
  change.save();
}

export function handleStoveTradeExecuted(event: TradeExecuted): void {
  const gateway = getGateway(event);
  const assetToken = event.params.isBuy ? event.params.inputToken : event.params.outputToken;
  const asset = getGatewayAsset(gateway.id, assetToken, event);
  const trade = new StoveTrade(eventId(event));
  trade.gateway = gateway.id;
  trade.gatewayAsset = asset.id;
  trade.assetToken = assetToken;
  trade.quoteId = event.params.quoteId;
  trade.caller = event.params.caller;
  trade.stockToken = event.params.stockToken;
  trade.isBuy = event.params.isBuy;
  trade.inputToken = event.params.inputToken;
  trade.outputToken = event.params.outputToken;
  trade.amountInSpent = event.params.amountInSpent;
  trade.amountOutReceived = event.params.amountOutReceived;
  trade.amountRefunded = event.params.amountRefunded;
  let fee = routerFee(event, gateway.router);
  const quick = matchQuickReceipt(event, null, event.params.stockToken, event.params.caller);
  if (quick !== null && quick.gatewayIndex.equals(event.logIndex)) {
    const market = loadMarket(quick.values[0].toAddress());
    if (market !== null && market.pairedAsset.equals(event.params.stockToken)) {
      trade.quickTrade = event.transaction.hash.concatI32(quick.final.logIndex.toI32());
      fee = quick.stoveFee;
    }
  }
  if (fee !== null) {
    trade.feeAmount = fee;
    trade.feeToken = assetToken;
  }
  trade.transactionHash = event.transaction.hash;
  trade.logIndex = event.logIndex;
  trade.blockNumber = event.block.number;
  trade.timestamp = event.block.timestamp;
  trade.save();

  gateway.tradeCount = gateway.tradeCount.plus(ONE_BI);
  asset.tradeCount = asset.tradeCount.plus(ONE_BI);
  if (event.params.isBuy) {
    gateway.buyCount = gateway.buyCount.plus(ONE_BI);
    asset.buyCount = asset.buyCount.plus(ONE_BI);
    asset.cumulativeAssetVolume = asset.cumulativeAssetVolume.plus(event.params.amountInSpent);
  } else {
    gateway.sellCount = gateway.sellCount.plus(ONE_BI);
    asset.sellCount = asset.sellCount.plus(ONE_BI);
    asset.cumulativeAssetVolume = asset.cumulativeAssetVolume.plus(event.params.amountOutReceived);
  }
  asset.save();
  gateway.save();
}


export function handleStoveOwnershipTransferred(event: OwnershipTransferred): void {
  const gateway = getGateway(event);
  gateway.owner = event.params.newOwner;
  gateway.save();
}

export function handleStovePaused(event: Paused): void {
  const gateway = getGateway(event);
  gateway.paused = true;
  gateway.save();
}

export function handleStoveUnpaused(event: Unpaused): void {
  const gateway = getGateway(event);
  gateway.paused = false;
  gateway.save();
}
