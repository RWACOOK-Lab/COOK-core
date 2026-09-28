# T03 状态序列模糊测试与资金不变量

状态：按 D08 Creator 收益规则复核；日期：2026-09-28。测试对象是正式 `CookFactory`、`CookCore`、
`CookToken`、`CookSwapExecutor` 与真实 V4 `PoolManager`/`PositionManager`，不是只验证数学库的
替身。

## 状态机与公开 seam

`test/invariant/CookStatefulInvariant.t.sol` 部署两个共享同一 mockSPCX 的独立市场、两个普通持有
地址和一个官方 PositionManager 外部仓位。Handler 只经过公开入口交错执行：买入、卖出、转账、
主动销毁、时间推进、holder 领取、发行仓位结算、公开回购以及外部 LP 的增仓、减仓和纯领取。

固定 tracer sequence 会在模糊序列前先成功执行全部关键路径，并额外制造一次冷却期内失败回购。
因此测试不能靠随机调用全部回滚取得空洞通过；`invariant_validPathsAreNotVacuous` 持续检查每类路径
的成功计数。

## 持续不变量

1. Core 的 mockSPCX 实际余额始终覆盖共享资产负债，Core 持有的每种 MEME 覆盖该市场的 Creator MEME 待领额，Executor 不留配对资产或任一 MEME。
2. 每个市场的累计交易费和已结算 Creator 股币费用精确等于 Handler 从公开返回值独立累计的金额；holder 累计支付
   不超过该市场累计交易费。
3. 每个 Token 的当前供应量精确等于创建后供应量减去观察到的用户销毁和回购销毁；发行仓位收到的 MEME 费用归 Creator，不销毁；
   固定发行 liquidity 始终为非零且不可减少。
4. 两个市场的 PoolId、配对资产、Creator/Dev 地址、费率和权重不可变化；任一市场的交易、结算或回购不得
   改写另一个市场的账务。
5. holder 之间转账或主动销毁前后，两个受控持有人的既得 pending 总额不得下降。
6. 失败回购前后的预算、共享负债、Core 托管余额、供应量、池价格、观察和冷却逐项相等。

## 执行证据

默认 profile 固定 `runs = 64`、`depth = 64`、`fail_on_revert = false`，CI profile 为
`256 × 128`；随机种子沿用仓库固定的 `0x434F4F4B`。本地命令：

```bash
forge test --match-contract CookStatefulInvariantTest -vv
```

结果为 5 项 invariant 全部通过；每项执行 64 轮、每轮 64 次，共 4,096 次 Handler 调用，
11 个目标 selector 均命中且 Handler 自身零回滚。未发现需要修改生产源码的 T03 反例。
