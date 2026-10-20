# P0 第一轮实验与验收记录

> 本页保留当时的历史审计/实现结果；旧测试网络入口与地址已撤下。当前 BSC Testnet 全流程以 `make fork-test` 和[本轮验收](../validation/t02-test-asset-lifecycle.md)为准。
日期：2026-09-16。范围：D02、E01 关闭证据，以及 V01–V05、D03–D07、T01 的第一轮可复现实验。`src/experiments` 和 `P0CompositeHook` 均为实验资产，不进入生产部署清单。

## 1. 固定环境与复现

- Foundry：`v1.8.3`，commit `cae51ad458f6abb64852b7709eb784352429825d`。本轮从官方 release 下载 Darwin arm64 包并核对 SHA-256 `562f9c2f9094e512f1efc1e005c79de7642c27ffc1e7e9dcf8e31baa54577d6e` 后执行。
- Solidity：`0.8.26`；Cancun；via IR；optimizer `44,444,444`；不写入 bytecode hash。
- V4 Core：`v4.0.0` / `e50237c43811bd9b526eff40f26772152a42daba`。
- V4 Periphery 链上匹配源码：`26dd1463283d171774d7dabb0de00c682333728d`。它与 Core 实验编译图分开固定，避免混用旧 gitlink。
- 固定 fork：旧测试网络 `11711072`、BSC `122065116`；完整地址、runtime hash、getter 绑定、许可证和字节码复现见 [D02 核验](../references/d02-foundation-verification.md)。

复现命令：

```bash
make deps
make test
make anvil-smoke
forge build --sizes
```

固定 fork 检查需要能读取相应历史状态的 archive RPC：

```bash
BSC_ARCHIVE_RPC_URL=... make official-fork-test-archive
```

当前默认测试结果：17 个 Solidity suite，80 passed、0 failed、2 个因未配置 archive RPC 而明确 skipped；独立 Python 模型 12 passed。Anvil chain ID 31337 上广播 6/8/18 位 mockSPCX、测试登记替身及登记交易。免费公共 RPC 能读取部分历史代码，但不能稳定提供 Foundry fork 所需的历史账户证明，因此不作为 CI 可用性假设。

## 2. E01 环境交付

| 交付 | 文件 / 证据 | 结果 |
| --- | --- | --- |
| Foundry 与依赖固定 | `foundry.toml`、`Makefile`、`remappings.txt`、`tools/check-*.sh` | 可从空 `lib/` 重装固定 revision，并拒绝版本或依赖树漂移 |
| 本地自动门禁 | `make ci` | 固定 Foundry v1.8.3，执行依赖核对、格式、构建、测试和 Anvil smoke；按项目要求不维护 GitHub Actions workflow |
| mockSPCX 与来源替身 | `src/mocks/MockSPCX.sol`、`MockAssetRegistry.sol` | 主精度 18，变体精度 6；部署脚本可复制实例 |
| 最小 V4 结算 | `test/integration/V4Settlement.t.sol` | 真实本地 PoolManager 初始化、加仓、双向 swap、价格限制部分成交通过 |
| 旧测试网络/BSC 配置门禁 | `src/config/NetworkConfig.sol`、`OfficialDeploymentFork.t.sol`及现行部署脚本预检 | 未知 chain ID、空代码、hash/绑定不符均失败；固定地址按链隔离 |
| Anvil | `tools/anvil-smoke.sh` | Cancun Anvil 启动、chain ID 校验、mock 广播通过 |

结论：E01 的本地与配置范围通过；没有向公共测试网广播。公共 旧测试网络 全周期广播属于后续 T02。

## 3. V01 部分成交与实收费

已证明：

