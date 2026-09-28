import { Address, ethereum } from "@graphprotocol/graph-ts";
import { Holder, Market } from "../generated/schema";
import { getOrCreateProtocol } from "./common";
import { ZERO_ADDRESS, ZERO_BI } from "./constants";

export function getOrCreateHolder(market: Market, account: Address, event: ethereum.Event): Holder {
  const id = market.id.concat(account);
  let holder = Holder.load(id);
  if (holder == null) {
    const protocol = getOrCreateProtocol(event);
    holder = new Holder(id);
    holder.market = market.id;
    holder.account = account;
    holder.balance = ZERO_BI;
    // Exactly CookToken.isHolderExcluded; these identities are immutable.
    holder.isExcluded = account.equals(ZERO_ADDRESS)
      || account.equals(Address.fromString("0x000000000000000000000000000000000000dead"))
      || account.equals(market.id)
      || account.equals(protocol.core)
      || account.equals(protocol.factory)
      || account.equals(protocol.poolManager);
    holder.transferCount = ZERO_BI;
    holder.cumulativeReceived = ZERO_BI;
    holder.cumulativeSent = ZERO_BI;
    holder.cumulativeDividendsClaimed = ZERO_BI;
    holder.firstSeenBlock = event.block.number;
    holder.firstSeenTimestamp = event.block.timestamp;
    holder.lastUpdatedBlock = event.block.number;
    holder.lastUpdatedTimestamp = event.block.timestamp;
  }
  return holder;
}
