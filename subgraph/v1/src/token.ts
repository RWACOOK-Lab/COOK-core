import { Address, BigInt, ethereum } from "@graphprotocol/graph-ts";
import { DividendEligibilityChanged, MemeBurned, Transfer } from "../generated/templates/MemeToken/CookV1Token";
import { Burn, Holder, Launch, RewardCheckpoint } from "../generated/schema";
import { ZERO, ZERO_ADDRESS, chainId, logId } from "./common";

function holderAt(launch: Launch, user: Address, time: BigInt): Holder {
  const id = launch.id.concat(user);
  let holder = Holder.load(id);
  if (holder == null) {
    holder = new Holder(id);
    holder.launch = launch.id;
    holder.account = user;
    holder.balance = ZERO;
    holder.eligible = false;
    holder.cumulative = ZERO;
    holder.weightAsOf = time;
  }
  if (holder.eligible) {
    holder.cumulative = holder.cumulative.plus(holder.balance.times(time.minus(holder.weightAsOf)));
  }
  holder.weightAsOf = time;
  return holder;
}

function writeHolder(holder: Holder, e: ethereum.Event, leg: i32): void {
  holder.save();
  const point = new RewardCheckpoint(logId(e).concatI32(leg));
  point.holder = holder.id;
  point.balance = holder.balance;
  point.eligible = holder.eligible;
  point.cumulative = holder.cumulative;
  point.chainId = chainId();
  point.timestamp = e.block.timestamp;
  point.blockNumber = e.block.number;
  point.blockHash = e.block.hash;
  point.txHash = e.transaction.hash;
  point.logIndex = e.logIndex;
  point.save();
}

function changeEligible(launch: Launch, delta: BigInt, time: BigInt): void {
  if (delta.equals(ZERO)) return;
  launch.eligibleCumulative = launch.eligibleCumulative.plus(
    launch.eligibleSupply.times(time.minus(launch.weightAsOf))
  );
  launch.eligibleSupply = launch.eligibleSupply.plus(delta);
  launch.weightAsOf = time;
  launch.save();
}

export function handleTransfer(e: Transfer): void {
  const launch = Launch.load(e.address);
  if (launch == null) return;
  const p = e.params;
  if (p.from.equals(p.to) || p.value.equals(ZERO)) return;
  if (p.from.equals(ZERO_ADDRESS) && e.transaction.hash.equals(launch.creationTx)) return;

  let delta = ZERO;
  if (!p.from.equals(ZERO_ADDRESS)) {
    const from = holderAt(launch, p.from, e.block.timestamp);
    from.balance = from.balance.minus(p.value);
    if (from.eligible) delta = delta.minus(p.value);
    writeHolder(from, e, 0);
  }
  if (!p.to.equals(ZERO_ADDRESS)) {
    const to = holderAt(launch, p.to, e.block.timestamp);
    to.balance = to.balance.plus(p.value);
    if (to.eligible) delta = delta.plus(p.value);
    writeHolder(to, e, 1);
  }
  changeEligible(launch, delta, e.block.timestamp);
}

export function handleEligibility(e: DividendEligibilityChanged): void {
  const launch = Launch.load(e.address);
  if (launch == null) return;
  const holder = holderAt(launch, e.params.account, e.block.timestamp);
  const delta = e.params.enabled ? holder.balance : holder.balance.neg();
  holder.eligible = e.params.enabled;
  writeHolder(holder, e, 0);
  changeEligible(launch, delta, e.block.timestamp);
}

export function handleBurn(e: MemeBurned): void {
  const p = e.params;
  const launch = Launch.load(p.meme);
  if (launch == null) return;
  launch.totalSupply = p.newTotalSupply;
  launch.burned = launch.burned.plus(p.amount);
  launch.save();
  const burn = new Burn(logId(e));
  burn.launch = p.meme;
  if (p.source == 0) burn.holder = p.holder;
  else burn.pool = p.poolId;
  burn.source = p.source;
  burn.amount = p.amount;
  burn.totalSupply = p.newTotalSupply;
  burn.chainId = chainId();
  burn.timestamp = e.block.timestamp;
  burn.blockNumber = e.block.number;
  burn.blockHash = e.block.hash;
  burn.txHash = e.transaction.hash;
  burn.logIndex = e.logIndex;
  burn.save();
}