1. `RevertingInputQuoter` 在真实 V4 PoolManager 中执行受控 swap 并用自有 selector 回滚，预演前后 slot0 和 PoolManager 两侧资产余额不变。
2. 同状态、同方向、同底层费率和同价格限制下，预演 `BalanceDelta` 与紧接的真实执行逐位相等。
3. F01 反例固定为回归向量：请求 100 raw、2%、池实际输入 49 raw，实付 50、费用 1、未用 50；不会收 51。
4. 全额整数台阶固定为回归向量：请求 51 raw、2%、完整池输入 49 raw时费用仍为 2，不能重新反解为费用 1。
5. `P0CompositeHook` 在同一真实回调路径完成买入指定侧收费、卖出非指定侧收费、实际数量复核和预演调用者限制；真实 Hook/Router 路径覆盖 paired asset 为 token0/token1、1%/2%/3% 和买卖两个方向。纯整数层另做 1,000 轮固定种子 fuzz。
6. `P0ExactInputRouter` 固定唯一执行入口，完成回滚预演、真实结算、最低净输出、截止时间、收款人、批量入口和付款人原位退款；Router 不保管临时余额。exact output、零输出和原生币路径明确拒绝。
7. V4 协议费开启时，预演、COOK Hook 费与协议费可组合且逐位复现；用户总支出仍不超过请求毛额。
8. 非授权 Router 不能伪造执行 payload，外部调用者不能伪装预演；Hook 配置只允许固定 owner 且每池只写一次。恶意 ERC-20 在 `transferFrom` 中重入 Router 被锁拒绝，外层结算保持成功。

V01 结论：通过。固定执行顺序为：推进旧账务 → 以最大净输入回滚预演 → 从实际池输入/输出计算费用 → 以用户 gross exact-input 真实执行 → Hook 核对预演数量 → Router 核对完整 delta、最低净输出与截止时间 → 只向付款人收取最终负债。任何状态变化导致预演数量不一致时整笔回滚；未使用输入始终留在付款人账户。该语义已在 D05 固化到正式接口，实验 Router 本身不列入部署包。

## 4. V02 与 D03 发行数值定稿

独立 Decimal 模型覆盖 3 个供应档 × FDV `{10,100,10000}` × 配对币精度 `{6,8,18}` × 两种排序，共 54 个向量；Solidity 再用官方 TickMath、SqrtPriceMath 与 FullMath 复核相同 tick 范围的发行库存。

- tickSpacing 暂按 60；初始 tick 按对数距离选择最近合法 tick，两种排序使用互为相反数的 native tick。
- 54 个向量均位于可用 tick 范围。观测到的最大实际 FDV 偏差为 `29.05610369 bps`（10 亿档、FDV 100、18 位、tick `±161160`）。最近 tick 的理论最坏边界约 `30.044 bps`。
- 54 个向量中官方整数数量计算得到的最大初始化尾差为 `29,898,376,402` raw MEME，即约 `0.000000029898376402 MEME`。
- 54 个向量逐一在真实本地 PoolManager 初始化并建立单边仓位；实际加仓 delta 只消耗 MEME、与官方数量计算逐位相等，且每组都能完成首买。
- 两种 token 排序均完成“到达远端边界 → 活跃流动性归零 → 反向交易重新激活并回到发行边界”的往返；外部 LP 覆盖全区间、包含现价、完全高于现价、完全低于现价四类仓位。
- 越界初始化价格由 PoolManager 拒绝；非 spacing 对齐、流动性溢出、零流动性、价格偏差或尾差超限由创建参数层拒绝。

V02 结论：通过。D03 同步定稿为：支持三档供应和 6/8/18 位测试配对资产；FDV 输入 `[10, 10,000]` 股币；最近合法 tick；价格偏差硬上限 `31 bps`；初始化尾差硬上限 `1e12 raw MEME`（0.000001 MEME），并同时服从用户给出的初始化价格和尾差限制。详见 [D03 发行数值规格](../specs/d03-issuance-parameters.md)。

## 5. V03 与 D04 账务精度定稿

已证明：

- 小时桶在下一小时线性释放，`3599/3600/3601` 秒和 `1/60/3599/3600/3601 raw` 边界不丢最终余数，释放量单调且不超过桶预算。
- holder 指数采用 `K=1e36` 的草案；供应最大值按 `10_000_000_000e18 = 1e28` raw；单次及每池累计已入账奖励拟限制为 `uint128`。`reward*K` 在 uint256 内安全。
- 个人按 `scaledEarned % K` 永久保留小数；全局 `numeratorRemainder < eligibleSupply`。余额组成改变时，全局 numerator 余数转入该池独立 scaled reserve，不能补给新人；凑满 K 后重新排入下一小时。
- 真实 V4 原生账本复现：`L=3`，100 次各 donate 1 raw，每次 poke 的合计领取为 0；100 次 donate 后只 poke 一次领取 99 raw。
- 固定 holder 排除集合草案：CookCore、对应 PoolManager、CookFactory、CookToken 自身、零地址及销毁地址。集合在初始化时冻结；普通托管/Router 不穿透排除，也不提供管理员增删入口。

