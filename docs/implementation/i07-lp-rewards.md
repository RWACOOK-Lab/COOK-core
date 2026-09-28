# I07 外部 LP 与时间奖励

> 历史实现记录：2026-09-28 的 [D08 Creator 初始 LP 收益权](../specs/d08-creator-lp-rewards.md)已替代本阶段的 LP 小时流。当前 LP 奖励在交易时逐段归属，本文件仅解释此前实现。

状态：P1 已完成；日期：2026-09-17。I07 把交易费的 LP 30% 份额接入独立的 O(1) 小时流，并在 V4 原生 `donate / feeGrowth` 账本中完成最终归属；COOK 不保存外部仓位所有人、NFT 或份额账本。

## 实现边界

- 本阶段曾将 `CookCore` 的 Hook 权限掩码由 `0x05cc` 迁移为 `0x0fcc`，新增 `beforeAddLiquidity` 与 `beforeRemoveLiquidity`。P1 复查加入 `beforeInitialize` 后，当前正式掩码为 `0x2fcc`。V4 在仓位费快照及流动性变化前执行这两个回调，因此旧时间奖励必定先写入旧 `feeGrowth`；同时间戳加入的新仓位不能追溯领取。
- 实际 swap 在改价前推进 LP 时间流；预演不推进也不转资产。发行初始化、外部增减仓和 `liquidityDelta=0` 纯领取均复用相同回调边界。加减仓完成后只读取 V4 的真实活跃流动性，不维护影子流动性。
- 到期预算在有活跃流动性时由 `CookLpRewards` 原子调用 `donate`、支付配对资产并同步减少 Core 负债；没有活跃流动性时进入 `lpRescheduleReserve`。活跃流动性恢复后先推进旧空窗，再把储备放入当前自然小时，最早下一小时释放。
- `ledger.lp` 仅作为极端情况下超过 V4 单次 `int128` delta 上限的待捐赠余额，不代表 LP 所有权；正常路径到期即捐赠。`accounting()` 分别报告归集、尚未完成释放/捐赠和空窗储备。
- Core 的资金支付、分账和视图进一步收敛到 `CookPayouts` 与 `CookRewardMath`，LP 原子结算收敛到 `CookLpRewards`。这保持 Hook 接口窄小，并使 Core runtime 留在 D07 门禁内。

## 验收证据

`test/integration/CookLpRewards.t.sol` 使用仓库固定版本的官方 PositionManager：

- 同一时刻新增全区间与指定区间仓位，新增仓位均不能领取加入前已经过去的奖励；
- 多仓位在后续 donate 中按 V4 原生 feeGrowth 参与，价外仓位不领取，仓位 NFT 转移后由新所有人领取；
- `liquidityDelta=0` 纯领取不移动本金，实测 gas 为 `54,144`，低于 D07 的 `500,000` 上限；
- 退出操作在移除流动性前结清已经过去的时间奖励，完全退出并销毁 NFT 后不再参与后续奖励。

`CookProductionMath.t.sol` 补充正式 LP 空窗状态机测试：空窗到期预算进入储备，恢复时不即时发放，重新归集后从下一小时线性释放。`V4NativeRounding.t.sol` 继续固定 V4 原生舍入口径，包括逐次 1 raw poke 与批量领取差异，不增加补偿账本。

全量 `forge test` 为 132 项通过、2 项因未配置 BSC/Sepolia RPC 跳过；`forge build --sizes --skip test` 测得 CookCore runtime `22,558 B`，低于 D07 的 `23,000 B` 门禁。I07 完成后，I08 发行仓位收益回流与 I09 价格观察可按计划并行推进。
