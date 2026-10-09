import { Address, BigDecimal, BigInt, ethereum, store } from "@graphprotocol/graph-ts";
import { assert, beforeEach, clearStore, createMockedFunction, describe, test } from "matchstick-as/assembly/index";
import { handleMarketCreated, handleIssuanceFeesClaimed, handleIssuanceFeeRecipientChanged, handleTradeFeeRecipientChanged } from "../src/factory";
import { IssuanceFeesClaimed, IssuanceFeeRecipientChanged, TradeFeeRecipientChanged } from "../generated/CookFactory/CookFactory";
import { handleTransfer } from "../src/token";
import { handlePoolSwap, handleModifyLiquidity } from "../src/pool-manager";
import { handleSwapExecuted, handleHolderDividendsClaimed, handleBuybackExecuted, handleCreatorRewardsAccrued, handleCreatorIncomeClaimed } from "../src/core";
import { SwapExecuted, HolderDividendsClaimed, BuybackExecuted, CreatorRewardsAccrued, CreatorIncomeClaimed } from "../generated/CookCore/CookCore";
import { eventId } from "../src/common";
import { handleAssetRegistered, handleAssetUnregistered, handleAssetsRegistered } from "../src/registry";
import { AssetRegistered, AssetUnregistered, AssetsRegistered } from "../generated/CookAssetRegistry/CookAssetRegistry";
import { ASSET, CORE, FACTORY, MANAGER, OTHER, POOL, REGISTRY, TOKEN, USER, baseEvent, marketCreated, mockContracts, mockAccounting, modifyLiquidity, poolSwap, transfer, uint } from "./fixtures";