新增 `RewardAccountingModel` 将累计五项分账、发行收益三项回流、holder 指数和 LP 原生账本接成完整状态机，并证明：

- 小额交易按累计收入重算差额；9 raw 到 10 raw 的分账储备完整回补，拆单不会永久少分；
- 新收入进入所在自然小时，不延长旧预算；2026-09-18 经济复核后，holder 空窗新收入/到期额以及供应严格低于奖励流首次预算供应基准 1% 后的未释放额改为转入回购，后续临时持仓不抬高该基准；LP 空窗仍保留并在恢复后进入当前归集、下一小时释放；
- holder 转账先按旧余额结算，个人小数保留；余额组成改变前隔离全局 numerator 余数，新进入者不能继承旧分母余数；
- LP 加减仓先按旧活跃状态推进。真实 PoolManager 证明新仓位不能领取加入前的 donate，`liquidityDelta=0` 可纯领取且不移动本金；
- 发行仓位股币收益只回流 holder/回购/Dev，零额调用不改变账务；平台和 LP 不二次分账；
- 跨 180 天推进的计算量与空闲小时数无关；同时间戳重复推进和 Core 自调用幂等；
- 每池累计已入账收入达到 `uint128.max` 后，下一笔正收入明确回滚；1,000 轮状态序列 fuzz 中，模型资产与全部用途负债逐步守恒。

V03 结论：通过。D04 同步固定 `K=1e36`、累计入账 `uint128`、余额/全局余数/个人余数位宽、固定排除集合、O(1) 小时状态及溢出失败语义，详见 [D04 账务与精度规格](../specs/d04-accounting-precision.md)。多池同资产聚合与组合 Hook 的真实转账仍属于 V05，而不改变本项单池整数语义。

## 6. V04 观察与真实回购

- 观察实验使用 2,048 容量；每个时间戳只保留一次最终状态，足以覆盖“每秒一次写入”的 1,800 秒窗口并保留边界点。时间戳 `uint40`，累计 tick `int64`，负 tick 平均向负无穷取整。
- 1799 秒拒绝、1800 秒通过；持续正时间零流动性重置窗口；同时间戳瞬时跨空区间不制造断档；状态变化先累计旧 tick。
- 1% TWAP 和 0.25% start-price 的保守整 tick 近似分别最多偏移 99 和 24 tick，不使用 tickSpacing=60 向外放宽。真实执行直接在 Q64.96 上计算精确 sqrt price：MEME 为 token0 时乘法向下取整，MEME 为 token1 时倒数除法向上取整，始终向允许区间内侧舍入。起始价约束最初为 0.5%，2026-09-18 的跨两次回购反例修复后收紧。
- 预算边界经 2026-09-18 经济复核修订为：`target=floor(B/10)`，目标非零时 `min=1 raw`；预算 0、1–9、10、99、100、101 raw 已覆盖。
- `P0CompositeHook` 的真实 swap、加仓和减仓路径都会先累计旧状态再写最终 tick/活跃流动性；持续零流动性会重置有效窗口，加回流动性后重新计满 1800 秒。
- `P0BuybackExecutor` 通过唯一受控 exact-input 路由执行：任何地址可触发但不能指定金额、收款人或限价；预算快照的 10% 是最大毛支出，价格限额内只要实际支出非零即可成功。
- 真实 PoolManager 已覆盖两种 token 排序、1799/1800 秒历史边界、299/300 秒冷却、完整 10% 成交、低于旧 1% 门槛的部分成交、起始价已越过 TWAP 上限、零流动性空窗和真实 `totalSupply` 减少。
- 失败路径不改变预算、成功冷却、池价格、观察记录或供应量；低于可执行最小值的预算保持原用途等待后续收入。

V04 结论：通过。实验执行器不进入生产部署包；D05 固定其外部接口语义，V05 继续验证内部回购与其他 Hook 账务组合时不递归 unlock。

## 7. V05 组合回调与 D07 资源经济阈值

`P0CompositeHook` 已把 V01/V03/V04 接入同一真实回调路径。组合测试证明：

