# D05 接口与执行规格

状态：当前接口规格，2026-10-08 收款地址修订。本规格定义正式模块的外部 seam；实验合约名称、部署拆分和内部存储不构成兼容承诺。

## 模块与 seam

### CookFactory

Factory 是创建与全局手续费收款配置 seam，暴露创建预览、创建市场、原生发行费领取以及两个独立收款地址的查询和变更。它负责验证来源、三档供应、FDV、精度、玩法权重、Dev 地址、原生发行费和用户初始化约束；成功后一次性部署 Token、初始化标准池和发行仓位，并在 Core 登记。

创建不包含首买。调用者不能提供任意 Hook、PoolManager、tick range 或执行 calldata。`previewCreation` 返回实际 tick、价格、流动性、入池库存、销毁尾差和实际 FDV；`createMarket` 必须得到相同结果，否则回滚。

### CookCore

Core 是交易与资金 seam。报价、预演 payload、PoolManager unlock、Hook 回调、手续费分账、小时推进、观察、LP donate、发行仓位结算和回购全部隐藏在此模块内。普通调用者只学习一个 exact-input 参数结构：Token、毛输入、最低净输出、精确 sqrt price limit、deadline、收款人和买卖方向。

池身份、配对资产、费率、排序和 Hook 数据全部由登记市场读取，调用者不能覆盖。`previewExactInput` 通过 `eth_call` 或静态模拟使用，但 Solidity 类型上不声明 `view`，因为它会进入 PoolManager 并以受控回滚取得 delta。

`onTokenBalanceChange` 是 Token → Core 的内部 seam，只推进 holder 账务，不执行外部支付、LP donate 或回购。PoolManager Hook/unlock 回调属于实现内部 seam，不列入面向前端的接口。

### CookToken

Token 是 ERC-20、真实销毁和 holder 查询/领取 seam。它一次铸造后永久关闭增发；普通持有人可销毁自己的余额，Core 只能销毁其实际持有的回购或费用 MEME。余额变化前调用 Core 结算旧权益。

Token 不保存图标、链接或可变资料，不暴露管理员元数据、增发、暂停、黑名单或任意 holder 排除入口。固定排除集合只能查询。

## 唯一支持交易路径

V1 正式承诺 Core 的 `exactInput` 与 `batchExactInput`：

1. 校验登记市场、deadline、收款人、ERC-20 路径和重入锁；
2. 按旧状态推进 holder/观察账务；
3. 买入以 `gross - ceil(gross × feeBps / 10_000)` 为最大池输入执行回滚预演；卖出以 MEME 毛输入预演；
4. 从预演的真实池输入或股币输出计算 COOK 费用；
5. 使用用户毛输入执行真实 exact-input swap，Hook 逐位核对预演数量；
6. Core 核对完整最终 delta、最低净输出和价格限制，只向付款人结算真实负债；
7. 新费用按累计口径分账；holder 进入小时预算，LP 按实际成交价格段即时进入 V4 费用账本，最后写入观察状态并发出结果事件。

任何状态变化导致预演与执行不一致时整笔回滚。未成交输入从未离开付款人账户。Batch 中任一项失败则整批回滚，每一项仍使用执行前的即时状态重新预演。

V1 明确不支持 exact-output、原生币交易输入、用户自定义回调和任意 PoolKey。官方 PositionManager 继续作为外部 LP 管理入口；Hook 对其加减仓写入观察和时间状态，但 COOK 不包装或接管 LP NFT 所有权。其他 Router 即使能触达 PoolManager，也没有受信执行 marker，不能伪造 COOK 交易。

## 回购与领取

`executeBuyback(token)` 允许任何地址触发，但调用者不能指定支出、收款人、路线或限价。Core 固定使用登记池、当前预算快照的 10% 目标；目标非零时最低实际支出为 1 raw，并继续使用 300 秒成功冷却、连续有效 1800 秒观察、101% TWAP 和 0.25% 起始价格双重精确上限。成功输出由 Core 接收并立即真实销毁；失败不改变预算、冷却、池或观察。

