# I08 Creator 发行仓位收益

> 本页保留当时的历史审计/实现结果；旧测试网络入口与地址已撤下。当前 BSC Testnet 全流程以 `make fork-test` 和[本轮验收](../validation/t02-test-asset-lifecycle.md)为准。
状态：已实现；2026-10-08 同步当前 D08 和收款地址规则，验证结论以本轮回归为准。

## 实现边界

任何地址可按市场 Token 调用 `settleLaunchPosition(token)`，只结算 Core 持有的固定发行仓位费用。入口不接受任意 ticks、salt、收款人或 liquidity；发行本金没有撤出路径。

结算前按 V4 fee growth、费用快照和固定 liquidity 计算双资产整数费用；两边都为零时不执行会推进快照的 poke。正额结算使用 `liquidityDelta=0`，必须核对费用与实际资产到账，且发行仓位 liquidity 不变。

配对股币和 MEME 费用都计入固定 Creator 的独立待领账本，分别通过 `CreatorRewardsAccrued` 与 `CreatorIncomeClaimed` 记录入账和支付。只有 Creator 可调用 `claimCreatorIncome(token)`，款项只能到固定 Creator。MEME 费用不销毁，股币费用不回流 holder、回购、Dev 或平台，也不刷新回购收入代际。

Factory 的发行费/交易费收款地址独立换址不影响 Creator 身份、历史待领收益、未来发行仓位费用或本金锁定。

## 验收

`test/integration/CookLaunchSettlement.t.sol` 及完整生命周期核对零额快照保护、双币排序、双资产实际费用、只有 Creator 可领、重复领取失败、支付失败恢复、用途不串账及发行本金不动。外部 LP 加入后 Creator 奖励按活跃 liquidity 稀释，份额必须按真实成交段核算。

本轮全量测试、历史 fork 回归 与 历史 fork 回归 重新验证以上规则；历史测试数量、gas 和尺寸不代替当前证据。完整产品规则见 [D08](../specs/d08-creator-lp-rewards.md)。
