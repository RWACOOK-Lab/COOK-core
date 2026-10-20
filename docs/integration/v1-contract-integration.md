# COOK V1 合约联调手册

状态：按回购收入门槛与领取背书修订刷新；日期：2026-10-14。本文面向前端、索引器、脚本和联调测试。本轮验收见[修复记录](../reviews/external-audit-remediation-2026-10-14.md)。当前仓库尚未公布 COOK 的 BSC Testnet 公网部署地址；发布前仍须固定真实 Stove 适配、部署参数和审计后的地址。

## 1. ABI、单位与身份

联调只使用以下三个 ABI：

- [`abi/ICookFactory.json`](../../abi/ICookFactory.json)：创建预览、市场创建、两个全局收款地址及原生发行费领取；
- [`abi/ICookCore.json`](../../abi/ICookCore.json)：市场查询、COOK 报价/交易、领取、发行收益结算和回购；
- [`abi/ICookToken.json`](../../abi/ICookToken.json)：ERC-20、销毁、holder 查询与领取。

执行 `make abi` 可从当前编译产物统一生成公开接口和 Subgraph ABI，执行 `make abi-check` 检查一致性。Hook 回调、Token/Core 内部记账回调和 `CookSwapExecutor` 不属于用户 ABI。

所有金额都是对应 Token 的 raw unit。MEME 固定 18 decimals；当前发行支持 6、8、18 decimals 的配对股币。供应档位为 21,000,000、1,000,000,000、10,000,000,000 MEME。`initialFdv`、交易输入/输出、费用和领取额都不能先按 18 位统一后再传入。

V4 的 tick、`sqrtPriceX96` 和 TWAP 永远使用原始 `token1/token0` 方向。UI 展示“配对股币/MEME”时必须读取 `market(token).memeIsToken0` 后换向；不能把原始 tick 直接当成人类价格。

每个 COOK 池固定为：两币按地址排序、`fee = 0`、`tickSpacing = 60`、`hooks = CookCore`。COOK 交易费只能是 100/200/300 bps；其中 LP 固定 30%、平台固定 10%，holder + buyback + Dev 的整数百分点之和固定为 60。

## 2. 创建市场

1. 读取 Factory 的 `core()`、`assetRegistry()`、`nativeIssuanceFee()`、`issuanceFeeRecipient()` 和 `tradeFeeRecipient()`，并核对当前 chain ID 与交付的部署清单。
2. 使用实际发交易的 creator 地址调用 `predictTokenAddress(creator, params)`；同一个 creator 的 nonce 会改变预测地址。
3. 由同一个 creator 对同一组参数调用 `previewCreation(params)`，保存实际初始价格、tick、流动性、入池 MEME、销毁尾差和实际 FDV。
4. 调用 `createMarket{value: nativeIssuanceFee}(params)`。必须精确支付原生发行费，多付和少付都会回滚。
5. 从 `MarketCreated` 取得 token/poolId，并交叉核对 `isCookToken`、`poolIdOf`、Core 的 `market` 和 `launchPosition`。

`devRecipient` 没有零地址默认值。产品所说的“默认创建者”应由客户端显式填入 creator；一旦创建便不可修改。名称、符号以外的图标、简介、社交链接和 URI 完全链下管理。

`market(token).creator` 固定为调用 Factory 创建市场的地址。初始发行仓位由 Core 永久锁定本金，但该仓位赚到的股币及 MEME 费用均归这个 Creator 地址；收益权不可转让。

创建与首买是两笔独立交易。创建成功不承诺创建者获得下一笔排序；首买失败也不会撤销已经成功的创建。

## 3. 报价与 exact-input 交易

用户只调用 Core，但 ERC-20 授权对象是 `core.swapExecutor()`：

- 买入 MEME：授权配对股币，`buyMeme = true`；
- 卖出 MEME：授权该 MEME，`buyMeme = false`；
- 建议只授权本次 `grossAmountIn`，V1 不使用 Permit2 完成 COOK 结算；
- 不要直接调用 Executor，它只接受 Core。

参数对象：

```text
ExactInputParams {
  token,                  // MEME 地址
  grossAmountIn,          // 用户最多支付的 raw 输入
  minimumAmountOut,       // 最低净输出
  sqrtPriceLimitX96,      // 精确 V4 原始方向限价
  deadline,               // Unix 秒
  recipient,              // 非零输出接收人
  buyMeme
}
```

先以 `eth_call`/客户端 simulate 调用非 `view` 的 `previewExactInput(params)`。它返回：