Factory 保存 `issuanceFeeRecipient()` 和 `tradeFeeRecipient()`，部署时分别初始化，允许相同或不同。各自当前收款人调用对应的 `setIssuanceFeeRecipient(address)` / `setTradeFeeRecipient(address)` 一步转让；拒绝零地址，旧地址失权，新地址接管本类修改权和历史未领取及未来收入。交易费换址覆盖所有市场，没有额外管理员。

`nativeIssuanceFeesAccrued()` 为全部未领取原生发行费，只有当前发行费收款人能调用 `claimIssuanceFees()`。`Core.claimPlatformTradeFees(token)` 可由任意人触发，只支付给 Factory 当前的交易费收款人；Dev 仍固定支付给创建时的 `devRecipient`。领取先更新账本，转账和事件使用同一收款人快照；转账失败整笔回滚。

holder 领取只能结算指定 holder 的既有权益，Token 的用户入口固定为 `msg.sender`。发行仓位双资产费用只归固定 Creator：任何人可触发结算，只有 Creator 可领取；整数可领取额为零时不执行会推进原生费用快照的 poke。

## 查询、事件与错误

Solidity 类型定义见：

- `src/interfaces/ICookFactory.sol`
- `src/interfaces/ICookCore.sol`
- `src/interfaces/ICookToken.sol`

前端以 `MarketCreated`/`MarketRegistered` 建立市场索引，以 `SwapExecuted` 展示实际输入、净输出、COOK 费用和未用输入；用途变化分别使用 `TradeFeeAllocated`、`HolderBudgetRedirected`、`LpRewardsDonated`、`CreatorRewardsAccrued`、`CreatorIncomeClaimed`、`BuybackExecuted` 以及 `IssuanceFeesClaimed`、`IssuanceFeeRecipientChanged`、`TradeFeeRecipientChanged` 和其他领取事件，不能从 Token `Transfer` 猜测业务归属。

查询分为不可变市场配置、用途账本、holder 待领取、回购边界和价格观察。`observation(token)` 返回环形缓冲元数据及最新状态；`consultTwap(token)` 只在连续有效 1,800 秒后返回 V4 原始 token1/token0 方向的算术平均 tick 与对应 Q64.96 sqrtPrice。前端如需配对资产/MEME 的统一展示方向，必须结合 `memeIsToken0` 转换。累计收入与当前用途余额分别展示；V4 已托管 LP 费用不重复显示为 Core 可支出余额。

错误按调用者可处理语义分类：

| 类别 | 代表错误 | 调用者处理 |
| --- | --- | --- |
| 创建输入 | `InvalidSupplyTier`、`InvalidInitialFdv`、`InitialPriceOutsideUserBounds` | 修改参数后重试 |
| 用户交易限制 | `DeadlineExpired`、`InsufficientOutput`、`ZeroExecution` | 重新报价或调整用户限制 |
| 不支持能力 | `ExactOutputUnsupported`、`NativeCurrencyUnsupported` | 改用正式 exact-input 路径 |
| 原子一致性 | `PreviewMismatch`、`UnauthorizedCallback`、`ReentrantCall` | 不自动放宽；记录并重新读取状态 |
| 回购条件 | `InsufficientBuybackHistory`、`BuybackCooldownActive`、`BuybackMinimumSpendNotMet` | 条件恢复后再触发，不没收预算 |
| 账务上限 | `RewardRangeExceeded` | 市场停止接收新增收入并进入显式异常处理，不截断 |
| 领取 | `NothingToClaim`、`Unauthorized` | 不发送零额交易或改用合法受益人 |

## 已验证实现映射

实验 `P0ExactInputRouter`/`RevertingInputQuoter` 验证 Core 交易 seam，`RewardAccountingModel` 验证用途账务，`ObservationModel`/`P0BuybackExecutor` 验证观察与回购。正式实现已由 `CookFactory`、`CookCore`、`CookSwapExecutor`、`CookToken` 及其库完成 I01–I11；前端 ABI、逐流程查询/事件/错误口径和唯一支持路由见[V1 合约联调手册](../integration/v1-contract-integration.md)。内部模块可以继续重构，但公开 Interface、顺序、不变量和错误语义的改变必须同步 ABI、手册与回归测试。
