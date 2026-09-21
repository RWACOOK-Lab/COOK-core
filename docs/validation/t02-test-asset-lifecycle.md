# T02 测试资产全周期验收记录

状态：已通过；日期：2026-09-20；负责人：Codex。

T02 按 [`t02-sepolia-fork-lifecycle-guide.md`](t02-sepolia-fork-lifecycle-guide.md) 定义的客观流程执行。每次
`make t02-fork` 都在启动时最新 Sepolia 区块建立隔离 Anvil fork，所有交易仅发往 localhost。

## 验收范围

- 22 个经零余额/零 nonce/无 code 检查的本地角色账户。
- 两个共享 mockSPCX、但拥有独立 Token、Pool ID、费率、权重和 Dev 的市场。
- 所有交易费用途的独立整数参考计算。
- 13 个实际 MEME 持有人、3 个收益窗口的逐人分红模型、事件和余额校验。
- 两个全区间 LP、一个活跃窄区间 LP、一个非活跃 LP。
- LP 入场前收益隔离、同区间比例、NFT 转移、中途退出和终态全退出。
- 发行收入的 Holder/Buyback/Dev 分配公式。
- 两个 Dev 的固定收款、任意 Keeper 触发、重复领取拒绝和跨市场隔离。
- 两市场平台 paired 收入及仅平台本人可领的原生发行费。
- 三次成功回购、一次无新收入的预期失败，以及新真实收入后恢复。
- 同 receipt LP donation 与回购支出对总负债的组合影响。
- 双市场合计负债、Core 资产背书、Executor 零留存和供应量销毁。
- 时间敏感交易使用统一 gas 安全余量，并支持通过 `T02_FORK_BLOCK` 固定历史区块重放。

## 验证结果

完整演练已在 Foundry 1.8.3 下通过。已验证的最小证据规模为：

| 项目 | 结果 |
|---|---:|
| 市场 | 2 |
| 本地角色 | 22 |
| 部署交易 | 20 |
| 生命周期交易 | 177 |
| 预期失败 | 7 |
| 精确数值/不变量断言 | 296 |
| 失败断言 | 0 |
| Holder 领取窗口 | 3 |
| 每窗口实际受益 Holder | 13 |
| 外部 LP 仓位 | 4 |
| 成功回购 | 3 |
| 结果 | `passed` |

数值验证不使用宽松百分比：Holder 按 `1e36` 索引与个人余数精确计算；费用和发行收入按整数权重
精确分配；回购按 preview、event、budget、liability 和 total supply 交叉验证；LP 只在单位取整必需时
使用明确的交叉乘法误差上限。

## 范围边界

T02 使用 mockSPCX 和 Sepolia 官方 V4 的本地 fork。真实 Stove 行为、BSC 最终兼容性、正式费用/钱包参数、
T05 攻击面与压力验证、安全审计和发布包仍属后续门禁。
