import { BigInt, Bytes, dataSource, ethereum } from "@graphprotocol/graph-ts";
import { ONE_BI, ZERO_ADDRESS, ZERO_BI } from "./constants";

const QUICK = Bytes.fromHexString("0xe30d2c1ff47dfbf66e92af9bf245bfb093baf4ca57ec2a91c7f56c5a809ecefc");
const CORE = Bytes.fromHexString("0x87c4b7f3e23986532538300c26a7be43bc9cd12ad0053720bb9bcd0d8cb1234d");
const GATEWAY = Bytes.fromHexString("0xc941dfe2dfafda94ebe3cb8ec9f46705098b1b4268b12904ca494a2599a935fb");
const STOVE_BUY = Bytes.fromHexString("0x26a68bfaca32c249ce4285d42e67981843d6bb3a1d2aa7043e32f7ab44be5d50");
const STOVE_BUY_EXTENDED = Bytes.fromHexString("0x14ff04ecaa0a171ca6bd90ff8c0f85c2e5bb90d2093565b7cdd20871fe79ca20");
const STOVE_SELL = Bytes.fromHexString("0x90f41575cc0b4dc1bee0c86316ebfe25823adb874970471bd19181d518ec626a");
const ZERO_HASH = Bytes.fromHexString("0x0000000000000000000000000000000000000000000000000000000000000000");
const TUPLE_OFFSET = Bytes.fromHexString("0x0000000000000000000000000000000000000000000000000000000000000020");

export function isStoveTradeTopic(topic: Bytes, buy: bool): bool {
  return buy ? topic.equals(STOVE_BUY) || topic.equals(STOVE_BUY_EXTENDED) : topic.equals(STOVE_SELL);
}

export function isExtendedStoveBuy(topic: Bytes): bool {
  return topic.equals(STOVE_BUY_EXTENDED);
}

export function decodeStoveReceiptAmounts(entry: ethereum.Log): ethereum.Tuple | null {
  // Event data is a flat argument list. Graph's single dynamic tuple decoder
  // needs the 32-byte offset that would prefix an ABI-encoded tuple argument.
  const shape = isExtendedStoveBuy(entry.topics[0])
    ? "(string,uint16,uint256,uint256,uint256,uint256,uint256)"
    : "(string,uint16,uint256,uint256,uint256,uint256)";
  const result = ethereum.decode(shape, TUPLE_OFFSET.concat(entry.data));
  return result === null ? null : result.toTuple();
}

function topicAddress(topic: Bytes): Bytes {
  return Bytes.fromUint8Array(topic.slice(12));
}

function validLog(entry: ethereum.Log, event: ethereum.Event): bool {
  return entry.transactionHash.equals(event.transaction.hash) && entry.blockHash.equals(event.block.hash)
    && !(entry.removed !== null && entry.removed!.inner) && entry.topics.length == 4;
}

export class QuickReceipt {
  constructor(
    public final: ethereum.Log,
    public values: ethereum.Tuple,
    public coreIndex: BigInt,
    public gatewayIndex: BigInt,
    public stoveFee: BigInt | null
  ) {}
}

