# I07 外部 LP 与成交奖励

> 本页保留当时的历史审计/实现结果；旧测试网络入口与地址已撤下。当前 BSC Testnet 全流程以 `make fork-test` 和[本轮验收](../validation/t02-test-asset-lifecycle.md)为准。
状态：已实现；2026-10-08 同步当前 D08 和收款地址规则，验证结论以本轮回归为准。

## 实现边界

COOK 普通交易费的 LP 30% 在成交时按经过的价格段、该段股币成交额及活跃 liquidity 分配，通过 V4 `donate / feeGrowth` 写入仓位费用账本。没有独立 LP 小时流、待释放预算或外部仓位所有权账本；已 donate 金额不重复保留为 Core 负债。

外部 LP 使用官方 PositionManager，自选合法区间、增减仓、纯领取、转让或销毁 NFT。资金授权为 ERC20 → Permit2 → PositionManager，仓位管理由 NFT owner/operator 权限决定。新仓位不取得入场前收益，价外仓位不分到对应成交段的奖励。

发行仓位与外部仓位按相同 V4 活跃 liquidity 参与；发行仓位赚得的股币和 MEME 费用只归固定 Creator。平台交易费的全局地址换址只改变平台 10% 分成的收款人，不改变 LP 和 Creator 份额。

## 验收

`test/integration/CookLpRewards.t.sol` 与相关交易/fork 测试核对双币排序、跨 tick 逐段金额和奖励、多个仓位比例、价外场景、NFT 转移、纯领取不撤本及全退出。`V4NativeRounding.t.sol` 保留原生整数舍入口径，不增加尾差补偿账本。

每笔 `LpRewardsDonated`、Core 负债、原生 fee growth 和实际 LP 到账交叉核对；结果以当前全量测试、历史 fork 回归 和 历史 fork 回归 的本轮证据为准。机制与公式见 [D08](../specs/d08-creator-lp-rewards.md)和[做市商手册](../COOK-market-maker-guide.md#6-lp-收益如何形成)。