- swap 收到真实 Hook 费后原子进入累计五项分账；预演仍不写账；失败会连同账务一起回滚；
- 加仓、减仓和 `liquidityDelta=0` 纯领取均先推进旧 LP 状态，再写 PoolManager 的真实活跃流动性；
- Token 余额回调按 PoolId 推进 holder 旧权益，领取先清负债再转账；恶意配对币在支付中重入领取被拒绝，没有双领；
- 发行仓位通过真实 V4 donate 与零流动性变化领取股币收入，再只进入 holder/回购/Dev，LP 和平台不二次分配；
- Hook 的开放回购入口先原子转移账务预算，再进入执行器、Router、PoolManager 并回到同一 Hook 的 swap 回调；整个调用链没有在已解锁回调中递归 `unlock`，输出被真实销毁；
- 两个 MEME 池共享同一配对资产和 Hook 时，账务、观察、预算与 PoolId 完全隔离。

压力检查首次发现 2,048 槽观察的线性回扫不满足资源目标，因此改为对环形数组的逻辑时间序做上界二分。写满并回绕后仍返回正确 30 分钟均价，单次饱和查询实测 40,460 gas，复杂度从 `O(2048)` 降为 `O(log 2048)`。

2026-09-18 使用固定 Foundry v1.8.3 复核的实验 runtime：`P0CompositeHook` 17,244 B、`P0ExactInputRouter` 9,057 B、`P0BuybackExecutor` 5,736 B、`RewardAccountingModel` 7,869 B、`ObservationModel` 3,160 B、`RevertingInputQuoter` 2,494 B。实验拆分不能相加或直接视作正式 Core 尺寸。关键组合实测：

| 路径 | gas | D07 门禁 |
| --- | ---: | ---: |
| 组合 exact-input：预演、结算、分账、观察 | 595,256 | 725,000（2026-09-18 V1.6 正式路径复核后校准） |
| holder 推进、清负债并 ERC-20 支付 | 212,799 | 350,000 |
| Hook 发起完整回购并真实销毁 | 522,413 | 900,000 |
| 2,048 槽饱和观察查询 | 40,460 | 150,000 |
| 两笔 batch exact-input（原实验） | 1,259,779 | 1,350,000 |

V05 结论：通过。D07 同步固定 2,048 容量、饱和查询复杂度、正式 Core `≤23,000 B`、各路径 gas 上限，以及深池、薄池、操纵、预算使用率和失败原子性的经济接受标准，详见 [D07 资源与经济验收阈值](../specs/d07-resource-economic-thresholds.md)。这些阈值将在 T04/T05 对正式产物重新执行。

## 8. T01 独立模型

`tools/reference_model.py` 不导入 Solidity artifact，独立计算收费、累计分账、小时状态、回购整数边界与精确限价、tick 对齐及 54 个发行向量；`test/reference_model_test.py` 固定 F01、整数台阶、9→10 raw 分账回补、LP 小时空窗恢复、holder 空窗转回购、新收入不延时、180 天闲置、回购边界、双排序向内限价、排序互逆和价格偏差上限。Solidity 测试使用官方 V4 数学和真实 PoolManager，二者没有让待测函数生成自身期望值。

T01 结论：通过。独立模型的 12 个固定测试与 Solidity 的 80 个测试分工明确，不读取 artifact 或调用待测合约生成期望值。

## 9. D05 接口与执行规格

D05 将生产边界固定为三个深模块：Factory 负责创建及原生发行费，Core 隐藏报价、PoolManager unlock、Hook 回调、账务、观察与回购，Token 只暴露 ERC-20、真实销毁及 holder 查询/领取。调用者不提供任意 PoolKey、Hook payload、费率或回购金额；正式交易仅承诺受控 `exactInput` 和原子 batch，外部 LP 继续使用官方 PositionManager。

`ICookFactory`、`ICookCore`、`ICookToken` 已定义创建预览、市场登记、交易预览/执行、领取、发行仓位结算、开放回购、固定查询、事件和可处理错误。接口独立通过 Solidity 0.8.26 编译；其中 `previewExactInput` 有意不标记 `view`，因为受控回滚预演会进入 PoolManager。完整调用顺序、失败原子性和不支持能力见 [D05 接口与执行规格](../specs/d05-interfaces-and-execution.md)。

D05 结论：通过。实验合约的部署拆分不是生产兼容承诺；正式实现可以深化内部模块，但不能扩大调用者对池身份、回调或资金目的的控制面。

## 10. G1 结论与下一轮顺序

E01、V01–V05、D02–D05、D07 与 T01 均已完成；测试资产、接口、整数语义、组合调用与资源门禁明确，没有遗留的 P0 资金正确性或组合可执行性问题。G1 通过，允许从 I01 开始正式合约实现；这不代表 P1 功能、真实 Stove 接入或生产部署已经完成。
