# I06 小时预算与 holder 联动

状态：P1 已完成；日期：2026-09-17。I06 将 I05 产生的 holder 配对资产预算接入 D04 的自然小时状态机，并把到期预算转换为 CookToken 中唯一的一份全局指数和个人权益；Core 继续托管并支付真实配对资产。

## 时间预算与空窗处理

- 每个市场在 Core 保存当前自然小时的 `currentCollected`、上一小时释放段、累计已释放量和兼容查询字段 `rescheduleReserve`。交易收入先推进旧状态，再进入当前小时，因而不会延长旧预算的截止时间。
- 归集预算只在下一自然小时线性释放。跨越任意数量的空小时仍只执行一次状态推进，没有按小时或 holder 扫描。
- 没有有效供应时，新产生或到期的 holder 份额直接转入同市场回购预算。每条流首次形成未释放预算时固定当时的有效供应基准；余额变化后供应为零或严格低于基准 1% 时，Core 先用旧供应结清截至退出时的已赚权益，再将当前归集及尚未释放的预算转入回购。同一时间戳的新分账和凑整余数同样重定向；后续临时持仓不能抬高基准，达到 1% 的剩余 cohort 不误触发。
- `pendingHolderDividends` 以只读方式投影尚未 checkpoint 的时间和 Token 指数，不写 Core 或 Token 状态。领取、转账、买卖、销毁以及 Dev/平台领取都会推进 holder 时间状态。

## Core / Token 权责

- Core 只保存时间预算、已归属 holder 负债和配对资产总负债；CookToken 独占 `K=1e36` 的全局指数、全局除法余数、个人 checkpoint、可领取整数和个人 scaled 余数。
- CookToken 在任何余额组成变化前先回调 Core，Core 用旧有效供应分配已到期预算；Token 随后结算转出/转入账户，再改变余额和有效供应。因此新余额不追溯旧奖励，卖光账户仍保留既得权益和个人余数。
- 有效余额组成改变前，全局 numerator 余数被隔离；隔离值凑成完整 raw 配对资产单位时，从已归属负债退出。若同一次变化使有效供应为零或触发 1% 供应坍缩，则完整 raw 单位直接转入回购；否则才退回当前小时归集预算，避免 Token 在余额更新后的余数回调重新打开已清退的 holder 流。
- 领取由 CookToken 发起。Core 先推进时间并让 Token 清空该 holder 的已记录整数权益，再减少 holder/资产负债，最后执行严格 ERC-20 转账；失败或重入会使整笔交易回滚。

## 模块与部署约束

小时推进和累计分账位于链接库 `CookRewardMath`。为满足 D07 的 Core 尺寸门禁，市场登记的纯参数/身份校验下沉到无状态链接库 `CookMarketValidation`；它不持有资产或业务存储，Core 仍是唯一市场账本和托管边界。

I07 完成后，部署产物必须先部署并链接 `CookRewardMath`、`CookMarketValidation`、`CookLpRewards` 与 `CookPayouts`，再计算 Core initcode 和满足当前 `0x2fcc` 权限掩码的 Hook 地址。库地址属于可重现发布参数；改变库地址会改变 Core initcode，因而必须在 Hook salt 挖掘和 Factory 地址绑定前固定。Foundry 集成测试已验证链接后的 Core 字节码可部署；当前 Anvil smoke 继续验证本地环境与 mock 部署。

## 验收

`test/integration/CookHolderRewards.t.sol` 共 9 项真实 PoolManager 集成测试，覆盖：

- 下一小时线性释放、未 checkpoint 的只读 pending 查询和两段领取；
- 半小时全量转让时先结算旧持有人，Alice/Bob 各保留对应半段权益；
- 零 holder 新收入、空窗到期额及供应跌破流首次预算供应基准 1% 后的未释放预算转入回购；退出前已赚部分仍归旧 holder，尘埃持仓不能领取历史补贴，临时大额持仓进入再退出不会清退原预算，达到 1% 的对照保留预算；
- 跨小时新收入不延长先前预算的释放窗口；
- 180 天无操作后一次 O(1) 推进并领取，实测 `119,136 gas`，低于 D07 的 `350,000 gas` 门禁。

`CookProductionMath.t.sol` 另覆盖 1 / 60 / 3,599 / 3,600 / 3,601 raw 与 `uint128.max` 预算在 3,599 / 3,600 / 3,601 秒边界的累计释放；`CookToken.t.sol` 覆盖个人余数、转让顺序、固定排除集合和 Core-only accounting seam。2026-09-18 经济复核另增加最后退出、供应低于流首次预算基准 1% 时立即重定向、提前进入的 2 raw 持仓不能取得旧预算、临时大额持仓不能抬高既有基准，以及达到 1% 时不误清退的回归。

V1.6 补充修复后的全量 Solidity 回归为 209 项通过、3 项因未配置 RPC 跳过；V1.7 新增 4 项专项回归后，本机 Foundry 1.5.1 下为 213 项通过、0 失败、3 项按设计跳过，完整结果见本轮复查报告。Python 独立模型和 Anvil smoke 继续纳入 `make ci`；锁定的 Foundry 1.8.3 工具链下的最终尺寸与 gas 由 T05 重测。

后续 I07 已把 LP collecting 预算接入同一 O(1) 时间语义，并在真实 V4 外部仓位状态变化与纯领取前结清旧奖励。