```text
SwapPreview {
  actualAmountIn,         // 用户真实支付，已含 COOK 费
  amountOut,              // 收款人净收到
  cookFee,                 // 按实际成交计算
  unusedAmountIn,         // grossAmountIn - actualAmountIn
  sqrtPriceAfterX96
}
```

根据预演的 `amountOut` 和用户滑点策略填写 `minimumAmountOut`，再用相同方向和限价调用 `exactInput`。交易前应重新模拟；预演和执行之间状态变化造成数量不一致时合约会整笔回滚。未成交输入从未离开付款人，不能把 `grossAmountIn` 当成实付。

交易执行器按实际经过的活跃流动性区间，把本次股币侧 COOK 手续费的 LP 30% 即时记入 V4 仓位费用账本。单笔最多执行 16 个价格段；触及上限时按实际成交量计费并返回未用输入，`minimumAmountOut` 仍必须满足。外部 LP 继续使用官方 PositionManager 管理和领取各自仓位的费用；新仓位不能取得加入前交易的奖励。

Core 内部使用的方向可供客户端检查：买入时 `zeroForOne = !memeIsToken0`，卖出时 `zeroForOne = memeIsToken0`。测试的最宽边界可按方向使用 `TickMath.MIN_SQRT_PRICE + 1` 或 `TickMath.MAX_SQRT_PRICE - 1`；生产 UI 必须根据用户滑点给出更严格的 `sqrtPriceLimitX96`，不能只依赖 `minimumAmountOut`。

`batchExactInput` 对每项按当时最新状态重新预演，任一项失败则整批回滚。V1 不支持 exact-output、原生币输入、用户自定义 Hook 数据和多跳。

## 4. 查询口径

| 读取位置 | 关键查询 | 口径 |
| --- | --- | --- |
| Factory | `nativeIssuanceFee`、`nativeIssuanceFeesAccrued`、`creatorNonce`、`isCookToken`、`poolIdOf` | 创建参数、累计未领原生费和市场身份 |
| Factory | `issuanceFeeRecipient`、`tradeFeeRecipient` | 当前全局收款地址；以地址变更事件刷新，不能缓存为不可变配置 |
| Core | `market`、`launchPosition`、`poolManager`、`swapExecutor` | 固定市场配置和系统绑定 |
| Core | `accounting`、`pairedAssetLiability` | 单市场用途余额，以及同一配对资产下 Core 的总负债 |
| Core | `creatorClaimable`、`claimCreatorIncome` | 固定 Creator 的股币/MEME 可领取额，以及仅由 Creator 发起的双资产领取 |
| Core | `pendingHolderDividends`、`buybackBounds` | 当前 holder 可领额；当前预算对应的最小/目标回购支出 |
| Core | `observation`、`consultTwap` | 原始 V4 方向的观察状态；历史不足时 TWAP 查询回滚 |
| Token | `totalSupply`、`initialSupply`、`eligibleSupply`、`isHolderExcluded` | 当前供应、初始供应和 holder 有效供应 |
| Token | `pendingDividends`、`holderState`、`dividendIndex`、两项 remainder | holder 当前权益与精细账务状态 |

`AccountingView` 中：

- `MarketView.buybackIncomeCheckpoint` 是最近一次成功回购时的累计普通交易费；`buybackIncomeRefreshMinimum` 是本代成功回购的最大实际支出，微量成功不会降低它。第二次成功将 `consecutiveBuybacks` 增至 2；已有两次后，新增普通交易费必须至少达到该门槛，下一次成功才开启新代际，计数为 1、门槛为当次实际支出。每次成功更新 checkpoint，Creator 的仓位收入不参与刷新；

- `holderCollecting` 是本小时新归集的持币分红；`holderReleasing` 是当前释放批次尚未释放的金额。LP 奖励已在成交时捐入 V4，不占用 Core 的待释放余额。`holderRescheduleReserve` 正常为零：holder 空窗，或有效供应严格低于 holder 流首次预算供应基准 1% 时，未释放额转入 `buybackBudget`；
- `buybackBudget`、`devClaimable`、`platformClaimable` 是当前可用/可领余额；
- `tradeSplitReserve` 是交易费累计整数分账余数；Creator 发行仓位收益按实际结算金额单独记账；
- `cumulativeTradeFees` 只累计普通 COOK 交易费，`cumulativeLaunchRevenue` 记录发行仓位累计结算并记给 Creator 的配对资产费用。Creator 当前待领金额单独读取 `creatorClaimable`。

