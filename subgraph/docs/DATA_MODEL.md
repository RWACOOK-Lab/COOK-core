# 数据模型与口径

## 核心实体

| 实体 | 主键 | 用途 |
| --- | --- | --- |
| `Protocol` | `COOK` | 系统地址、两个全局收款人、市场/资产/交易/holder-position 计数和发行费状态 |
| `FeeRecipientChange` | tx hash + log index | 发行费或平台交易费收款人的初始化与换址历史 |
| `IssuanceFeeClaim` | tx hash + log index | 原生发行费实际收款人与领取额 |
| `Asset` | paired asset 地址 | AssetRegistry 状态、元数据及同资产口径累计值 |
| `Market` | CookToken 地址 | 市场配置、价格、供应、收益账本和累计统计 |
| `Pool` | V4 poolId | V4 原始价格、tick、活跃流动性和事件关系 |
| `Holder` | token 地址 + holder 地址 | 当前索引余额、转入转出和累计领取 |
| `Swap` | tx hash + log index | COOK 用户成交净结算 |
| `PoolSwap` | tx hash + log index | V4 原始 swap，包含用户成交与回购 |
| `MarketHourData` / `MarketDayData` | token + period | OHLC、成交量和 COOK 费 |
| `StoveGateway` | Gateway 地址 | 可选 Stove router 绑定、owner、暂停状态和成交计数 |
| `StoveGatewayAsset` | Gateway 地址 + assetToken 地址 | 当前是否支持该结算资产、独立 raw 成交量和买卖计数 |
| `StoveAssetSupportChange` | tx hash + log index | 结算资产初始启用、后续新增和移除历史 |
| `StoveTrade` | tx hash + log index | Stove mint/redeem 的 quote、调用者、实际输入/输出和退款 |

所有事件型实体均使用 `transactionHash + logIndex` 作为 ID，可在同一交易内稳定区分多笔 batch swap 或多条记账事件。

## Stove Gateway

仅在 manifest 启用 Gateway 时索引。`StoveTrade` 直接保留 `TradeExecuted` 的 `quoteId`、`caller`、`stockToken`、`isBuy`、`inputToken`、`outputToken`、`amountInSpent`、`amountOutReceived` 和 `amountRefunded`。同一笔交易的不同 log 使用独立 ID，`quoteId` 不作为实体主键。

`feeAmount` / `feeToken` 是可空的 Router 实际费用证据。Gateway 事件本身不含手续费；handler 通过同笔 receipt 内的可信 Router `BuyExecuted` / `SellExecuted` 关联 quote ID、Gateway caller、用户 recipient、方向与实际股票数量。Router 日志必须出现在对应 Gateway 日志之前。无回执、缺失或歧义证据、日志字段不匹配时两字段保持 `null`，不会把报价费用当作已收费用，也不会把未知费用记为零。费用使用 `assetToken` 的 raw unit，和 redeem 的股票输入单位不同。

`StoveGatewayAsset.supported` 由 `AssetSupportUpdated` 逐事件维护，构造函数也会为初始默认结算资产发出启用事件。管理员移除资产后，该资产的买入和卖出均被禁止；实体、交易和累计统计继续保留，重新启用也不会清零。`StoveAssetSupportChange` 保留所有启用和移除事件。查询当前白名单使用 `StoveGateway.assets(where: { supported: true })`；不加过滤可查已移除资产的历史统计。白名单允许交易仍需 Stove 在该链提供对应资产的有效报价，不表示 USDT/USDC 可以在同一链自由互换。

所有金额为各自 token 的 raw unit。买入时 input 是报价中的结算资产，output 是 `stockToken`；卖出相反。`StoveTrade.assetToken` 从买入的 `inputToken` / 卖出的 `outputToken` 得到，`gatewayAsset` 关联该 Gateway 与该资产的统计。`amountInSpent` 已扣除退款，`amountOutReceived` 是调用者实际收到的净额，不是 Router 返回的估计值。`StoveGatewayAsset.cumulativeAssetVolume` 在买入累计 `amountInSpent`，在卖出累计 `amountOutReceived`；不同资产 raw unit 不相加。Gateway 总体只累计交易笔数，查询金额必须选择具体资产。资产统计首次建立时初始化为零。

