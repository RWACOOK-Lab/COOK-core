# I10 回购销毁

状态：P1 已完成，V1.8/T04 修订；日期：2026-09-20。I10 将 P0 的回购约束接入正式 Core、逐市场账本、I09 观察和真实 CookToken 销毁路径。入口保持为 `executeBuyback(token)`；任何人可触发，但不能指定金额、池、方向、收款人或限价。

## 执行与账务

- `CookBuyback` 在调用开始读取回购预算快照，目标支出为 `floor(B / 10)`；目标非零时最低实际支出固定为 1 raw。0～9 raw 无可执行目标并明确失败；预算 10 raw 可执行 1 raw。该修订允许预算远大于价格限额内深度时持续按可成交量推进。
- Core 在外部调用前从该市场的回购用途余额和共享配对资产负债中预留目标额，并把它转给 Core-only 的 `CookSwapExecutor`。执行器只允许用登记池买入 MEME，按真实 PoolManager delta 支付实际输入，把 MEME 发送回 Core，并退还未成交配对资产；Core 随后把退回额恢复到原市场账本。因此预算最终只减少实际支出，执行器不需要永久 ERC-20 授权，也不保留正常路径资产。
- Hook 以独立 buyback mode 校验 Core 的执行 marker、市场、精确输入上限和买入方向；它先推进 LP 时间奖励，但不收 COOK 交易费，成交后写入最终观察。用户交易 mode 及收费路径保持不变。
- 所有外部调用均位于 Core 的非重入事务内。非零支出、价格、资产背书、结算、净输出或销毁任一失败时，预算预留、LP 推进、池价格、观察、冷却、供应量和资产转移全部回滚。普通交易不依赖最近一次回购是否成功。
- T04 发现同一旧预算跨五至十个完整 TWAP 窗口可被持仓策略提取后，V1.8 增加收入代际门禁：同一 `cumulativeTradeFees + cumulativeLaunchRevenue` 快照最多连续成功两次；之后新增累计收入必须至少等于上一笔实际支出。失败以 `BuybackIncomeRefreshRequired` 原子回滚；达到门槛后重新计数，持续真实交易仍可推进。

## 时间、价格与销毁

首次成功不受哨兵时间戳限制；后续成功至少间隔 300 秒。回购必须先取得 I09 的连续活跃 1,800 秒算术平均 tick。`CookBuybackMath` 在 V4 原始 token1/token0 方向对两种排序分别计算内向 Q64.96 限价：统一配对资产/MEME 价格不能超过 TWAP 的 101%，也不能超过调用起始价的 100.25%，且不按 60 tick spacing 向外放宽。若起始价本身已越过 TWAP 上限则直接以 `PriceLimitExceeded` 失败。

PoolManager 的边际 sqrt price limit 之外，Core 还以实际配对资产支出计算最小 MEME 净输出。计算按 raw token 比率分支使用 Q192/Q128 与向上取整，覆盖完整 `uint160` sqrt price 域和不同 ERC-20 decimals；实际输出不足同样失败。这使池费或其他结算费用不能借“最终边际价格仍合规”绕过平均成交价限制。

成功输出只能进入 Core，并立即调用 `burnFromCore`，真实减少 Core MEME 余额和 `totalSupply`。只有完成销毁后才写入 `lastSuccessfulBuyback` 并发出 `BuybackExecuted(token, caller, spent, burned, remainingBudget)`；调用者没有奖励或额外权限。

## 验收证据

`test/integration/CookBuyback.t.sol`、`test/economics/CookEconomicSimulation.t.sol` 和 `CookNarrowLpSimulation.t.sol` 的真实 PoolManager 测试覆盖：

- MEME 为 token0/token1 的公开触发、事件调用者、免 COOK 费、实际预算/负债减少、执行器零余额和真实总量销毁；
- 1799/1800 秒有效历史与 299/300 秒成功冷却边界；
- 0、9、10 raw 预算边界，以及足额 10% 成交、低于旧 1% 门槛的价格限额内部分成交仍成功；
- 起始价越过 TWAP 上限时，预算、冷却、池价格、观察和供应量不变；失败之后普通 exact-input 仍可执行；
- 生产回购路径实测约 `272,322 gas`，低于 D07 的 `900,000 gas` 门禁。
- 两种排序下连续 6 轮新增收入均刷新代际并成功销毁；12 组十窗口无新增收入策略只允许前两次执行，其余尝试原子拒绝且最终均为负收益；30 天无人调用、零流动性断档、窄区间外部 LP 和共享资产跨池场景通过。

`CookProductionMath.t.sol` 另以确定向量和 1,000 轮 fuzz 验证两种排序的平均净输出下限与向上取整。V1.8/T04 修复后的本机全量回归为 243 项通过、3 项因未配置 BSC/Sepolia RPC 跳过；Python 独立模型 14 项、Node 部署/ABI 13 项通过。`forge build --sizes --skip test` 测得 CookCore runtime `22,829 B`，低于 23,000 B 项目门禁 171 B；`CookSwapExecutor` 为 `12,118 B`。锁定 Foundry 1.8.3 的最终 gas、尺寸和 Anvil smoke 仍由 T05 重跑；正式部署需使用最终链接库图重新计算 Core initcode 和当前 `0x2fcc` Hook salt。