holder 的“当前应得”读取 `pendingHolderDividends` 或 Token 的 `pendingDividends`；领取调用 Token 的 `claimDividends()`，配对股币由 Core 支付。合约没有保存按用户累计已领取总额，索引器应累计 `HolderDividendsClaimed`（Core）或同一交易中的 `DividendsClaimed`（Token），不要把两者相加。

`claimDevIncome(token)` 与 `claimPlatformTradeFees(token)` 可由任何人触发，分别支付给市场固定 `devRecipient` 和 Factory 当前的 `tradeFeeRecipient`，触发调用没有任意收款地址参数。

Factory 的 `claimIssuanceFees()` 仅当前 `issuanceFeeRecipient` 可以调用。当前发行费收款人调用 `setIssuanceFeeRecipient(newRecipient)`；当前交易费收款人调用 `setTradeFeeRecipient(newRecipient)`。两个初始地址可以相同或不同；新地址必须非零，变更立即生效，无需接收方确认。新地址获得本类修改权和全部历史未领取、未来收入，旧地址失去权限；交易费变更覆盖全部市场。两种权限互不影响，没有部署者覆盖权或独立管理员。

领取入口缓存当前收款人，转账及领取事件使用该快照；即使收款合约在回调中换址，该笔仍付给快照地址，之后的领取使用新地址。`settleLaunchPosition(token)` 和 `executeBuyback(token)` 同样无需权限且没有调用者奖励。

任何人可调用 `settleLaunchPosition(token)`，把发行仓位实际赚得的股币和 MEME 计入 Creator 的待领取余额；该入口不提取仓位本金。只有 `market(token).creator` 可以调用 `claimCreatorIncome(token)`，两种收益直接转到其固定地址。发行仓位收益不进入 holder、回购、Dev 或平台账本。

Holder、Dev、平台及 Creator 的股币领取均在付款前后检查 Core 对该股币的共享负债背书。即使单笔余额足够，`balanceOf(Core) < pairedAssetLiability` 仍以 `InsufficientAssetBacking` 整笔回滚，权益、负债和转账恢复；客户端应展示资产异常并停止自动重试。Creator 待领股币为零时仍可领取纯 MEME。查询得到的应得额不代表异常资产此刻可以支付；解冻或补足背书后再重新检查。

## 5. 事件与错误

| 业务 | 事件 | 使用方式 |
| --- | --- | --- |
| 创建/登记 | `MarketCreated`、`MarketRegistered` | 建立市场索引并核对 Factory/Core 一致 |
| 普通交易 | `SwapExecuted`、`TradeFeeAllocated` | 前者是实际成交；后者是新进入用途账本的普通交易费 |
| LP 成交奖励 | `LpRewardsDonated` | 本次交易已即时记入 V4 仓位费用账本的股币金额 |
| Creator 收益 | `CreatorRewardsAccrued`、`CreatorIncomeClaimed` | 分别记录发行仓位双资产收益入账及固定 Creator 实际领取；MEME 收益不销毁 |
| 回购 | `BuybackExecuted` | 本次实际支出、销毁和剩余预算 |
| 领取 | `HolderDividendsClaimed`、`DividendsClaimed`、`PairedIncomeClaimed` | holder 双事件是同一次领取；平台交易费与 Dev 收入按 purpose 区分 |
| 原生发行费 | `IssuanceFeesClaimed` | 与配对资产平台收入完全分账，`beneficiary` 为本笔实际收款人 |
| 全局收款人 | `IssuanceFeeRecipientChanged`、`TradeFeeRecipientChanged` | 分别索引 `previousRecipient` / `newRecipient`，事件到达时立即更新对应当前地址 |

`PairedIncomeClaimed.purpose` 的枚举值为 LP=0、Platform=1、Holder=2、Buyback=3、Dev=4；当前该事件用于平台交易费/Dev 收入，通常只出现 1 或 4；`beneficiary` 表达本笔实际收款地址，不代表永久配置。

调用方错误处理：