Stove mint/redeem 不创建 `Market`、`Swap`、`PoolSwap` 或 K 线，也不改变现有 `Protocol`、`Asset`、`Market` 的 COOK AMM 统计。股币地址独立保存在 `stockToken: Bytes!`，不要求它已登记于 COOK AssetRegistry。

`StoveGateway.owner` 从部署区块的 `OwnershipTransferred` 起逐事件更新，`paused` 由 `Paused` / `Unpaused` 更新；router 从合约 immutable 读取。白名单不通过区块末 `eth_call` 读取，避免同一区块增删操作污染逐事件状态。owner、paused、supported 和累计计数都是索引快照，发交易前仍需 RPC 查询当前状态。签名、ticker、报价有效期不在 `TradeExecuted` 中，须由 Stove 报价服务和链上执行校验。

## 金额与成交量

除价格/FDV 外，金额全部是 token raw unit：

- MEME 固定 18 decimals；
- paired asset 使用创建市场时核对的 `Market.pairedDecimals`；资产选择器可使用 `Asset.decimals`，但须先检查 `decimalsResolved`；
- `Swap.memeAmount` 是本次进入/离开池的 MEME 数量；
- `Swap.pairedAmount` 是进入/离开 V4 池的 paired 数量，不含 COOK fee；
- 买入：`pairedAmount = actualAmountIn - cookFee`；
- 卖出：`pairedAmount = amountOut + cookFee`；
- `Swap.amountIn` / `amountOut` 保留用户实际支付与净收到口径。

不同 paired asset 的数值不可直接求和。因此 paired volume、COOK fee 和 Creator 发行仓位股币收入在 `Market` 与 `Asset` 维度聚合；Creator 的股币/MEME 领取额在各自 `Market` 记录。`Protocol` 不提供伪造的跨资产金额总计。

`Protocol` 保存 `nativeIssuanceFee`、当前 `nativeIssuanceFeesAccrued`、`cumulativeIssuanceFeesClaimed`、`issuanceFeeRecipient`、`tradeFeeRecipient`，以及 PoolManager 和 SwapExecutor 等系统绑定。两个收款人可以相同或不同，各自由当前收款人一步修改，新地址接管对应历史未领取费用、未来费用和修改权。平台交易费指所有市场 COOK 交易费中的固定 10% 分成，Dev/Holder/Creator 收益规则独立。

Factory 构造时发出两条从零地址到初始地址的换址事件。每条 `IssuanceFeeRecipientChanged` 或 `TradeFeeRecipientChanged` 直接更新对应 Protocol 字段，并保存 `FeeRecipientChange`，其中 `feeType` 为 `ISSUANCE` 或 `TRADE`；无需等下一次创建市场。领取实体的 `beneficiary` 使用事件记录的实际付款地址，即使收款合约回调中再次换址，也不会用新的当前地址覆盖已付款记录。`Asset.currentLiability` 是最后一次相关事件区块通过 `Core.pairedAssetLiability(asset)` 刷新的快照。

## 价格

`currentPricePairedPerMeme` 始终表示“1 MEME 对应多少人类单位 paired asset”，已经处理：

- V4 token0/token1 地址排序；
- `memeIsToken0` 方向；
- MEME 18 decimals 与 paired asset decimals 差异。

`PoolManager.Swap.sqrtPriceX96` 是逐笔价格、tick 与 K 线的唯一行情来源。Core observation 只更新独立的 observation 快照，不会覆盖逐事件的 PoolManager 价格，避免同一区块多笔交易被区块末 `eth_call` 状态污染。

创建市场时先读取 Core 的 `memeIsToken0` 和 paired ERC-20 的 decimals，确认方向与精度后再计算价格。资产 `name` 或 `symbol` 读取失败不会把 6/8 位精度误当 18 位。`BigDecimal` 只有 34 位有效数字；需要无损重算时使用原始 `sqrtPriceX96`、方向和 decimals。

OHLC、`poolSwapCount`、`poolMemeVolume` 和 `poolPairedVolume` 由每一条 `PoolSwap` 更新，因此包含协议回购造成的真实价格变化。一笔 COOK 用户交易可分为最多 16 条 PoolManager swap 事件，`poolSwapCount` 不等于用户成交笔数。`swapCount`、`buyCount`、`sellCount`、`memeVolume`、`pairedVolume` 和 `tradeFees` 仅统计 COOK 用户交易。

