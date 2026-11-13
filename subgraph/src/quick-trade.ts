import { QuickTradeExecuted } from "../generated/CookQuickTradeRouter/CookQuickTradeRouter";
import { QuickTrade } from "../generated/schema";
import { eventId, loadMarket } from "./common";
import { matchQuickReceipt } from "./quick-receipt";

export function handleQuickTradeExecuted(event: QuickTradeExecuted): void {
  const market = loadMarket(event.params.meme);
  if (market === null || !market.pairedAsset.equals(event.params.stock)) return;
  const matched = matchQuickReceipt(event, event.params.meme, event.params.stock, event.address, true);
  if (matched === null || !matched.final.logIndex.equals(event.logIndex)) return;

  const trade = new QuickTrade(eventId(event));
  trade.router = event.address;
  trade.operationKey = event.params.operationId;
  trade.quoteId = event.params.quoteId;
  trade.wallet = event.params.user;
  trade.market = market.id;
  trade.stock = event.params.stock;
  trade.isBuy = event.params.isBuy;
  trade.amountIn = event.params.amountIn;
  trade.amountOut = event.params.amountOut;
  trade.inputRefund = event.params.inputRefund;
  trade.stockReceived = event.params.stockReceived;
  trade.stockRedeemed = event.params.stockRedeemed;
  trade.stockRefunded = event.params.stockRefunded;
  trade.cookFee = event.params.cookFee;
  trade.stoveFee = matched.stoveFee;
  trade.coreLogIndex = matched.coreIndex;
  trade.gatewayLogIndex = matched.gatewayIndex;
  trade.transactionHash = event.transaction.hash;
  trade.logIndex = event.logIndex;
  trade.blockNumber = event.block.number;
  trade.timestamp = event.block.timestamp;
  trade.save();
}
