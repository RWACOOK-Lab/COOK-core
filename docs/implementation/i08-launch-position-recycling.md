# I08 发行仓位收益回流

> 历史实现记录：2026-09-28 的 [D08 Creator 初始 LP 收益权](../specs/d08-creator-lp-rewards.md)已替代本阶段的三路回流。当前发行仓位的股币与 MEME 费用归固定 Creator，本文件仅解释此前实现。

状态：P1 已完成；日期：2026-09-17。I08 为 Core 永久持有的固定发行仓位增加公开收益结算入口：任何地址只能按市场 Token 触发，不能提交区间、salt、收款人或流动性数量，发行本金没有撤出路径。

## 实现边界

- `CookLaunchSettlement` 在 PoolManager 已解锁的 Core 上下文中先推进 I07 的 LP 小时流。Core 自调用会跳过 Hook 的流动性回调，因此这一步显式执行，保证已经过去的奖励仍按旧流动性写入 V4 `feeGrowth`。
- 领取前读取发行仓位保存的 `feeGrowthInside*LastX128`、当前区间费用增长和固定流动性，按 V4 相同的 `FullMath.mulDiv(..., Q128)` 公式预估双资产整数可领取额。两边均为零时不调用 `modifyLiquidity`，因此不会被第三方反复推进费用快照并磨掉小数权益。
- 只有至少一边为正时才使用固定 tick、固定 salt 和 `liquidityDelta = 0` 领取；返回的 `callerDelta` 必须等于 `feesAccrued`，且领取前后保存的发行流动性不变。入口不接受任何本金提款或目标参数。
- 配对资产以 Core 本次实际余额增量入账，使用独立的 `cumulativeLaunchRevenue` 和 `launchSplitReserve`，按 holder/回购/Dev 相对权重 `/60` 累计分配。它不增加 `cumulativeTradeFees`，也不重新分给 LP 或平台；结算时没有有效 holder，则本次 holder 增量转入同市场回购预算。
- MEME 收益只烧毁本次实际收到的数量，调用 `burnFromCore` 真正减少 `totalSupply`，并发出 `LaunchMemeRevenueBurned`；它不进入配对资产负债或三路预算。配对资产回流继续使用 `LaunchRevenueRecycled`。
- D04 的单池累计收入上限现在同时约束交易手续费与发行仓位配对资产回流之和；超过 `uint128` 上限时整笔回滚。交易分账储备与发行回流储备相互独立。

发行初始化与收益结算共同下沉到链接库 `CookLaunchSettlement`。正式部署需要在现有 `CookRewardMath`、`CookMarketValidation`、`CookLpRewards`、`CookPayouts` 之外部署并链接该库；库地址变化仍会改变 Core initcode 和最终 Hook 地址。

## 验收证据

`test/integration/CookLaunchSettlement.t.sol` 使用真实 PoolManager 和固定发行仓位覆盖：

- 双资产只有 1 raw 捐赠、整数应得均为零时，公开结算返回零，仓位流动性及两项费用快照均保持不变；
- 正额配对资产与 MEME 同时领取时，只按 Core 实收回流，MEME 总供应量按返回值下降，发行流动性不变；
- 独立累计分账可在后续小额收入中恢复先前储备，LP、平台和交易累计量不受发行回流影响；
- 发行仓位自调用前会推进到期 LP donate，再把发行仓位实际取得的份额回流三玩法；
- MEME 为 token0/token1 的两种排序均能领取、回流和销毁。

正额双资产结算实测 `267,568 gas`，低于 D07 的 `650,000` 上限。全量 `forge test` 为 136 项通过、2 项因未配置 BSC/Sepolia RPC 跳过；Python 独立模型 12 项通过，Anvil smoke 通过。`forge build --sizes --skip test` 测得 CookCore runtime `22,919 B`，低于项目 `23,000 B` 门禁；I09 加入观察状态前仍需继续模块化，不能消耗仅余的 81 B 预算。