describe("actual event handlers", () => {
  beforeEach(() => { clearStore(); mockContracts(); });

  test("creation uses canonical address ordering and config before computing price", () => {
    handleMarketCreated(marketCreated());
    assert.fieldEquals("Pool", POOL.toHexString(), "currency0", TOKEN.toHexString());
    assert.fieldEquals("Pool", POOL.toHexString(), "currency1", ASSET.toHexString());
    assert.fieldEquals("Market", TOKEN.toHexString(), "initialPricePairedPerMeme", "1");
    assert.fieldEquals("Market", TOKEN.toHexString(), "tradeFeeBps", "100");
    assert.fieldEquals("Asset", ASSET.toHexString(), "currentLiability", "97");
    assert.fieldEquals("Pool", POOL.toHexString(), "liquidityChangeCount", "1");
    assert.entityCount("LiquidityChange", 1);
    assert.entityCount("PendingMarket", 0);
  });

  test("creation records independent recipients and the issuance fee ledger", () => {
    handleMarketCreated(marketCreated());
    assert.fieldEquals("Protocol", "COOK", "issuanceFeeRecipient", USER.toHexString());
    assert.fieldEquals("Protocol", "COOK", "tradeFeeRecipient", OTHER.toHexString());
    assert.fieldEquals("Protocol", "COOK", "nativeIssuanceFeesAccrued", "10");
  });

  test("recipient changes initialize and update protocol immediately without a market", () => {
    const issuance = changetype<IssuanceFeeRecipientChanged>(baseEvent(FACTORY, 1));
    issuance.parameters = recipientParameters(Address.zero(), USER);
    handleIssuanceFeeRecipientChanged(issuance);
    const trade = changetype<TradeFeeRecipientChanged>(baseEvent(FACTORY, 2));
    trade.parameters = recipientParameters(Address.zero(), OTHER);
    handleTradeFeeRecipientChanged(trade);
    assert.fieldEquals("Protocol", "COOK", "issuanceFeeRecipient", USER.toHexString());
    assert.fieldEquals("Protocol", "COOK", "tradeFeeRecipient", OTHER.toHexString());

    const nextIssuance = changetype<IssuanceFeeRecipientChanged>(baseEvent(FACTORY, 3));
    nextIssuance.parameters = recipientParameters(USER, OTHER);
    handleIssuanceFeeRecipientChanged(nextIssuance);
    const nextTrade = changetype<TradeFeeRecipientChanged>(baseEvent(FACTORY, 4));
    nextTrade.parameters = recipientParameters(OTHER, USER);
    handleTradeFeeRecipientChanged(nextTrade);
    assert.fieldEquals("Protocol", "COOK", "issuanceFeeRecipient", OTHER.toHexString());
    assert.fieldEquals("Protocol", "COOK", "tradeFeeRecipient", USER.toHexString());
    assert.fieldEquals("FeeRecipientChange", eventId(nextIssuance).toHexString(), "feeType", "ISSUANCE");
    assert.fieldEquals("FeeRecipientChange", eventId(nextIssuance).toHexString(), "previousRecipient", USER.toHexString());
    assert.fieldEquals("FeeRecipientChange", eventId(nextIssuance).toHexString(), "newRecipient", OTHER.toHexString());
    assert.fieldEquals("FeeRecipientChange", eventId(nextTrade).toHexString(), "feeType", "TRADE");
    assert.entityCount("FeeRecipientChange", 4);
    assert.entityCount("Market", 0);
  });

  test("issuance claims retain the paid recipient when its callback changes the address", () => {
    handleMarketCreated(marketCreated());
    const change = changetype<IssuanceFeeRecipientChanged>(baseEvent(FACTORY, 11));
    change.parameters = recipientParameters(USER, OTHER);
    handleIssuanceFeeRecipientChanged(change);
    createMockedFunction(FACTORY, "nativeIssuanceFeesAccrued", "nativeIssuanceFeesAccrued():(uint256)").returns([uint(0)]);
    const claim = changetype<IssuanceFeesClaimed>(baseEvent(FACTORY, 12));
    claim.parameters = [
      new ethereum.EventParam("beneficiary", ethereum.Value.fromAddress(USER)),
      new ethereum.EventParam("amount", uint(10))
    ];
    handleIssuanceFeesClaimed(claim);
    assert.fieldEquals("Protocol", "COOK", "issuanceFeeRecipient", OTHER.toHexString());
    assert.fieldEquals("Protocol", "COOK", "nativeIssuanceFeesAccrued", "0");
    assert.fieldEquals("Protocol", "COOK", "cumulativeIssuanceFeesClaimed", "10");
    assert.fieldEquals("IssuanceFeeClaim", eventId(claim).toHexString(), "beneficiary", USER.toHexString());
  });

  test("missing optional asset symbol does not change six-decimal prices", () => {
    mockContracts(true, 6);
    createMockedFunction(ASSET, "symbol", "symbol():(string)").reverts();
    handleMarketCreated(marketCreated());
    handlePoolSwap(poolSwap(2, 20, 12));
    assert.fieldEquals("Asset", ASSET.toHexString(), "metadataResolved", "false");
    assert.fieldEquals("Asset", ASSET.toHexString(), "decimalsResolved", "true");
    assert.fieldEquals("Market", TOKEN.toHexString(), "initialPricePairedPerMeme", "1000000000000");
    assertPrice("Market", TOKEN.toHexString(), "currentPricePairedPerMeme", "4000000000000");
  });

  test("launch at the upper tick has zero active liquidity and signed changes remain correct", () => {
    mockContracts(false);
    handleMarketCreated(marketCreated(false));
    assert.fieldEquals("Pool", POOL.toHexString(), "liquidity", "0");
    handleModifyLiquidity(modifyLiquidity(20, -60, 60, 12));
    handleModifyLiquidity(modifyLiquidity(-5, -60, 60, 13));
    assert.fieldEquals("Market", TOKEN.toHexString(), "activeLiquidity", "15");
    assert.fieldEquals("Pool", POOL.toHexString(), "liquidity", "15");
    handlePoolSwap(poolSwap(2, 20, 14));
    assertPrice("Market", TOKEN.toHexString(), "currentPricePairedPerMeme", "0.25");
  });

  test("creation-block replay does not count the initial mint and tail twice", () => {
    handleMarketCreated(marketCreated());
    handleTransfer(transfer(Address.zero(), FACTORY, 1000, 0));
    handleTransfer(transfer(FACTORY, CORE, 993, 2));
    handleTransfer(transfer(CORE, MANAGER, 993, 4));
    handleTransfer(transfer(FACTORY, Address.zero(), 7, 5));
    handleTransfer(transfer(MANAGER, USER, 100, 12));
    handleTransfer(transfer(USER, Address.zero(), 10, 13));
    assert.fieldEquals("Market", TOKEN.toHexString(), "totalSupply", "983");
    assert.fieldEquals("Market", TOKEN.toHexString(), "cumulativeBurned", "17");
    assert.fieldEquals("Market", TOKEN.toHexString(), "eligibleSupply", "90");
    assert.fieldEquals("Holder", TOKEN.concat(MANAGER).toHexString(), "balance", "893");
    assert.fieldEquals("Holder", TOKEN.concat(USER).toHexString(), "balance", "90");
    assert.fieldEquals("Market", TOKEN.toHexString(), "holderCount", "1");
    assert.entityCount("TokenTransfer", 6);
  });

  test("same-block zero crossings and self transfers keep balances/counts exact", () => {
    handleMarketCreated(marketCreated());
    handleTransfer(transfer(MANAGER, USER, 100, 12));
    handleTransfer(transfer(USER, OTHER, 100, 13));
    handleTransfer(transfer(OTHER, USER, 40, 14));
    handleTransfer(transfer(USER, USER, 10, 15));
    handleTransfer(transfer(USER, OTHER, 40, 16));
    assert.fieldEquals("Holder", TOKEN.concat(USER).toHexString(), "balance", "0");
    assert.fieldEquals("Holder", TOKEN.concat(OTHER).toHexString(), "balance", "100");
    assert.fieldEquals("Market", TOKEN.toHexString(), "eligibleSupply", "100");
    assert.fieldEquals("Market", TOKEN.toHexString(), "holderCount", "1");
    assert.fieldEquals("Protocol", "COOK", "holderCount", "1");
    mockAccounting(45);
    handleTransfer(transfer(OTHER, OTHER, 0, 1, 101));
    assert.fieldEquals("Market", TOKEN.toHexString(), "holderCollecting", "45");
  });

  test("static holder claim before dynamic Transfer replay is preserved", () => {
    handleMarketCreated(marketCreated());
    const claim = changetype<HolderDividendsClaimed>(baseEvent(CORE, 20));
    claim.parameters = [
      new ethereum.EventParam("token", ethereum.Value.fromAddress(TOKEN)),
      new ethereum.EventParam("holder", ethereum.Value.fromAddress(USER)),
      new ethereum.EventParam("amount", uint(8))
    ];
    handleHolderDividendsClaimed(claim);
    handleTransfer(transfer(MANAGER, USER, 100, 12));
    assert.fieldEquals("Holder", TOKEN.concat(USER).toHexString(), "cumulativeDividendsClaimed", "8");
    assert.fieldEquals("Holder", TOKEN.concat(USER).toHexString(), "balance", "100");
    assert.fieldEquals("Protocol", "COOK", "holderCount", "1");
  });

  test("two user swaps and buyback in one block retain event-point prices and separate volume", () => {
    handleMarketCreated(marketCreated());
    handlePoolSwap(poolSwap(2, 20, 12));
    const first = userSwap(13);
    handleSwapExecuted(first);
    handlePoolSwap(poolSwap(3, 30, 14));
    handleSwapExecuted(userSwap(15));
    handlePoolSwap(poolSwap(4, 40, 16)); // Buyback: no user SwapExecuted.
    assertPrice("Swap", eventId(first).toHexString(), "pricePairedPerMemeAfter", "4");
    assert.fieldEquals("Swap", eventId(first).toHexString(), "tickAfter", "20");
    assertPrice("Market", TOKEN.toHexString(), "currentPricePairedPerMeme", "16");
    assert.fieldEquals("Market", TOKEN.toHexString(), "observationTickAfter", "120");
    const day = TOKEN.toHexString() + "-1";
    assertPrice("MarketDayData", day, "open", "4");
    assertPrice("MarketDayData", day, "high", "16");
    assertPrice("MarketDayData", day, "close", "16");
    assert.fieldEquals("MarketDayData", day, "poolSwapCount", "3");
    assert.fieldEquals("MarketDayData", day, "swapCount", "2");
    assert.fieldEquals("MarketDayData", day, "tradeFees", "2");
  });

  test("buyback event keeps its remaining budget without overwriting the block-final snapshot", () => {
    handleMarketCreated(marketCreated());
    const event = changetype<BuybackExecuted>(baseEvent(CORE, 20));
    event.parameters = [
      new ethereum.EventParam("token", ethereum.Value.fromAddress(TOKEN)),
      new ethereum.EventParam("caller", ethereum.Value.fromAddress(USER)),
      new ethereum.EventParam("spent", uint(10)),
      new ethereum.EventParam("burned", uint(20)),
      new ethereum.EventParam("remainingBudget", uint(70))
    ];
    mockAccounting(17, 90); // A later same-block transfer redirects another 20.
    handleBuybackExecuted(event);
    assert.fieldEquals("Market", TOKEN.toHexString(), "buybackBudget", "90");
    assert.fieldEquals("Buyback", eventId(event).toHexString(), "remainingBudget", "70");
  });

  test("Creator settlement and claim index both assets without counting a MEME burn", () => {
    handleMarketCreated(marketCreated());
    const accrued = changetype<CreatorRewardsAccrued>(baseEvent(CORE, 30));
    accrued.parameters = [
      new ethereum.EventParam("token", ethereum.Value.fromAddress(TOKEN)),
      new ethereum.EventParam("pairedAmount", uint(10)),
      new ethereum.EventParam("memeAmount", uint(2))
    ];
    handleCreatorRewardsAccrued(accrued);
    assert.fieldEquals("Market", TOKEN.toHexString(), "cumulativeLaunchRevenue", "10");
    assert.fieldEquals("Market", TOKEN.toHexString(), "cumulativeCreatorMemeRevenue", "2");
    assert.fieldEquals("LaunchSettlement", eventId(accrued).toHexString(), "memeRevenue", "2");
    assert.fieldEquals("Market", TOKEN.toHexString(), "cumulativeBurned", "7");

    const claimed = changetype<CreatorIncomeClaimed>(baseEvent(CORE, 31));
    claimed.parameters = [
      new ethereum.EventParam("token", ethereum.Value.fromAddress(TOKEN)),
      new ethereum.EventParam("creator", ethereum.Value.fromAddress(USER)),
      new ethereum.EventParam("pairedAmount", uint(10)),
      new ethereum.EventParam("memeAmount", uint(2))
    ];
    handleCreatorIncomeClaimed(claimed);
    assert.fieldEquals("Market", TOKEN.toHexString(), "cumulativeCreatorPairedClaimed", "10");
    assert.fieldEquals("Market", TOKEN.toHexString(), "cumulativeCreatorMemeClaimed", "2");
    assert.fieldEquals("CreatorIncomeClaim", eventId(claimed).toHexString(), "creator", USER.toHexString());
  });

  test("registry duplicate batch, removal and re-registration preserve existing markets", () => {
    handleMarketCreated(marketCreated());
    const registered = changetype<AssetRegistered>(baseEvent(REGISTRY, 21));
    registered.parameters = [new ethereum.EventParam("asset", ethereum.Value.fromAddress(ASSET))];
    handleAssetRegistered(registered);
    const batch = changetype<AssetsRegistered>(baseEvent(REGISTRY, 22));
    batch.parameters = [new ethereum.EventParam("requested", uint(2)), new ethereum.EventParam("added", uint(0)), new ethereum.EventParam("skipped", uint(2))];
    handleAssetsRegistered(batch);
    assert.fieldEquals("Protocol", "COOK", "registeredAssetCount", "1");
    const removed = changetype<AssetUnregistered>(baseEvent(REGISTRY, 23));
    removed.parameters = registered.parameters;
    handleAssetUnregistered(removed);
    assert.fieldEquals("Asset", ASSET.toHexString(), "registered", "false");
    assert.fieldEquals("Protocol", "COOK", "registeredAssetCount", "0");
    registered.logIndex = BigInt.fromI32(24);
    handleAssetRegistered(registered);
    assert.fieldEquals("Asset", ASSET.toHexString(), "marketCount", "1");
    assert.fieldEquals("Asset", ASSET.toHexString(), "registrationCount", "2");
    assert.fieldEquals("Asset", ASSET.toHexString(), "unregistrationCount", "1");
    assert.entityCount("AssetStatusChange", 3);
    assert.entityCount("Market", 1);
  });
});

