# Cook.fun V1 subgraph

公共发布从 `deployment/<chainId>/deployment.json` 读取地址、区块和 Goldsky 网络名。Factory、Vault、PoolManager 从 Factory 创建块开始；Policy 使用自己的部署块。已有 fork 清单若只有 `blockNumber`，沿用该起始块。本地 BSC fork 的 Graph 网络别名是 `bsc`，数据上下文的 chain ID 是 31337。

在根目录设置 `.env` 的 `COOK_CHAIN_ID` 后，`make subgraph-render` 可查看工作区生成的 `subgraph/v1/subgraph.yaml`。`make subgraph-release-build` 在独立容器内重新渲染相应链的 manifest，导出可交给 Goldsky 的 `deployment/<chainId>/subgraph/`。测试网用 `chapel`，主网用 `bsc`。[公共发布步骤](../../deployment/README.md)

```sh
make subgraph-check
```

容器用 Graph Node Dev `gnd` v0.45.0、AssemblyScript 0.19.23 和 Linux amd64 Matchstick 0.6.0。凭据只用于实际 fork 相关进程，映射容器可断网执行。

在具备同版本工具的宿主手工检查实际部署时，可从仓库根目录执行以下命令。生成文件位于 `subgraph/v1/`。

```sh
node subgraph/v1/render.mjs temp/cook-v1-run-…/deployment.json
cd subgraph/v1
export PATH="../node_modules/.bin:$PATH"
gnd codegen subgraph.yaml --output-dir generated
gnd build subgraph.yaml --output-dir build
```

[四方对账查询](reconcile.graphql)以确定的 `_meta.block.hash` 锁定所有实体。验收器按实体 ID 遍历每个集合，每页最多 1,000 条。它逐条核对日志身份、台账明细及 TWAB 检查点，并与 RPC 同块角色和权重比较。直接调用 Factory 创建的项目同样包含完整链上参数。诸如 FDV 的链外估值来源由集成层填写。

- `LaunchCreated` 保存有序 `Launch.stocks`，并为动态 Token 模板播种构造 mint，模板跳过创建交易的对应 mint Transfer，按日志处理后续入仓、首买、领取和转账。供应和累计销毁由 `MemeBurned` 单独推进。
- `PoolRegistered` 播种初始原仓位 L。PoolManager `Swap` 决定池成交量、价格和活跃 L。后续 `ModifyLiquidity` 更新当前 tick 内的活跃 L，`CompoundExecuted` 更新原 NFT L。
- `FeesHarvested` 累计真实两币到账，`RevenueAllocated` 记录分配增量、舍入和各用途预算。资金支出由付款、复投、回购事件扣减。直接转金库余额以同块 RPC 的 `assetBacking` 为准。
- 按池查询原生 stock 单位和项目汇总的 MEME 单位。美元成交额默认空，交给成交时点的链外地址级行情估值。保留交易时间、块哈希、发起官方调用的 `sender` 与 log index。
- `Holder` 和 `RewardCheckpoint` 支持按时点复核；成熟、预计、已领和预算分别查询。精确历史可领数可用同块 `CookV1Policy.dividendClaimable` 复核。

## 卖单历史

`sellCount` 统计 `isBuy: false` 且 MEME 侧原始 delta 小于零的 Swap。MEME 为 `currency0` 时筛选 `amount0_lt`，为 `currency1` 时筛选 `amount1_lt`。下面在同一块读取池的计数和最近 100 条卖单。`$pool` 为池 ID，`$meme` 为该池的 `launch.id`。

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

`swapCount` 统计该池索引到的所有原生 Swap，包括 `amount0` 和 `amount1` 均为零的事件。双零事件仍写入历史并更新价格、tick 和活跃 L，成交量及买卖计数保持原值。

## Stove 股票申购与赎回

链 56 和 97 的新发布版本自动加上静态 `CookStoveGateway` 数据源，按登记表分别从创建块 `130029577` 和 `137170160` 回补。Cook 各数据源继续使用各自原起始块。本地 31337 和其他未登记链只启用 Cook 数据源。`make subgraph-check` 使用独立的 Chapel 编译夹具生成 Gateway bindings。

`StoveTrade` 由 Gateway 的 `TradeExecuted` 写入。按事件的 `caller` 查找调用钱包，合约钱包也适用。ID 由块哈希、交易哈希和日志序号组成，同一交易可以有多条成交。以下查询接受任一方向，`isBuy` 填 `true` 查 mint，填 `false` 查 redeem。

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

变量示例为 `{"caller":"0x0000000000000000000000000000000000000001","isBuy":true}`，将示例地址换成目标钱包。

| 方向 | 结算币与结算额 | 股票量 |
| --- | --- | --- |
| Mint | `inputToken` 的 `amountInSpent` | `amountOutReceived` |
| Redeem | `outputToken` 的 `amountOutReceived` | `amountInSpent` |

金额均为链上的原始整数，退款始终以 `inputToken` 计。按地址识别币种，再按各自 decimals 显示。`TradeExecuted` 提供实付、实收与退款，ABI 中缺少独立的 Stove 手续费字段。Cook 的成交量和台账继续由各自的 PoolManager、Vault 等事件驱动。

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

主网变量为 `{"gateway":"0xb168fb11f4293426acd5079374545d3d1b2f5d8e"}`，测试网变量为 `{"gateway":"0xbefc4f4e5cced427d883ffbc9bec1d0641e5ce69"}`。删去 `supported` 筛选可查历史资产，两项金额分别累计每种结算币的 mint 实付和 redeem 实收。`stoveGatewayChanges` 按日志保存白名单、所有权、暂停和恢复变更。[公共登记表](../../deployment/stove-gateways.json)
