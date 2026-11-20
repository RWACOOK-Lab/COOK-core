import { Address, Bytes, dataSource, log } from "@graphprotocol/graph-ts";
import {
  CreationFeePaid, ExecutionPolicyConfigured, IssuanceFeeRecipientChanged, IssuanceFeesClaimed,
  LaunchCreated, PoolRegistered, TradeFeeRecipientChanged
} from "../generated/Factory/CookV1Factory";
import { Holder, Launch, LaunchPool } from "../generated/schema";
import { MemeToken } from "../generated/templates";
import { ZERO, ZERO_ADDRESS, chainId, ledgerEvent, protocol } from "./common";

export function handleLaunch(e: LaunchCreated): void {
  const p = e.params;
  const launch = new Launch(p.meme);
  launch.creator = p.creator;
  launch.dev = p.dev;
  launch.name = p.name;
  launch.symbol = p.symbol;
  launch.stocks = p.stocks.map<Bytes>((stock) => stock);
  launch.initialSupply = p.initialSupply;
  launch.totalSupply = p.initialSupply;
  launch.burned = ZERO;
  launch.memeVolume = ZERO;
  launch.eligibleSupply = ZERO;
  launch.eligibleCumulative = ZERO;
  launch.weightAsOf = e.block.timestamp;
  launch.lpFee = p.lpFee;
  launch.dividendBps = p.dividendBps;
  launch.buybackBps = p.buybackBps;
  launch.devBps = p.devBps;
  launch.salt = p.salt;
  launch.issuanceFee = ZERO;
  launch.chainId = chainId();
  launch.createdAt = e.block.timestamp;
  launch.creationBlock = e.block.number;
  launch.creationBlockHash = e.block.hash;
  launch.creationTx = e.transaction.hash;
  launch.save();

  // Seed the constructor mint alone. The template skips that exact Transfer.
  const vault = Address.fromString(dataSource.context().getString("vault"));
  const holder = new Holder(p.meme.concat(vault));
  holder.launch = p.meme;
  holder.account = vault;
  holder.balance = p.initialSupply;
  holder.eligible = false;
  holder.cumulative = ZERO;
  holder.weightAsOf = e.block.timestamp;
  holder.save();
  MemeToken.createWithContext(p.meme, dataSource.context());
}

export function handlePool(e: PoolRegistered): void {
  const p = e.params;
  const pool = new LaunchPool(p.poolId);
  pool.launch = p.meme;
  pool.stock = p.stock;
  pool.currency0 = p.currency0;
  pool.currency1 = p.currency1;
  pool.hooks = ZERO_ADDRESS;
  pool.lpFee = p.lpFee;
  pool.tickSpacing = p.tickSpacing;
  pool.tickLower = p.tickLower;
  pool.tickUpper = p.tickUpper;
  const memeIs0 = p.meme.equals(p.currency0);
  pool.tick = memeIs0 ? p.tickLower : p.tickUpper;
  pool.sqrtPriceX96 = p.sqrtPriceX96;
  pool.initialSqrtPriceX96 = p.sqrtPriceX96;
  pool.targetSqrtStockPerMemeX96 = p.targetSqrtStockPerMemeX96;
  pool.alignedSqrtStockPerMemeX96 = p.alignedSqrtStockPerMemeX96;
  pool.inventory = p.inventory;
  pool.deposited = p.deposited;
  pool.dust = p.dust;
  pool.weightBps = p.weightBps;
  pool.tokenId = p.tokenId;
  pool.initialPositionLiquidity = p.liquidity;
  pool.positionLiquidity = p.liquidity;
  pool.activeLiquidity = memeIs0 ? p.liquidity : ZERO;
  pool.stockVolume = ZERO;
  pool.memeVolume = ZERO;
  pool.swapCount = ZERO;
  pool.buyCount = ZERO;
  pool.sellCount = ZERO;
  pool.compoundNonce = ZERO;
  pool.buybackNonce = ZERO;
  pool.lastBuyback = ZERO;
  pool.save();
}

export function handleFee(e: CreationFeePaid): void {
  const launch = Launch.load(e.params.meme);
  if (launch == null) {
    log.critical("Missing launch for creation fee {}", [e.params.meme.toHexString()]);
    return;
  }
  launch.issuanceFee = e.params.amount;
  launch.save();
  const state = protocol();
  state.issuanceFeesAccrued = state.issuanceFeesAccrued.plus(e.params.amount);
  state.save();
  const event = ledgerEvent(e, "CreationFeePaid");
  event.launch = launch.id;
  event.account = e.params.recipient;
  event.amount = e.params.amount;
  event.save();
}

export function handleIssuancePayment(e: IssuanceFeesClaimed): void {
  const state = protocol();
  state.issuanceFeesAccrued = state.issuanceFeesAccrued.minus(e.params.amount);
  state.issuanceFeesPaid = state.issuanceFeesPaid.plus(e.params.amount);
  state.save();
  const event = ledgerEvent(e, "IssuanceFeesClaimed");
  event.account = e.params.recipient;
  event.amount = e.params.amount;
  event.save();
}

export function handleIssuanceRecipient(e: IssuanceFeeRecipientChanged): void {
  const state = protocol();
  state.issuanceRecipient = e.params.recipient;
  state.save();
  const event = ledgerEvent(e, "IssuanceFeeRecipientChanged");
  event.account = e.params.recipient;
  event.save();
}

export function handleTradeRecipient(e: TradeFeeRecipientChanged): void {
  const state = protocol();
  state.tradeRecipient = e.params.recipient;
  state.save();
  const event = ledgerEvent(e, "TradeFeeRecipientChanged");
  event.account = e.params.recipient;
  event.save();
}

export function handleInitialPolicy(e: ExecutionPolicyConfigured): void {
  const state = protocol();
  state.policy = e.params.policy;
  state.quoteSigner = e.params.signer;
  state.policyVersion = e.params.version;
  state.save();
}
