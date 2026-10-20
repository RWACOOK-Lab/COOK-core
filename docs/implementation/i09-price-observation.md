# I09 价格观察

> 本页保留当时的历史审计/实现结果；旧测试网络入口与地址已撤下。当前 BSC Testnet 全流程以 `make fork-test` 和[本轮验收](../validation/t02-test-asset-lifecycle.md)为准。
状态：P1 已完成；日期：2026-09-17。I09 把 P0 的观察实验收敛为逐市场生产状态，为 I10 回购提供固定 30 分钟 TWAP 和连续活跃流动性门禁。

## 状态与查询

- 每个市场持有独立的 2,048 槽环形数组。逻辑项保持 `uint40 timestamp`、`int64 tickCumulative`、`int24 tickAfter` 与 `activeAfter`；利用合法 tick × 完整 `uint40` 时间域严格落在有符号 61 bit 内的上界，把累计值安全编码后让两个逻辑观察共享一个物理存储槽。同一时间戳的连续写入覆盖当前逻辑槽，不消耗容量。
- 写入先用旧 `tickAfter` 累计从上一观察到当前时间的区间，再保存新 tick 和当前活跃流动性。负 tick 的 TWAP 除法向负无穷取整，与 V4 tick 语义一致。
- `validSince` 只表示连续活跃窗口的起点。持续正时间的零活跃流动性会使窗口失效；恢复后必须重新积累完整 1,800 秒。同时间戳的瞬时空档不引入正时间缺口。
- `consultTwap(token)` 在无交易的空闲期把最新 tick 延伸到当前区块时间，并通过逻辑时间序二分查找窗口起点，复杂度为 `O(log 2048)`。返回值保持 V4 原始 token1/token0 方向；`observation(token)` 暴露容量、索引、有效起点和最新检查点，供联调与监控使用。

## 状态变更覆盖

观察初始化发生在发行仓位已经写入 PoolManager 之后，因此初始 `activeAfter` 取真实 `getLiquidity(poolId)`；处于发行边界外侧的排序从非活跃状态开始，首笔买入进入区间后才启动有效窗口。

真实用户 swap 在 `afterSwap` 读取最终 slot0 与活跃流动性并写入；回滚预演明确跳过写入，整个 quote 不留下观察状态。外部 LP 加仓、减仓和 `liquidityDelta = 0` 纯领取都在 PoolManager 完成变更后写入。Core 发起的发行仓位初始化与收益结算可能跳过自身 Hook 回调，因此 `CookLaunchSettlement` 显式初始化或推进观察。I10 的内部回购已复用同一写入 seam。

为给观察和后续回购保留 Core 字节码空间，swap、手续费物化及 LP Hook 时序下沉到链接库 `CookHooks`；Core 仍持有全部市场、账务、执行 marker 和观察存储。两个观察共享一槽，避免每秒新增观察都支付一个完整冷 `SSTORE`；空小时流在同一自然小时且没有任何可释放价值时也跳过纯 checkpoint 写入，真实预算出现后仍按原起点推进。正式部署需要先部署并链接 `CookObservation`，再链接依赖它的 `CookHooks` 与 `CookLaunchSettlement`，最后固定其他库地址并计算 Core initcode/当前 `0x2fcc` Hook salt。任何库地址变化都会改变最终 Hook 地址。

## 验收证据

`test/unit/CookObservation.t.sol` 的 8 项生产库单测覆盖 1799/1800 秒边界、空闲延伸、负 tick 向下取整、旧价累计旧时间、正时间零流动性失效与恢复、同时间戳覆盖、逆时拒绝、正负极值 tick × 完整 `uint40` 时间域，以及 2,048 槽写满回绕。饱和状态查询实测约 `16,523 gas`，低于 D07 的 `150,000 gas` 上限。

`test/integration/CookCoreTrading.t.sol` 使用真实 PoolManager 继续覆盖：

- MEME 为 token0/token1 时，初始化检查点与 PoolManager tick/活跃流动性一致，真实 swap 写最终状态；
- swap 预演不改变观察，真实 swap 按旧 tick 累计已经过去的时间；
- 外部 LP 加仓、纯领取、减仓以及 Core 内部发行仓位结算均推进检查点；
- 从非活跃边界恢复后，1799 秒仍拒绝、1800 秒允许空闲 TWAP 查询。

Core 空闲查询实测约 `7,061 gas`。I09 完成时全量 `forge test` 为 147 项通过、2 项因未配置 BSC/旧测试网络 RPC 跳过；Python 独立模型 12 项通过，Anvil smoke 通过。`forge build --sizes --skip test` 测得 CookCore runtime `22,311 B`，低于项目 `23,000 B` 门禁并保留 689 B；测试特意把交易推进到创建后的下一秒，使其真实新增观察，普通单笔 exact-input 实测 `648,653 gas`，仍在 D07 的 `650,000 gas` 门禁内。I10 随后按此约束把回购编排下沉到链接库，并把 PoolManager 执行保留在独立执行器。