`actualInitialFdvPaired` 与合约 `CreationPreview.actualInitialFdv` 保持相同口径：对齐后价格乘创建参数的 `initialSupply`。`initialPoolValuationPaired` 是产品文档中的 `P₀ × N_pool`，即价格乘尾差销毁后的实际入池库存。两者因初始化尾差可能略有差异。

## 供应与 holder

CookToken 动态数据源在 `MarketCreated` 后建立，但会回放该创建区块中的 Token 日志（包括 `MarketCreated` 之前的 mint、入池与尾差销毁）。因此：

- `Market.totalSupply` 初始化为事件中的 `initialSupply - burnedTail`；
- `burnedTail` 由 `MarketCreated` 初始化到累计销毁；
- 初始 PoolManager/Core 等排除地址余额不用于 holder 计数；
- `createdLogIndex` 标记初始化边界；边界之前的日志保存为 `TokenTransfer` 历史，余额/供应统计不会重复处理；
- 边界之后的 Transfer 按事件顺序维护 holder balance、eligible supply、holderCount 与 burn，避免混用区块末 `balanceOf` 和逐笔增减；
- 如果静态 Core 的领取事件先于动态 Transfer 回放，先创建零余额 Holder 保存累计领取，随后回放继续填充余额。

`Holder` 可以包含排除地址，使用 `isExcluded` 区分。创建时会为持有发行库存的 PoolManager 建立初始排除地址记录，后续余额从 Transfer 精确累计。Holder 的转入/转出累计从初始化边界之后开始；完整发行日志可查询 `TokenTransfer`。`Market.holderCount` 只统计当前余额非零、且不被合约排除的地址；`Protocol.holderCount` 是跨市场 holder-position 数，不是去重钱包数。

## 会计快照

`holderCollecting`、`holderReleasing`、`buybackBudget`、`devClaimable`、`platformClaimable` 等字段通过 `Core.accounting()` 在相关事件后刷新；Creator 双资产待领额通过 `Core.creatorClaimable()` 刷新。LP 奖励在成交时进入 V4 账本，由仓位持有人通过 V4 费用账本查询。

普通 Transfer、零转账和自转账也可能推进 holder 奖励流，因此同样刷新 accounting。快照是该区块末的状态；`Buyback.remainingBudget` 保留逐笔事件值，不会拿它覆盖 `Market.buybackBudget` 的区块末快照。

这些是“最后一次相关链上事件所在区块”的快照，不会随墙上时间自行变化。尤其 holder 的实时可领取金额包含按时间释放的部分，必须调用 `pendingHolderDividends(token, holder)`。

## AssetRegistry

`Asset.registered` 表示当前是否允许创建新市场。资产被移除后：

- 历史 Market、Swap 和统计继续保留；
- 已有市场不会因为 Registry 移除而消失；
- `AssetStatusChange` 提供完整注册/移除审计轨迹；
- `RegistryBatch` 保存 requested/changed/skipped 批次结果。

Registry 的 ERC-20 `name/symbol/decimals` 通过 `try_` call 获取。`metadataResolved` 表示三者都成功，`decimalsResolved` 单独表示精度已获取；未解析时占位 decimals 不得用于报价。创建市场的 decimals/config/launchPosition 使用必须成功的读取，防止未知值被当作有效市场配置。

## V4 流动性限制

`LiquidityChange.sender` 是调用 PoolManager 的地址，使用 PositionManager 时通常是路由合约，并不等同于 NFT 最终 owner。当前合约事件不足以可靠建立“用户 -> V4 NFT position”关系，因此本 Subgraph 不伪造 LP 所有权。

`activeLiquidity` 只包括满足 `tickLower <= tick < tickUpper` 的仓位。MEME 为 token1 时，初始 tick 位于发行仓位上界，初始活跃流动性为零；每次 V4 swap 用事件的 post-swap liquidity 覆盖。

发行时的事件顺序是 `MarketRegistered → ModifyLiquidity → MarketCreated`。临时 `PendingMarket` 将已登记的 poolId 与 Token 关联，保存首次加仓的 `LiquidityChange`，随后在 `MarketCreated` 完成市场初始化并移除临时记录，因此历史与计数包含发行仓位的初始加仓。
