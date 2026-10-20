# 使用与查询

## 1. 生成 manifest

当前 97 网络直接运行 `npm run prepare:manifest`，默认从 `../deployments/core/deployment.json` 导入已验证的 Gateway。部署其他报告时显式传 `--deployment` / `--network`；以下 JSON 是使用 `--config` 手工指定时的格式，不会被默认命令自动读取。

每个部署配置需要以下字段：

```json
{
  "network": "chapel",
  "chainId": 97,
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

各数据源应使用自己的部署区块。`poolManagerStartBlock` 使用 Factory 部署区块即可，因为此前不可能存在 COOK 市场；不要使用共享 PoolManager 自身的早期部署区块，否则会扫描大量无关 V4 事件。四个起始区块均须明确提供。

可选 Stove Gateway 在上述 JSON 中同时增加 `stoveGateway`（地址）与 `stoveGatewayStartBlock`（Gateway 自己的部署区块）。两个字段一起省略时不添加数据源，保持现有 Core 配置兼容；不能只提供其中一个。使用部署报告时，脚本自动读取可选的 `contracts.stoveGateway.address/deployedAtBlock`，且要求 `router`、`owner`、`initialAssetToken` 都是有效非零地址，`initialAssetSupported` 是布尔值，`verification.stoveGatewayBindingsMatched: true`。管理员可以合法移除初始资产，因此 `initialAssetSupported: false` 也可导入。旧的单资产或固定双资产 Gateway 报告会被拒绝。手工配置的 Gateway 也必须是发出 `AssetSupportUpdated` 的白名单版本。起始区块须覆盖构造函数的 `OwnershipTransferred` 与初始 `AssetSupportUpdated`，以初始化 owner 和白名单。

配置第二个结算资产时，部署器先以部署者作为 `constructorOwner`，再放行 `additionalAssetToken` 并转给配置的最终 owner。Subgraph 从 Gateway 构造区块逐事件恢复这个过程，不应把起始区块改成最后一次管理交易的区块。当前 `make fork-test` 只用 USDT 买入 2 股 TSLAs；USDC 虽已放行，其成交计数和成交量仍为零，白名单状态不代表 Stove 测试网支持其报价。

```bash
npm run check
npm run prepare:manifest -- --config config/bsc-testnet.json
npm run codegen
npm run build
```

只接受已完成且验证通过的 `schemaVersion: 3` COOK 部署报告。报告须含 `contracts.cookFactory/cookCore/assetRegistry` 的地址与 `deployedAtBlock`、当前 `contracts.assetRegistry.admin`，以及 `configuration.poolManager/issuanceFeeRecipient/tradeFeeRecipient`、`currentFeeRecipients.issuanceFeeRecipient/tradeFeeRecipient` 和 `verification.feeRecipientsVerified: true` 和 `verification.assetRegistryAdminVerified: true`。configuration 记录初始收款人，currentFeeRecipients 记录报告生成时链上当前值；Registry admin 字段同样为当前值。合法换址和管理员转让后允许与初始部署账户不同：

```bash
npm run prepare:manifest -- \
  --deployment ../deployments/core/deployment.json \
  --network chapel