| 分类 | 代表错误 | 建议 |
| --- | --- | --- |
| 创建输入 | `IncorrectNativeFee`、`InvalidSupplyTier`、`InvalidInitialFdv`、`InvalidWeights`、`InitialPriceOutsideUserBounds` | 重新读取配置或修正参数 |
| 可重新报价 | `DeadlineExpired`、`ZeroExecution`、`ZeroNetOutput`、`InsufficientOutput` | 重新读状态和报价；不得静默放宽用户滑点 |
| 回购条件 | `InsufficientBuybackHistory`、`BuybackCooldownActive`、`BuybackMinimumSpendNotMet`、`BuybackIncomeRefreshRequired`、`PriceLimitExceeded` | 条件恢复后再触发，失败不消耗预算 |
| 无可领取 | `NothingToClaim` | 不发送零额领取交易 |
| 不支持 | `ExactOutputUnsupported`、`NativeCurrencyUnsupported` | 改用 Core 的 ERC-20 exact-input |
| 一致性/安全 | `PreviewMismatch`、`InvalidFill`、`UnauthorizedCallback`、`ReentrantCall`、`InsufficientAssetBacking`、`RewardRangeExceeded` | 停止自动重试，记录 calldata/区块并告警 |

库中冒泡的错误 selector 也已声明在公开 ABI，客户端可直接解码。

## 6. 唯一支持的路由清单

| 动作 | 支持入口 | 说明 |
| --- | --- | --- |
| 创建市场 | `CookFactory.createMarket` | 唯一发行入口；创建不带首买 |
| COOK 报价 | `CookCore.previewExactInput` | canonical 净输出与 COOK 实收费口径 |
| COOK 买卖 | `CookCore.exactInput` / `batchExactInput` | 唯一支持交易入口 |
| ERC-20 授权 | `CookCore.swapExecutor()` 返回地址 | 仅授权目标，不是用户调用入口 |
| 外部 LP | 官方源码自部署的 V4 PositionManager | 使用固定 canonical PoolKey；LP NFT 不由 COOK 托管 |
| 池/协议读取 | Core 查询；自部署 StateView | StateView 只读原始池状态 |
| 原始池报价 | 原始 V4 Quoter 不支持 COOK Hook | 不能替代 Core 报价，不作为本次部署组件 |
| Universal Router/直接 PoolManager/其他 Router | 不支持 COOK 买卖 | 缺少受信执行 marker，Hook 会拒绝 |
| Permit2 | 不用于 V1 COOK 结算 | 用户直接授权 SwapExecutor |

BSC Testnet（97）的 PoolManager、Permit2、PositionDescriptor、PositionManager 和 StateView 由 `make deploy-uni` 自部署，地址、runtime hash 与构造绑定读取 `deployments/uniswap-v4/bsc-testnet.json`。COOK 仍需 `make deploy-core` 并登记资产，部署报告按 `deploy/config.yaml` 的 `output` 写入 `deployments/core/deployment.json`；公共网络地址和交易证据须以实际部署核验结果为准。

外部 LP 需 ERC20 → Permit2 → PositionManager 双层授权。Cook 交易只授权 SwapExecutor 并调用 Core，不能用 Universal Router 或原始 V4 Quoter 替代。完整本地演练的地址只属于本次 fork，不能作为公网地址。

BSC 主网接入仍须通过 P2 的真实 Stove 回归和发布复核。

## 7. 本地端到端复现

```bash
make deps
make build
make abi
forge test --match-path test/integration/CookFactoryIssuance.t.sol
forge test --match-path test/integration/CookCoreTrading.t.sol
forge test --match-path test/integration/CookHolderRewards.t.sol
forge test --match-path test/integration/CookLpRewards.t.sol
forge test --match-path test/integration/CookLaunchSettlement.t.sol
forge test --match-path test/integration/CookBuyback.t.sol
make anvil-smoke
make fork-test
```

上述流程复现创建、交易、Holder/LP 收益、Creator 发行仓位费用结算与回购。`make fork-test` 在 BSC Testnet 状态的本地 fork 中复用既有 V4，按 `DEPLOY_CONFIG`（默认 `deploy/config.yaml`）部署真实 Registry、Cook 和 Gateway，默认用部署钱包已有 USDT 买入 2 股 TSLAs（最多 3 股）后执行完整生命周期与独立数值验收，不请求 USDC 报价；Gateway 的可选 USDC 白名单独立保留。

该入口需要配置的部署私钥、Stove API Key/Secret、股票列表 URL 和可持续读取固定源块状态的 RPC；RPC 优先级为 `forkTest.rpcUrlEnv`、非空 `BSC_TESTNET_FORK_RPC_URL`、生产 `rpcUrlEnv`。Anvil 仅注入本地 BNB，所有链上写交易只发送 localhost，不代表公网部署或主网准入完成。详见[完整说明](../validation/fork-test-guide.md)。
