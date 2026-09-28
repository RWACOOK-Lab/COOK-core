# 使用与查询

## 1. 生成 manifest

每个部署配置需要以下字段：

```json
{
  "network": "bsc",
  "factory": "0x...",
  "core": "0x...",
  "assetRegistry": "0x...",
  "poolManager": "0x...",
  "factoryStartBlock": 12345681,
  "coreStartBlock": 12345680,
  "registryStartBlock": 12345670,
  "poolManagerStartBlock": 12345681
}
```

各数据源应使用自己的部署区块。`poolManagerStartBlock` 使用 Factory 部署区块即可，因为此前不可能存在 COOK 市场；不要使用共享 PoolManager 自身的早期部署区块，否则会扫描大量无关 V4 事件。为兼容简单配置，也可以只提供一个 `startBlock` 作为所有字段的回退值。

```bash
npm run prepare:manifest -- --config config/bsc.json
npm run check
```

正式 COOK 部署报告含 `contracts.*.address`、`deployedAtBlock` 和 `configuration.poolManager` 时，可直接生成：

```bash
npm run prepare:manifest -- \
  --deployment ../deployments/core/deployment.json \
  --network bsc
```

渲染脚本拒绝零地址、非法地址、负数区块、未完成或验证失败的部署报告、已知网络与 chain ID 不匹配以及未解析模板值。只有本地旧 fixture 没有 `verification` 时才可显式添加 `--allow-unverified`；正式部署不得使用该开关。

## 2. 部署

在 Subgraph Studio 创建项目后：

```bash
npx graph auth <DEPLOY_KEY>
npx graph deploy <SUBGRAPH_SLUG> subgraph.yaml --version-label <VERSION>
```

部署后先检查：

1. `Protocol(id: "COOK")` 的 Factory、Core、Registry、PoolManager、SwapExecutor 和 platform beneficiary 与发布清单一致；
2. `registeredAssetCount` 与链上 Registry 当前状态一致；
3. 最新 Market 的 token、paired asset、poolId 和权重与 Core 一致；
4. 最近一笔用户交易同时存在 `Swap` 和 `PoolSwap`；
5. Subgraph 的 indexed block 已越过验证用交易区块。

## 3. GraphQL 查询

### 白名单资产选择器

```graphql
query RegisteredAssets {
  assets(where: { registered: true }, orderBy: symbol, orderDirection: asc) {
    id
    name
    symbol
    decimals
    metadataResolved
    marketCount
    cumulativeVolume
  }
}
```

### 市场列表

```graphql
query Markets($first: Int = 20, $skip: Int = 0) {
  markets(
    first: $first
    skip: $skip
    orderBy: createdAtTimestamp
    orderDirection: desc
  ) {
    id
    name
    symbol
    pairedAsset { id symbol decimals registered }
    currentPricePairedPerMeme
    actualInitialFdvPaired
    initialPoolValuationPaired
    currentFdvPaired
    totalSupply
    cumulativePairedVolume
    cumulativeTradeFees
    swapCount
    holderCount
    createdAtTimestamp
  }
}
```

生产分页建议使用 `id_gt` 游标而不是很大的 `skip`。

### 市场详情与实时记账快照

```graphql
query Market($token: Bytes!) {
  market(id: $token) {
    id
    poolId
    name
    symbol
    pairedAsset { id name symbol decimals registered }
    creator
    devRecipient
    tradeFeeBps
    holderWeight
    buybackWeight
    devWeight
    currentSqrtPriceX96
    currentTick
    currentPricePairedPerMeme
    activeLiquidity
    totalSupply
    eligibleSupply
    cumulativeBurned
    buybackBudget
    devClaimable
    platformClaimable
    holderCollecting
    holderReleasing
    creatorPairedClaimable
    creatorMemeClaimable
    cumulativeCreatorPairedClaimed
    cumulativeCreatorMemeClaimed
    lastSuccessfulBuyback
    consecutiveBuybacks
  }
}
```

### K 线数据

```graphql
query Candles($market: Bytes!, $from: BigInt!) {
  marketHourDatas(
    first: 168
    orderBy: periodStartUnix
    orderDirection: asc
    where: { market: $market, periodStartUnix_gte: $from }
  ) {
    periodStartUnix
    open
    high
    low
    close
    memeVolume
    pairedVolume
    poolMemeVolume
    poolPairedVolume
    tradeFees
    swapCount
    poolSwapCount
  }
}
```

没有 V4 pool swap 的小时不会生成空 candle，客户端需要按时间轴补空并沿用上一根 close。OHLC 与 `pool*` 字段包含用户交易和协议回购；不带 `pool` 前缀的成交量/计数以及 `tradeFees` 只统计 COOK 用户交易。

### 用户持仓

```graphql
query Portfolio($account: Bytes!) {
  holders(where: { account: $account, balance_gt: "0", isExcluded: false }) {
    balance
    cumulativeDividendsClaimed
    market {
      id
      name
      symbol
      currentPricePairedPerMeme
      pairedAsset { symbol decimals }
    }
  }
}
```

### 用户成交历史

```graphql
query Trades($account: Bytes!) {
  swaps(
    first: 100
    orderBy: timestamp
    orderDirection: desc
    where: { payer: $account }
  ) {
    market { id symbol }
    buyMeme
    amountIn
    amountOut
    memeAmount
    pairedAmount
    cookFee
    pricePairedPerMemeAfter
    transactionHash
    timestamp
  }
}
```

### Registry 审计历史

```graphql
query RegistryHistory($asset: Bytes!) {
  asset(id: $asset) {
    registered
    registrationCount
    unregistrationCount
    statusChanges(orderBy: timestamp, orderDirection: desc) {
      registered
      transactionHash
      blockNumber
      timestamp
    }
  }
  registryAdminChanges(orderBy: timestamp, orderDirection: desc) {
    previousAdmin
    newAdmin
    transactionHash
    timestamp
  }
}
```

## 4. 前端与后端职责

适合直接从 Subgraph 读取：市场发现、排序、历史成交、K 线、holder 列表、累计收入、回购历史、白名单历史。

必须在发交易前从 RPC/合约实时读取：

- `Factory.nativeIssuanceFee()`、`creatorNonce()`、`previewCreation()`；
- `Core.previewExactInput()`、`buybackBounds()`、`pendingHolderDividends()`；
- `Core.consultTwap()`、`observation()`、`accounting()` 和 `pairedAssetLiability()`；
- `Factory.nativePlatformFeesAccrued()`；
- PoolManager/StateView 的当前 slot0（执行或风控依赖当前价格时）；
- ERC-20 balance/allowance（用于交易前校验时）；
- deadline、slippage 和 `sqrtPriceLimitX96`。

推荐后端把 Subgraph 用作检索层，把 RPC 合约读取用作最终执行前的权威层。
Subgraph 的 Registry、市场和余额状态只有在索引头追上目标区块后才可用于展示，不能直接作为交易授权或风控判断。
