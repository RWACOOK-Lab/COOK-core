import { BigInt, ethereum } from "@graphprotocol/graph-ts";
import {
  AdminTransferred,
  AssetRegistered,
  AssetsRegistered,
  AssetsUnregistered,
  AssetUnregistered
} from "../generated/CookAssetRegistry/CookAssetRegistry";
import {
  AssetStatusChange,
  RegistryAdminChange,
  RegistryBatch
} from "../generated/schema";
import { eventId, getOrCreateAsset, getOrCreateProtocol } from "./common";
import { ZERO_BI } from "./constants";

export function handleAdminTransferred(event: AdminTransferred): void {
  const protocol = getOrCreateProtocol(event);
  protocol.assetRegistry = event.address;
  protocol.registryAdmin = event.params.newAdmin;
  protocol.save();

  const change = new RegistryAdminChange(eventId(event));
  change.previousAdmin = event.params.previousAdmin;
  change.newAdmin = event.params.newAdmin;
  change.transactionHash = event.transaction.hash;
  change.logIndex = event.logIndex;
  change.blockNumber = event.block.number;
  change.timestamp = event.block.timestamp;
  change.save();
}

export function handleAssetRegistered(event: AssetRegistered): void {
  const protocol = getOrCreateProtocol(event);
  protocol.assetRegistry = event.address;
  const asset = getOrCreateAsset(event.params.asset, event);
  if (!asset.registered) {
    asset.registered = true;
    protocol.registeredAssetCount = protocol.registeredAssetCount.plus(BigInt.fromI32(1));
  }
  asset.registrationCount = asset.registrationCount.plus(BigInt.fromI32(1));
  asset.registeredAtBlock = event.block.number;
  asset.registeredAtTimestamp = event.block.timestamp;
  asset.save();
  protocol.save();

  const change = new AssetStatusChange(eventId(event));
  change.asset = event.params.asset;
  change.registered = true;
  change.transactionHash = event.transaction.hash;
  change.logIndex = event.logIndex;
  change.blockNumber = event.block.number;
  change.timestamp = event.block.timestamp;
  change.save();
}

export function handleAssetUnregistered(event: AssetUnregistered): void {
  const protocol = getOrCreateProtocol(event);
  protocol.assetRegistry = event.address;
  const asset = getOrCreateAsset(event.params.asset, event);
  if (asset.registered) {
    asset.registered = false;
    protocol.registeredAssetCount = protocol.registeredAssetCount.gt(ZERO_BI)
      ? protocol.registeredAssetCount.minus(BigInt.fromI32(1))
      : ZERO_BI;
  }
  asset.unregistrationCount = asset.unregistrationCount.plus(BigInt.fromI32(1));
  asset.unregisteredAtBlock = event.block.number;
  asset.unregisteredAtTimestamp = event.block.timestamp;
  asset.save();
  protocol.save();

  const change = new AssetStatusChange(eventId(event));
  change.asset = event.params.asset;
  change.registered = false;
  change.transactionHash = event.transaction.hash;
  change.logIndex = event.logIndex;
  change.blockNumber = event.block.number;
  change.timestamp = event.block.timestamp;
  change.save();
}

export function handleAssetsRegistered(event: AssetsRegistered): void {
  saveBatch(
    event,
    "REGISTER",
    event.params.requested,
    event.params.added,
    event.params.skipped
  );
}

export function handleAssetsUnregistered(event: AssetsUnregistered): void {
  saveBatch(
    event,
    "UNREGISTER",
    event.params.requested,
    event.params.removed,
    event.params.skipped
  );
}

function saveBatch(
  event: ethereum.Event,
  operation: string,
  requested: BigInt,
  changed: BigInt,
  skipped: BigInt
): void {
  const protocol = getOrCreateProtocol(event);
  protocol.assetRegistry = event.address;
  protocol.save();

  const batch = new RegistryBatch(eventId(event));
  batch.operation = operation;
  batch.requested = requested;
  batch.changed = changed;
  batch.skipped = skipped;
  batch.transactionHash = event.transaction.hash;
  batch.logIndex = event.logIndex;
  batch.blockNumber = event.block.number;
  batch.timestamp = event.block.timestamp;
  batch.save();
}
