import { Address, BigInt, ethereum } from "@graphprotocol/graph-ts";
import { assert, beforeEach, clearStore, describe, test } from "matchstick-as/assembly/index";
import { AdminTransferred, AssetRegistered, AssetUnregistered, AssetsUnregistered } from "../generated/CookAssetRegistry/CookAssetRegistry";
import { eventId } from "../src/common";
import { handleMarketCreated } from "../src/factory";
import { handleAdminTransferred, handleAssetRegistered, handleAssetUnregistered, handleAssetsUnregistered } from "../src/registry";
import { handleTransfer } from "../src/token";
import { ASSET, CORE, EXECUTOR, FACTORY, MANAGER, OTHER, REGISTRY, TOKEN, USER, baseEvent, marketCreated, mockContracts, transfer, uint } from "./fixtures";

describe("holder identities and registry lifecycle", () => {
  beforeEach(() => { clearStore(); mockContracts(); });

  test("real excluded addresses, executor, zero transfers and burns keep holder counts exact", () => {
    handleMarketCreated(marketCreated());
    assert.fieldEquals("Holder", TOKEN.concat(MANAGER).toHexString(), "balance", "993");
    handleTransfer(transfer(MANAGER, USER, 50, 12));

    const excluded: Address[] = [
      Address.fromString("0x000000000000000000000000000000000000dead"),
      TOKEN, CORE, FACTORY, MANAGER
    ];
    for (let i = 0; i < excluded.length; i++) {
      handleTransfer(transfer(USER, excluded[i], 10, 13 + i));
      assert.fieldEquals("Holder", TOKEN.concat(excluded[i]).toHexString(), "isExcluded", "true");
      assert.fieldEquals("Market", TOKEN.toHexString(), "eligibleSupply", BigInt.fromI32(40 - i * 10).toString());
      assert.fieldEquals("Market", TOKEN.toHexString(), "holderCount", i == 4 ? "0" : "1");
      assert.fieldEquals("Protocol", "COOK", "holderCount", i == 4 ? "0" : "1");
    }

    handleTransfer(transfer(MANAGER, EXECUTOR, 100, 18));
    assert.fieldEquals("Holder", TOKEN.concat(EXECUTOR).toHexString(), "isExcluded", "false");
    assert.fieldEquals("Market", TOKEN.toHexString(), "eligibleSupply", "100");
    assert.fieldEquals("Market", TOKEN.toHexString(), "holderCount", "1");
    assert.fieldEquals("Protocol", "COOK", "holderCount", "1");
    handleTransfer(transfer(EXECUTOR, USER, 100, 19));
    handleTransfer(transfer(USER, OTHER, 0, 20));
    assert.fieldEquals("Holder", TOKEN.concat(OTHER).toHexString(), "balance", "0");
    assert.fieldEquals("Market", TOKEN.toHexString(), "eligibleSupply", "100");
    assert.fieldEquals("Market", TOKEN.toHexString(), "holderCount", "1");
    assert.fieldEquals("Protocol", "COOK", "holderCount", "1");

    handleTransfer(transfer(USER, Address.zero(), 100, 21));
    assert.fieldEquals("Holder", TOKEN.concat(USER).toHexString(), "balance", "0");
    assert.fieldEquals("Market", TOKEN.toHexString(), "eligibleSupply", "0");
    assert.fieldEquals("Market", TOKEN.toHexString(), "holderCount", "0");
    assert.fieldEquals("Protocol", "COOK", "holderCount", "0");
    assert.fieldEquals("Market", TOKEN.toHexString(), "totalSupply", "893");
    assert.fieldEquals("Market", TOKEN.toHexString(), "cumulativeBurned", "107");
    assert.notInStore("Holder", TOKEN.concat(Address.zero()).toHexString());
  });

  test("registry admin initialization and transfer preserve their history without markets", () => {
    const initial = changetype<AdminTransferred>(baseEvent(REGISTRY, 1));
    initial.parameters = [
      new ethereum.EventParam("previousAdmin", ethereum.Value.fromAddress(Address.zero())),
      new ethereum.EventParam("newAdmin", ethereum.Value.fromAddress(USER))
    ];
    handleAdminTransferred(initial);
    const changed = changetype<AdminTransferred>(baseEvent(REGISTRY, 2));
    changed.parameters = [
      new ethereum.EventParam("previousAdmin", ethereum.Value.fromAddress(USER)),
      new ethereum.EventParam("newAdmin", ethereum.Value.fromAddress(OTHER))
    ];
    handleAdminTransferred(changed);
    assert.fieldEquals("Protocol", "COOK", "assetRegistry", REGISTRY.toHexString());
    assert.fieldEquals("Protocol", "COOK", "registryAdmin", OTHER.toHexString());
    assert.fieldEquals("RegistryAdminChange", eventId(initial).toHexString(), "previousAdmin", Address.zero().toHexString());
    assert.fieldEquals("RegistryAdminChange", eventId(initial).toHexString(), "newAdmin", USER.toHexString());
    assert.fieldEquals("RegistryAdminChange", eventId(changed).toHexString(), "previousAdmin", USER.toHexString());
    assert.fieldEquals("RegistryAdminChange", eventId(changed).toHexString(), "newAdmin", OTHER.toHexString());
    assert.entityCount("RegistryAdminChange", 2);
    assert.entityCount("Market", 0);
  });

  test("unregister batch records changed and skipped entries while keeping existing markets", () => {
    handleMarketCreated(marketCreated());
    const registered = changetype<AssetRegistered>(baseEvent(REGISTRY, 11));
    registered.parameters = [new ethereum.EventParam("asset", ethereum.Value.fromAddress(ASSET))];
    handleAssetRegistered(registered);
    const removed = changetype<AssetUnregistered>(baseEvent(REGISTRY, 12));
    removed.parameters = registered.parameters;
    handleAssetUnregistered(removed);
    const batch = changetype<AssetsUnregistered>(baseEvent(REGISTRY, 13));
    batch.parameters = [
      new ethereum.EventParam("requested", uint(3)),
      new ethereum.EventParam("removed", uint(1)),
      new ethereum.EventParam("skipped", uint(2))
    ];
    handleAssetsUnregistered(batch);
    assert.fieldEquals("RegistryBatch", eventId(batch).toHexString(), "operation", "UNREGISTER");
    assert.fieldEquals("RegistryBatch", eventId(batch).toHexString(), "requested", "3");
    assert.fieldEquals("RegistryBatch", eventId(batch).toHexString(), "changed", "1");
    assert.fieldEquals("RegistryBatch", eventId(batch).toHexString(), "skipped", "2");
    assert.fieldEquals("Asset", ASSET.toHexString(), "registered", "false");
    assert.fieldEquals("Asset", ASSET.toHexString(), "unregistrationCount", "1");
    assert.fieldEquals("Asset", ASSET.toHexString(), "marketCount", "1");
    assert.fieldEquals("Protocol", "COOK", "registeredAssetCount", "0");
    assert.entityCount("AssetStatusChange", 2);
    assert.entityCount("Market", 1);
  });
});