function assertPrice(type: string, id: string, field: string, expected: string): void {
  // Graph BigDecimal has 34 significant digits; preserve exact raw sqrtPrice separately.
  const actual = store.get(type, id)!.get(field)!.toBigDecimal();
  let relative = actual.div(BigDecimal.fromString(expected)).minus(BigDecimal.fromString("1"));
  if (relative.lt(BigDecimal.zero())) relative = relative.times(BigDecimal.fromString("-1"));
  assert.assertTrue(relative.lt(BigDecimal.fromString("0.000000000000000000000000000001")));
}

function userSwap(log: i32): SwapExecuted {
  const event = changetype<SwapExecuted>(baseEvent(CORE, log));
  event.parameters = [
    new ethereum.EventParam("token", ethereum.Value.fromAddress(TOKEN)),
    new ethereum.EventParam("payer", ethereum.Value.fromAddress(USER)),
    new ethereum.EventParam("recipient", ethereum.Value.fromAddress(USER)),
    new ethereum.EventParam("buyMeme", ethereum.Value.fromBoolean(true)),
    new ethereum.EventParam("actualAmountIn", uint(21)),
    new ethereum.EventParam("amountOut", uint(10)),
    new ethereum.EventParam("cookFee", uint(1)),
    new ethereum.EventParam("unusedAmountIn", uint(0))
  ];
  return event;
}

function recipientParameters(previousRecipient: Address, newRecipient: Address): ethereum.EventParam[] {
  return [
    new ethereum.EventParam("previousRecipient", ethereum.Value.fromAddress(previousRecipient)),
    new ethereum.EventParam("newRecipient", ethereum.Value.fromAddress(newRecipient))
  ];
}