export function matchQuickReceipt(event: ethereum.Event, expectedMeme: Bytes | null, stock: Bytes, payer: Bytes, isFinal: bool = false): QuickReceipt | null {
  const context = dataSource.context();
  const routerValue = context.get("quickTradeRouter");
  if (routerValue === null) return null;
  const router = routerValue.toBytes();
  if (!payer.equals(router)) return null;
  const receipt = event.receipt;
  if (receipt === null || !receipt.status.equals(ONE_BI) || !receipt.transactionHash.equals(event.transaction.hash)
    || !receipt.blockHash.equals(event.block.hash)) return null;

  let final: ethereum.Log | null = null;
  let lower = BigInt.fromI32(-1);
  for (let i = 0; i < receipt.logs.length; i++) {
    const entry = receipt.logs[i];
    if (!validLog(entry, event) || !entry.address.equals(router) || !entry.topics[0].equals(QUICK)) continue;
    if (entry.logIndex.lt(event.logIndex)) {
      if (entry.logIndex.gt(lower)) lower = entry.logIndex;
    } else if (isFinal ? entry.logIndex.equals(event.logIndex) : entry.logIndex.gt(event.logIndex)) {
      if (final === null || entry.logIndex.lt(final.logIndex)) final = entry;
    }
  }
  if (final === null || final.topics[1].equals(ZERO_HASH) || final.topics[2].equals(ZERO_HASH)) return null;
  const decoded = ethereum.decode("(address,address,bool,uint256,uint256,uint256,uint256,uint256,uint256,uint256)", final.data);
  if (decoded === null) return null;
  const fields = decoded.toTuple();
  const meme = fields[0].toAddress();
  const user = topicAddress(final.topics[3]);
  const buy = fields[2].toBoolean();
  const amountIn = fields[3].toBigInt();
  const amountOut = fields[4].toBigInt();
  const refund = fields[5].toBigInt();
  const received = fields[6].toBigInt();
  const redeemed = fields[7].toBigInt();
  const remainder = fields[8].toBigInt();
  const cookFee = fields[9].toBigInt();
  const usdt = context.getBytes("quickUSDT");
  if ((expectedMeme !== null && !expectedMeme.equals(meme)) || !fields[1].toAddress().equals(stock)
    || user.equals(ZERO_ADDRESS) || meme.equals(ZERO_ADDRESS) || stock.equals(ZERO_ADDRESS)
    || meme.equals(stock) || meme.equals(usdt) || stock.equals(usdt)
    || amountIn.le(ZERO_BI) || amountOut.le(ZERO_BI) || received.le(ZERO_BI)
    || (buy && (!redeemed.equals(ZERO_BI) || !remainder.equals(ZERO_BI)))
    || (!buy && (!refund.equals(ZERO_BI) || redeemed.le(ZERO_BI) || !redeemed.plus(remainder).equals(received)))) return null;

  const core = context.getBytes("quickCore");
  const gateway = context.getBytes("quickGateway");
  let coreIndex: BigInt | null = null;
  let gatewayIndex: BigInt | null = null;
  for (let i = 0; i < receipt.logs.length; i++) {
    const entry = receipt.logs[i];
    if (!validLog(entry, event) || entry.logIndex.ge(final.logIndex) || entry.logIndex.le(lower)) continue;
    if (entry.address.equals(core) && entry.topics[0].equals(CORE) && topicAddress(entry.topics[1]).equals(meme)
      && topicAddress(entry.topics[2]).equals(router) && topicAddress(entry.topics[3]).equals(buy ? user : router)) {
      const result = ethereum.decode("(bool,uint256,uint256,uint256,uint256)", entry.data);
      if (result === null) return null;
      const values = result.toTuple();
      if (values[0].toBoolean() != buy) continue;
      if (coreIndex !== null || !values[1].toBigInt().equals(buy ? received : amountIn)
        || !values[2].toBigInt().equals(buy ? amountOut : received)
        || !values[3].toBigInt().equals(cookFee) || !values[4].toBigInt().equals(ZERO_BI)) return null;
      coreIndex = entry.logIndex;
    }
    if (entry.address.equals(gateway) && entry.topics[0].equals(GATEWAY) && entry.topics[1].equals(final.topics[2])
      && topicAddress(entry.topics[2]).equals(router)) {
      const result = ethereum.decode("(bool,address,address,uint256,uint256,uint256)", entry.data);
      if (result === null) return null;
      const values = result.toTuple();
      if (gatewayIndex !== null || !topicAddress(entry.topics[3]).equals(stock) || values[0].toBoolean() != buy
        || !values[1].toAddress().equals(buy ? usdt : stock) || !values[2].toAddress().equals(buy ? stock : usdt)
        || !values[3].toBigInt().equals(buy ? amountIn : redeemed)
        || !values[4].toBigInt().equals(buy ? received : amountOut) || (buy && values[5].toBigInt().gt(refund))) return null;
      gatewayIndex = entry.logIndex;
    }
  }
  if (coreIndex === null || gatewayIndex === null || gatewayIndex.lt(coreIndex) != buy) return null;

  const stove = context.getBytes("quickStove");
  let fee: BigInt | null = null;
  let count = 0;
  for (let i = 0; i < receipt.logs.length; i++) {
    const entry = receipt.logs[i];
    if (!validLog(entry, event) || !entry.address.equals(stove) || entry.logIndex.ge(gatewayIndex) || entry.logIndex.le(lower)
      || !isStoveTradeTopic(entry.topics[0], buy) || !entry.topics[1].equals(final.topics[2])
      || !topicAddress(entry.topics[2]).equals(gateway) || !topicAddress(entry.topics[3]).equals(router)) continue;
    count++;
    const values = decodeStoveReceiptAmounts(entry);
    if (values === null) continue;
    const assetAmount = buy ? amountIn : amountOut;
    const assetReported = values[3].toBigInt();
    const feeReported = values[4].toBigInt();
    if (isExtendedStoveBuy(entry.topics[0])) {
      if (values[2].toBigInt().equals(received) && assetReported.equals(assetAmount) && feeReported.le(assetAmount)) fee = feeReported;
      continue;
    }
    if (values[2].toBigInt().equals(buy ? received : redeemed)
      && (assetReported.equals(assetAmount) || (buy && assetReported.plus(feeReported).equals(assetAmount))
        || (!buy && assetReported.equals(assetAmount.plus(feeReported))))) fee = feeReported;
  }
  return new QuickReceipt(final, fields, coreIndex, gatewayIndex, count == 1 ? fee : null);
}
