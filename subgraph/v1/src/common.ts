import { Address, BigInt, Bytes, dataSource, ethereum } from "@graphprotocol/graph-ts";
import { LedgerEvent, Protocol } from "../generated/schema";

export const ZERO = BigInt.zero();
export const ONE = BigInt.fromI32(1);
export const ZERO_ADDRESS = Address.zero();

export function chainId(): BigInt {
  return BigInt.fromString(dataSource.context().getString("chainId"));
}

export function logId(e: ethereum.Event): Bytes {
  return e.block.hash.concat(e.transaction.hash).concatI32(e.logIndex.toI32());
}

export function ledgerEvent(e: ethereum.Event, kind: string): LedgerEvent {
  const entry = new LedgerEvent(logId(e));
  entry.kind = kind;
  entry.timestamp = e.block.timestamp;
  entry.blockNumber = e.block.number;
  entry.blockHash = e.block.hash;
  entry.txHash = e.transaction.hash;
  entry.logIndex = e.logIndex;
  entry.chainId = chainId();
  return entry;
}

export function protocol(): Protocol {
  const current = Protocol.load("cook-v1");
  if (current != null) return current;
  const state = new Protocol("cook-v1");
  state.issuanceFeesAccrued = ZERO;
  state.issuanceFeesPaid = ZERO;
  return state;
}