npm run codegen
npm run build
```

[The Graph 官方网络表](https://github.com/graphprotocol/networks-registry/blob/main/docs/networks-table.md)与 [Goldsky Subgraphs 配置](https://docs.goldsky.com/chains/bsc#subgraphs)一致：`bsc` 对应 chain ID 56，`chapel` 对应 chain ID 97。`--deployment` 仅支持这两者并校验链；旧输入 `bsc-testnet` 作为 `chapel` 的别名接受，该别名在输出中统一为 `chapel`，其他网络会被拒绝。配置文件名 `bsc-testnet.json` 无需更改。
`--config` 的网络从 JSON 读取，不能同时传 `--network`。手工 JSON 中的旧别名同样归一化；其他自定义网络名保持原样。配置提供 `chainId` 时，已知网络必须匹配，`bsc` / 97 和 `chapel` / 56 均会被拒绝。
四个选项均支持 `--option=value`；
未知选项、缺少选项值和空输出路径会在读取配置或写文件前失败，避免误用测试配置覆盖正式 manifest。
自定义 `--output` 只允许根目录下的文件名或同目录绝对路径；嵌套和外部目录会在写入前拒绝。
manifest 的 `file` 引用相对其所在目录解析，因此应与 schema、ABI 和 mapping 保持共同根目录。

渲染脚本拒绝零地址、非法地址、负数区块、未完成或验证失败的部署报告、已知网络与 chain ID 不匹配以及未解析模板值。旧报告 schema、旧 `config` / 合约字段和缺少验证记录的报告不被接受。测试统一使用独立的 `tests/manifest.fixture.json`，通过 `npm run check` 完成，不读取旧部署地址；该命令生成独立的 `subgraph.fixture.yaml`，Matchstick 只读取该测试 manifest，测试构建写入 `build/fixture/`；部署用 `subgraph.yaml` 保持不变。

## 2. 部署

先确认索引服务支持 BSC Testnet（chain ID 97）；自建 graph-node 须显式配置 `chapel` RPC，与 manifest 网络名一致。模板中的占位地址必须替换为公网部署清单，不能使用本地 fork 地址。支持该网络的托管服务可按其项目流程发布，例如：

```bash
npx graph auth <DEPLOY_KEY>
npx graph deploy <SUBGRAPH_SLUG> subgraph.yaml --version-label <VERSION>
```

部署后先检查：

1. `Protocol(id: "COOK")` 的 Factory、Core、Registry、PoolManager、SwapExecutor、issuanceFeeRecipient 和 tradeFeeRecipient 与发布清单一致；
2. `registeredAssetCount` 与链上 Registry 当前状态一致；
3. 最新 Market 的 token、paired asset、poolId 和权重与 Core 一致；
4. 最近一笔用户交易同时存在 `Swap` 和 `PoolSwap`；
5. Subgraph 的 indexed block 已越过验证用交易区块。

## 3. GraphQL 查询

### 全局收款人、发行费账本与换址历史

```graphql
query FeeRecipients {
  protocol(id: "COOK") {
    issuanceFeeRecipient
    tradeFeeRecipient
    nativeIssuanceFee
    nativeIssuanceFeesAccrued
    cumulativeIssuanceFeesClaimed
    feeRecipientChanges(orderBy: blockNumber, orderDirection: desc) {
      feeType
      previousRecipient
      newRecipient
      transactionHash
      logIndex
      blockNumber
      timestamp
    }
  }
  issuanceFeeClaims(orderBy: blockNumber, orderDirection: desc) {
    beneficiary
    amount
    transactionHash
    logIndex
    blockNumber
  }
}
```

发行费由 Factory 的当前 `issuanceFeeRecipient` 调用 `claimIssuanceFees()` 领取；平台交易费可由任何人调用 `Core.claimPlatformTradeFees(token)`，但只支付给 Factory 的当前 `tradeFeeRecipient`。各自当前收款人调用对应 setter 一步换址，未领取费用随新地址；Subgraph 用于展示，发交易前须从 Factory 实时核对地址。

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

### Stove 买卖历史与 Gateway 状态

```graphql
query StoveTrades($account: Bytes!, $gateway: Bytes!) {
  stoveGateway(id: $gateway) {
    router
    owner
    paused
    tradeCount
    buyCount
    sellCount
    assets {
      assetToken
      supported
      tradeCount
      buyCount
      sellCount
      cumulativeAssetVolume
    }
    supportedAssets: assets(where: { supported: true }) {
      assetToken
    }
    assetSupportChanges(orderBy: blockNumber, orderDirection: desc) {
      assetToken
      supported
      transactionHash
      logIndex
      blockNumber
      timestamp
    }
  }
  stoveTrades(
    first: 100
    orderBy: timestamp
    orderDirection: desc
    where: { caller: $account, gateway: $gateway }
  ) {
    quoteId
    assetToken
    stockToken
    isBuy
    inputToken
    outputToken
    amountInSpent
    amountOutReceived
    amountRefunded
    feeAmount
    feeToken
    transactionHash
    logIndex
    blockNumber
    timestamp
  }
}
```

`StoveTrade` 使用实际结算额，独立于 COOK `Swap` 与 K 线。`assets` 包含已移除资产的历史统计，`supportedAssets` 只返回当前白名单；移除后买卖均禁止，但历史不删除。`StoveGatewayAsset.cumulativeAssetVolume` 只表示一个 Gateway 的某一种结算资产 raw volume，不同资产之间不能直接相加。`stoveTrades` 可在 `where` 中加 `assetToken` 过滤；结算资产及 stock token 的精度、名称与 symbol 需从对应 ERC-20 查询。Subgraph 不提供可执行 Stove 报价或签名；报价仍由 Stove 服务提供，发交易前应实时核对 chain ID、有效期、Gateway 暂停状态、`isSupportedAsset(asset)`、余额和 allowance。白名单启用不代表 Stove 在该链一定支持该资产结算。

`feeAmount/feeToken` 来自同交易 receipt 中唯一匹配的 Router 成交日志；`null` 表示缺少可核验费用证据，不能转换为零。Gateway handler 的 `receipt: true` 由 graph-node 取得回执，不依赖后端存过报价，也兼容智能钱包 multicall。

完整历史回放使用固定区块快照与 ID keyset 分页，不能重复抓取按 timestamp 排序的前 100 条。首轮读取 `_meta` 固定 `deployment` 与 block hash，后续每页传入同一个 `Block_height`（例如 `{ "hash": "0x..." }），`cursor` 初始 `"0x"`，之后为上一页最后一条 `id`；空页结束。

