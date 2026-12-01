# Cook.fun V1 subgraph

Public releases read contract addresses, block numbers, and the Goldsky network name from `deployment/<chainId>/deployment.json`. The Factory, Vault, and PoolManager data sources start at the Factory creation block. The Policy data source starts at its own deployment block. Existing fork manifests that provide only `blockNumber` use that value as the start block. The local BSC fork uses the Graph network alias `bsc` and chain ID 31337 in the data source context.

Set `COOK_CHAIN_ID` in the root `.env` and run `make subgraph-render` to generate `subgraph/v1/subgraph.yaml` for inspection. `make subgraph-release-build` renders the selected chain's manifest in a separate container and exports the Goldsky-ready package to `deployment/<chainId>/subgraph/`. Use `chapel` for testnet and `bsc` for mainnet. [Public release instructions](../../deployment/README.md)

```sh
make subgraph-check
```

The container uses Graph Node Dev `gnd` v0.45.0, AssemblyScript 0.19.23, and Linux amd64 Matchstick 0.6.0. Only processes that interact with the live fork need credentials. The mapping container can run with networking disabled.

To inspect an actual deployment manually, run the following commands from the repository root on a host with matching tool versions. Generated files go under `subgraph/v1/`.

```sh
node subgraph/v1/render.mjs temp/cook-v1-run-…/deployment.json
cd subgraph/v1
export PATH="../node_modules/.bin:$PATH"
gnd codegen subgraph.yaml --output-dir generated
gnd build subgraph.yaml --output-dir build
```

The [four-way reconciliation queries](reconcile.graphql) pin all entities to a specified `_meta.block.hash`. The verifier paginates each collection by entity ID, with up to 1,000 records per page. It checks each log's identity, ledger entries, and TWAB checkpoints, then compares roles and weights against RPC state at the same block. Projects created directly through the Factory also carry the full on-chain parameters. The integration layer supplies off-chain valuation data such as FDV.

- `LaunchCreated` stores the ordered `Launch.stocks` and seeds the constructor mint for the dynamic Token template. The template skips the corresponding mint Transfer in the creation transaction and processes subsequent deposits into the position, the initial buy, claims, and transfers in log order. `MemeBurned` updates supply and cumulative burns separately.
- `PoolRegistered` seeds the original position's initial liquidity L. PoolManager `Swap` events determine pool volume, price, and active liquidity. Subsequent `ModifyLiquidity` events update active L at the current tick. `CompoundExecuted` updates the original NFT's liquidity.
- `FeesHarvested` accumulates the actual amounts received in both currencies. `RevenueAllocated` records allocation increments, rounding balances, and budgets by purpose. Payout, compounding, and buyback events deduct spending. Use the same-block RPC value of `assetBacking` to account for direct transfers to the Vault.
- Query raw stock token units for each pool and raw MEME units aggregated by project. USD volume defaults to null. The integration can estimate it from off-chain prices keyed by token address at the time of each trade. The index retains the timestamp, block hash, `sender` of the official call, and log index.
- `Holder` and `RewardCheckpoint` support point-in-time verification. Query matured, projected, and claimed rewards and budgets separately. To verify an exact historical claimable amount, read `CookV1Policy.dividendClaimable` at the same block.

## Sell History

`sellCount` counts swaps with `isBuy: false` and a negative raw delta on the MEME side. Filter by `amount0_lt` if MEME is `currency0`, or `amount1_lt` if MEME is `currency1`. The query below reads the pool counts and the latest 100 sells at the same block. `$pool` is the pool ID, and `$meme` is the pool's `launch.id`.

```graphql
query PoolSells($pool: Bytes!, $meme: Bytes!, $hash: Bytes!) {
  launchPool(id: $pool, block: { hash: $hash }) {
    sellCount
    swapCount
  }
  swaps(
    first: 100
    orderBy: blockNumber
    orderDirection: desc
    block: { hash: $hash }
    where: {
      or: [
        { pool: $pool, isBuy: false, pool_: { currency0: $meme }, amount0_lt: "0" }
        { pool: $pool, isBuy: false, pool_: { currency1: $meme }, amount1_lt: "0" }
      ]
    }
  ) {
    txHash
    logIndex
    blockNumber
    stockAmount
    memeAmount
  }
}
```

`swapCount` includes every native Swap event indexed for the pool, including events where both `amount0` and `amount1` are zero. The index records these zero-amount swaps in the history and updates price, tick, and active L. Trade volume and the buy and sell counts stay the same.

## Stove Stock Token Minting and Redemption

New releases on chains 56 and 97 automatically add a static `CookStoveGateway` data source and backfill from the registered creation blocks, `130029577` and `137170160`, respectively. Cook data sources retain their original start blocks. Local chain 31337 and other unregistered chains enable only the Cook data sources. `make subgraph-check` generates gateway bindings using a separate Chapel build fixture.

The gateway's `TradeExecuted` event populates `StoveTrade`. Query the event's `caller` to find activity for either an externally owned or contract wallet. The ID combines the block hash, transaction hash, and log index. A transaction can contain multiple trades. The query accepts both directions. Set `isBuy` to `true` for mints and `false` for redemptions.

```graphql
query StoveTradesByCaller($caller: Bytes!, $isBuy: Boolean!) {
  stoveTrades(
    first: 100
    orderBy: blockNumber
    orderDirection: desc
    where: { caller: $caller, isBuy: $isBuy }
  ) {
    id
    chainId
    gateway { id }
    quoteId
    stockToken
    inputToken
    outputToken
    amountInSpent
    amountOutReceived
    amountRefunded
    settlementToken
    settlementAmount
    stockAmount
    blockNumber
    txHash
    logIndex
  }
}
```

Example variables are `{"caller":"0x0000000000000000000000000000000000000001","isBuy":true}`. Replace the example address with the target wallet.

| Direction | Settlement token and amount | Stock token amount |
| --- | --- | --- |
| Mint | `amountInSpent` of `inputToken` | `amountOutReceived` |
| Redeem | `amountOutReceived` of `outputToken` | `amountInSpent` |

All amounts use raw on-chain integers. Refunds are always denominated in `inputToken`. Identify each token by address and use its decimals for display. `TradeExecuted` reports the amounts spent, received, and refunded. The ABI has no separate Stove fee field. Cook volume and ledgers continue to use events from their own PoolManager, Vault, and other contracts.

```graphql
query StoveGatewayStatus($gateway: Bytes!) {
  stoveGateway(id: $gateway) {
    chainId
    router
    owner
    paused
    mintCount
    redeemCount
    assets(first: 100, where: { supported: true }) {
      assetToken
      supported
      mintAmountIn
      redeemAmountOut
    }
  }
}
```

Use `{"gateway":"0xb168fb11f4293426acd5079374545d3d1b2f5d8e"}` on mainnet and `{"gateway":"0xbefc4f4e5cced427d883ffbc9bec1d0641e5ce69"}` on testnet. Remove the `supported` filter to query historical assets. The two amount fields track the cumulative amounts spent on mints and received from redemptions per settlement token. `stoveGatewayChanges` records allowlist, ownership, pause, and resume changes by log. [Public registry](../../deployment/stove-gateways.json)
