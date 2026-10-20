# COOK integration ABIs

`ICookFactory.json`, `ICookCore.json` and `ICookToken.json` are generated from the current public COOK integration interfaces. They exclude PoolManager Hook callbacks, Token/Core accounting callbacks and the Core-only swap executor. `CookStoveGateway.json` is the full standalone gateway ABI; `IStoveRouter.json` describes the external Stove router and its signed quote tuple.

```bash
make abi
make abi-check
```

The same exporter also refreshes the full implementation ABIs and standard ERC-20 interface needed by Subgraph. All copies are checked against current compiler artifacts; there are no compatibility aliases.

Gateway clients approve input tokens to `CookStoveGateway`, then call `trade(quote, stoveSignature, maxAmountIn, minAmountOut)`. Amounts use raw token units, unused input is refunded atomically, and `TradeExecuted` reports actual spend, receipt and refund. The gateway is independent of COOK issuance, pools and fees. Its constructor takes `(router, initialAssetToken, owner)` and enables only the chain’s configured default settlement asset. The router is immutable. The owner can add or remove assets with `setAssetSupported(token, supported)`, including while paused; removal blocks both buy and sell quotes, even previously signed quotes. Clients query `isSupportedAsset(token)` and build asset lists from `AssetSupportUpdated` events, including the constructor’s initial event; there is no on-chain enumeration. Unchanged support updates emit no event. Each quote selects its settlement asset through its signed `assetToken` field; currently supported settlement assets cannot be used as `stockToken`. Asset support does not replace Stove’s per-chain settlement restrictions. The owner can pause trades or transfer ownership but cannot renounce ownership or recover directly transferred funds.

Factory exposes independent global `issuanceFeeRecipient` and `tradeFeeRecipient` addresses, their setters, `nativeIssuanceFeesAccrued`, and `claimIssuanceFees`. Core exposes `claimPlatformTradeFees(token)` and reads its recipient from Factory. Each current recipient can transfer its own role, including all unclaimed and future fees. Creator, Dev and Holder rules are unchanged.

These are source integration ABIs. Public network addresses and bytecode verification belong to an actual deployment report, not to the ABI exports.