```graphql
query StoveTradePage($gateway: Bytes!, $cursor: Bytes!, $snapshot: Block_height!) {
  _meta(block: $snapshot) { deployment block { number hash } }
  stoveTrades(first: 500, orderBy: id, orderDirection: asc, block: $snapshot,
    where: { gateway: $gateway, id_gt: $cursor }) {
    id quoteId caller stockToken isBuy assetToken
    amountInSpent amountOutReceived amountRefunded feeAmount feeToken
    transactionHash logIndex blockNumber timestamp
  }
}
```

每页都校验 deployment 与快照 hash；provider 无法提供该快照时重新选择快照或换可用节点，不能跨部署拼接分页。ID 包含 transaction hash 与 log index，因此同一区块、同一 timestamp 或同交易多笔成交不会丢失。`prune: auto` 清理旧版可变状态，不会把当前保存的不可变成交实体只保留为最近一页。

## 4. 前端与后端职责

适合直接从 Subgraph 读取：市场发现、排序、历史成交、K 线、holder 列表、累计收入、回购历史、白名单历史。

必须在发交易前从 RPC/合约实时读取：

- `Factory.nativeIssuanceFee()`、`creatorNonce()`、`previewCreation()`；
- `Core.previewExactInput()`、`buybackBounds()`、`pendingHolderDividends()`；
- `Core.consultTwap()`、`observation()`、`accounting()` 和 `pairedAssetLiability()`；
- `Factory.nativeIssuanceFeesAccrued()`、`issuanceFeeRecipient()`、`tradeFeeRecipient()`；
- PoolManager/StateView 的当前 slot0（执行或风控依赖当前价格时）；
- ERC-20 balance/allowance（用于交易前校验时）；
- deadline、slippage 和 `sqrtPriceLimitX96`。

推荐后端把 Subgraph 用作检索层，把 RPC 合约读取用作最终执行前的权威层。
Subgraph 的 Registry、市场和余额状态只有在索引头追上目标区块后才可用于展示，不能直接作为交易授权或风控判断。
