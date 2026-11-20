import { Address, dataSource, ethereum, Value } from "@graphprotocol/graph-ts";
import {
  AssetSupportUpdated,
  OwnershipTransferred,
  Paused,
  TradeExecuted,
  Unpaused
} from "../generated/CookStoveGateway/CookStoveGateway";
import { StoveGateway, StoveGatewayAsset, StoveGatewayChange, StoveTrade } from "../generated/schema";
import { chainId, logId, ONE, ZERO, ZERO_ADDRESS } from "./common";

function loadGateway(event: ethereum.Event): StoveGateway {
  let gateway = StoveGateway.load(event.address);
  if (gateway == null) {
    gateway = new StoveGateway(event.address);
    gateway.chainId = chainId();
    gateway.router = Address.fromString(dataSource.context().getString("router"));
    gateway.owner = ZERO_ADDRESS;
    gateway.paused = false;
    gateway.mintCount = ZERO;
    gateway.redeemCount = ZERO;
  }
  return gateway;
}

function loadAsset(gateway: StoveGateway, token: Address): StoveGatewayAsset {
  const id = gateway.id.concat(token);
  let asset = StoveGatewayAsset.load(id);
  if (asset == null) {
    asset = new StoveGatewayAsset(id);
    asset.gateway = gateway.id;
    asset.assetToken = token;
    asset.supported = false;
    asset.mintAmountIn = ZERO;
    asset.redeemAmountOut = ZERO;
  }
  return asset;
}

function change(event: ethereum.Event, kind: string): StoveGatewayChange {
  const row = new StoveGatewayChange(logId(event));
  row.gateway = event.address;
  row.kind = kind;
  row.chainId = chainId();
  row.blockNumber = event.block.number;
  row.blockHash = event.block.hash;
  row.txHash = event.transaction.hash;
  row.logIndex = event.logIndex;
  row.timestamp = event.block.timestamp;
  return row;
}

export function handleStoveTrade(event: TradeExecuted): void {
  const gateway = loadGateway(event);
  const args = event.params;
  const trade = new StoveTrade(logId(event));
  trade.chainId = gateway.chainId;
  trade.gateway = gateway.id;
  trade.quoteId = args.quoteId;
  trade.caller = args.caller;
  trade.stockToken = args.stockToken;
  trade.isBuy = args.isBuy;
  trade.inputToken = args.inputToken;
  trade.outputToken = args.outputToken;
  trade.amountInSpent = args.amountInSpent;
  trade.amountOutReceived = args.amountOutReceived;
  trade.amountRefunded = args.amountRefunded;
  trade.settlementToken = args.isBuy ? args.inputToken : args.outputToken;
  trade.settlementAmount = args.isBuy ? args.amountInSpent : args.amountOutReceived;
  trade.stockAmount = args.isBuy ? args.amountOutReceived : args.amountInSpent;
  trade.blockNumber = event.block.number;
  trade.blockHash = event.block.hash;
  trade.txHash = event.transaction.hash;
  trade.logIndex = event.logIndex;
  trade.timestamp = event.block.timestamp;

  const asset = loadAsset(gateway, args.isBuy ? args.inputToken : args.outputToken);
  if (args.isBuy) {
    gateway.mintCount = gateway.mintCount.plus(ONE);
    asset.mintAmountIn = asset.mintAmountIn.plus(args.amountInSpent);
  } else {
    gateway.redeemCount = gateway.redeemCount.plus(ONE);
    asset.redeemAmountOut = asset.redeemAmountOut.plus(args.amountOutReceived);
  }
  gateway.save();
  asset.save();
  trade.save();
}

export function handleStoveAssetSupport(event: AssetSupportUpdated): void {
  const gateway = loadGateway(event);
  const asset = loadAsset(gateway, event.params.assetToken);
  asset.supported = event.params.supported;
  gateway.save();
  asset.save();

  const row = change(event, "ASSET_SUPPORT");
  row.assetToken = event.params.assetToken;
  // Store false explicitly. GND may generate nullable scalar setters that unset falsy values.
  row.set("supported", Value.fromBoolean(event.params.supported));
  row.save();
}

export function handleStoveOwnership(event: OwnershipTransferred): void {
  const gateway = loadGateway(event);
  gateway.owner = event.params.newOwner;
  gateway.save();

  const row = change(event, "OWNERSHIP");
  row.previousOwner = event.params.previousOwner;
  row.newOwner = event.params.newOwner;
  row.save();
}

function setPaused(event: ethereum.Event, account: Address, paused: boolean): void {
  const gateway = loadGateway(event);
  gateway.paused = paused;
  gateway.save();

  const row = change(event, paused ? "PAUSED" : "UNPAUSED");
  row.account = account;
  row.save();
}

export function handleStovePaused(event: Paused): void {
  setPaused(event, event.params.account, true);
}

export function handleStoveUnpaused(event: Unpaused): void {
  setPaused(event, event.params.account, false);
}
