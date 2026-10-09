# COOK 合约开发 TODO

基于产品设计 V1.10；更新日期：2026-10-08。详细依赖、交付物和验收标准见[实施计划](docs/COOK-contract-implementation-plan.md)及[D08 Creator 初始 LP 收益权](docs/specs/d08-creator-lp-rewards.md)。已勾选任务表示对应阶段的历史验收完成；本轮收款地址变更须单独重跑全部相关门禁，不能以历史测试计数代替。

- [x] **D08｜Creator 初始 LP 收益权。**固定 Creator 领取永久锁仓的股币/MEME 费用；COOK 股币侧交易费的 LP 30% 在成交时按实际经过的价格段与活跃流动性即时记入 V4，外部 LP 保持官方仓位管理。负责人：Codex；验收证据：[D08 规则及验收记录](docs/specs/d08-creator-lp-rewards.md)；历史验证记录保留在该文档，本轮必须重跑相关合约和 fork。发布前审计仍未完成。

- [x] **F01｜独立手续费收款与换址。**Factory 两个全局地址、独立权限转让、全部历史未领/未来收入归新地址；Core 平台交易费读 Factory。同步 Subgraph、部署/恢复/T02 脚本、ABI、所有相关文档和 not_deployed TO-MM，完成格式/lint/build/ABI/deploy-test/test/Anvil/deploy-core-fork/T02/D08/索引门禁。负责人：Codex；本轮 `make fmt/lint/build/abi-check`、deploy-test 31 项、全量 Solidity 271/Python 14/Node 31 项、Anvil smoke、部署 fork、D08 fork 和 T02 fork 全通过；索引配置 16/映射 18 项、codegen/build 通过。Core 24,190 B、Factory 22,132 B，满足尺寸门禁。T02 本轮证据见 [验收记录](docs/validation/t02-test-asset-lifecycle.md)；无 commit/push 或公共网络广播。

P0 = 实现前必须解决；P1 = 完整 V1 开发与验证；P2 = 发布前必做。只有交付物和验收证据齐全才勾选；进行中在对应行补充负责人、记录链接和阻塞原因。不因勾选计划任务而自动开展主网部署。

已确认 Q09–Q11：创建时可指定固定 Dev 收款地址，默认创建者；图标等资料完全链下管理；创建和首买分两笔，创建者没有首买顺序保证。相关实现及验收要求已纳入下列任务。

环境已确认：本地 Anvil；Sepolia（chain ID 11155111）用于官方 V4 的最新区块 fork 联调，所有 T02 状态修改和交易仅发生在 localhost；生产目标为 BSC，发布前保留本地 BSC fork 与真实 Stove 回归。P0/G1、P1 正式实现 I01–I11 及 T02–T04 已验收；[P1 实现复查](docs/reviews/p1-implementation-review-2026-09-18.md)已修复初始化抢占和部署恢复问题，[T04 仿真](docs/validation/t04-economic-availability.md)进一步修复多窗口旧预算提取反例。下一执行重点为 T05 与 G2，尚不进入 P2 发布。

## 1. P0 资料、实验与规格

- [x] **D02｜P0｜底座与工具版本。**分别核对 Sepolia/BSC 部署、源码/字节码、Hook 权限、依赖许可证、编译/EVM 配置、Foundry 版本与固定 fork 区块。依赖：无。负责人：Codex；交付物：[D02 核验](docs/references/d02-foundation-verification.md)；验收证据：两链固定区块 runtime hash/绑定与 PoolManager、PositionManager immutable-aware 逐字节复现。
- [x] **E01｜P0｜实验环境。**初始化 Foundry、Anvil/fork、测试与本地自动门禁；部署 mockSPCX 和测试来源校验替身，按需复制实例/增加精度变体；完成最小 V4 结算检查和 Sepolia 配置，本项不要求公共网广播。依赖：D02。负责人：Codex；交付物：`foundry.toml`、`Makefile`、`src/mocks`、`src/config`、`script`、`tools/check-toolchain.sh`、`tools/check-dependencies.sh`、`tools/anvil-smoke.sh`；验收证据：[P0 第一轮实验记录 §1–2](docs/experiments/p0-validation-2026-09-16.md#1-固定环境与复现)。按项目要求不维护 GitHub Actions workflow，等价检查统一由 `make ci` 在本地或外部流水线调用。
- [x] **V01｜P0｜部分成交实收费。**验证预演、实际费用、真实成交、未用输入和路由限制。依赖：E01。负责人：Codex；交付物：`P0ExactInputRouter.sol`、`P0CompositeHook.sol`；验收证据：[实验记录 §3](docs/experiments/p0-validation-2026-09-16.md#3-v01-部分成交与实收费)，真实 PoolManager 覆盖三档费率、双排序买卖、协议费、零输出、批量、退款、最低净输出、截止时间、伪造入口和 Token 回调重入。
- [x] **V02｜P0｜发行数值与区间。**验证三档、精度、排序、价格边界、首买及外部 LP。依赖：E01。负责人：Codex；交付物：`IssuanceInventoryMath.sol`、`V4IssuancePosition.t.sol`；验收证据：[实验记录 §4](docs/experiments/p0-validation-2026-09-16.md#4-v02-与-d03-发行数值定稿)，54 组真实单边仓位及首买、双排序远端恢复、全区间/指定区间外部 LP 通过。
- [x] **V03｜P0｜时间奖励与账务。**验证分账储备、分红小数、小时桶、原生 LP 时序及空窗处理。依赖：E01。负责人：Codex；交付物：`RewardAccountingModel.sol`、`HourlyReleaseMath.sol`、`HolderIndexMath.sol`；验收证据：[实验记录 §5](docs/experiments/p0-validation-2026-09-16.md#5-v03-与-d04-账务精度定稿)及 2026-09-18 经济修订，累计分账、完整小时状态机、holder 空窗转回购、LP 空窗恢复、旧状态先结算、发行收益回流、自调用、数月闲置和总账守恒通过。
- [x] **V04｜P0｜观察与回购约束。**验证有效历史、排序、限价及 1 raw～10% 支出。依赖：E01、V02。负责人：Codex；交付物：`ObservationModel.sol`、`BuybackMath.sol`、`P0BuybackExecutor.sol`；验收证据：[实验记录 §6](docs/experiments/p0-validation-2026-09-16.md#6-v04-观察与真实回购)及 2026-09-18 经济修订，双排序、精确 sqrtPrice 限价、1799/1800 秒、299/300 秒、低于旧 1% 门槛的部分成交、LP 空窗及真实销毁通过。
- [x] **V05｜P0｜组合回调与成本。**在同一实验 Hook 中验证核心路径、跨池及资源成本。依赖：V01、V02、V03、V04。负责人：Codex；交付物：`P0CompositeHook.sol`、`P0Composition.t.sol`、饱和观察二分查询；验收证据：[实验记录 §7](docs/experiments/p0-validation-2026-09-16.md#7-v05-组合回调与-d07-资源经济阈值)，覆盖 LP/纯领取、Token 回调、发行收益、内部回购、同股币多池、双领重入与 2,048 槽压力。
- [x] **D03｜P0｜发行数值定稿。**FDV 输入业务范围为 10～10,000 股币，参考默认 100；固定三档供应、6/8/18 位测试配对资产、最近 tick、31 bps 偏差及 `≤1e12 raw MEME` 尾差。依赖：V02。负责人：Codex；交付物：[D03 发行数值规格](docs/specs/d03-issuance-parameters.md)；验收证据：[实验记录 §4](docs/experiments/p0-validation-2026-09-16.md#4-v02-与-d03-发行数值定稿)。
- [x] **D04｜P0｜账务精度定稿。**固定整数百分点累计分账、`K=1e36`、累计入账 `uint128`、个人/全局余数隔离、O(1) 小时状态及固定 holder 排除集合。依赖：V03。负责人：Codex；交付物：[D04 账务与精度规格](docs/specs/d04-accounting-precision.md)；验收证据：[实验记录 §5](docs/experiments/p0-validation-2026-09-16.md#5-v03-与-d04-账务精度定稿)。
- [x] **D05｜P0｜接口与执行规格。**固定部分成交路径、三个合约 Interface、路由、事件、查询与错误语义。依赖：D02、D03、D04、V01、V04。负责人：Codex；交付物：[D05 接口与执行规格](docs/specs/d05-interfaces-and-execution.md)、`src/interfaces/ICookFactory.sol`、`ICookCore.sol`、`ICookToken.sol`；验收证据：[实验记录 §9](docs/experiments/p0-validation-2026-09-16.md#9-d05-接口与执行规格)。
- [x] **D07｜P0｜资源与经济验收阈值。**固定 2,048 槽观察、`O(log n)` 饱和查询、Core 尺寸与各路径 gas 门禁，以及深池/薄池/操纵/预算使用率接受标准。依赖：V05。负责人：Codex；交付物：[D07 资源与经济验收阈值](docs/specs/d07-resource-economic-thresholds.md)；验收证据：[实验记录 §7](docs/experiments/p0-validation-2026-09-16.md#7-v05-组合回调与-d07-资源经济阈值)。
- [x] **T01｜P0｜独立模型与回归向量。**将数学口径及已知反例变成可复现基准。依赖：D03、D04、V01、V03。负责人：Codex；交付物：`tools/reference_model.py`、`test/reference_model_test.py`；验收证据：[实验记录 §8](docs/experiments/p0-validation-2026-09-16.md#8-t01-独立模型)，独立覆盖收费反例、54 组发行、累计分账、小时空窗/长闲置、回购整数边界与双排序精确限价。
- [x] **G1｜实现规格就绪。**E01、V01–V05、D02–D05、D07、T01 全部完成，测试资产假设明确，无未解决的资金或组合可执行性问题；D01/D06 留到 P2。验收证据：[P0 实验记录](docs/experiments/p0-validation-2026-09-16.md)、[P0 实现复查](docs/reviews/p0-implementation-review-2026-09-18.md)与 D03/D04/D05/D07 四份定稿规格；允许进入 I01，不代表正式合约或生产接入已完成。

用户已明确前期使用 mockSPCX，Stove 资料在部署阶段提供。因此 D01 不阻塞 G1/G2，真实接入回归仍在 P2 必须完成；测试来源接口不当作官方 ABI。D03/D04 可在各自验证完成后提前定稿。

## 2. P1 正式实现

- [x] **I01｜P1｜公共配置、整数计算与接口。**依赖：G1。负责人：Codex；交付物：`src/types/CookTypes.sol`、`src/libraries/Cook*.sol`、三个正式 Interface；验收证据：[I01 实施记录](docs/implementation/i01-foundation.md)与 `CookProductionMath.t.sol`，覆盖 54 组发行向量、收费/分账/小时/holder/回购固定向量、失败门禁及 1,000 轮 fuzz。
- [x] **I02｜P1｜CookToken。**名称/符号、一次铸造、转账、真销毁、有效余额和 holder 权益；不新增资料链接或元数据管理入口。依赖：I01。负责人：Codex；交付物：`src/CookToken.sol`、内部 Core/Token accounting seam；验收证据：[I02 实施记录](docs/implementation/i02-cook-token.md)与 `CookToken.t.sol` 8 项单测。
- [x] **I03｜P1｜CookCore 基础。**市场登记、用途隔离、凭证账务、回调控制与当前合法收款人支付；区分创建者和 Dev 收款地址。依赖：I01。负责人：Codex；交付物：`src/CookCore.sol`；验收证据：[I03 实施记录](docs/implementation/i03-cook-core-base.md)与 `CookCoreBase.t.sol` 10 项单测。
- [x] **I04｜P1｜发行与 CookFactory。**测试来源规则与生产接入位置、原子创建、Dev 收款地址校验和固定、BNB 费、锁仓、尾差销毁及 BNB 领取；创建不包含首买，真实来源校验待 D01 补齐。依赖：I02、I03。负责人：Codex；交付物：`src/CookFactory.sol`、Core 内部发行 seam 与 `IAssetRegistry`；验收证据：[I04 实施记录](docs/implementation/i04-factory-issuance.md)与 `CookFactoryIssuance.t.sol` 9 项真实 V4 集成测试，覆盖 18 组发行矩阵、原子回滚、初始化抢占和原生费用隔离。
- [x] **I05｜P1｜交易与收费。**部分成交、五项分账、储备及兼容路由接入。依赖：I04。负责人：Codex；交付物：`src/CookCore.sol`、`src/CookSwapExecutor.sol` 及内部 swap callback seam；验收证据：[I05 实施记录](docs/implementation/i05-trading-fees.md)与 `CookCoreTrading.t.sol` 13 项真实 V4 集成测试，覆盖三档费率、双排序买卖、部分成交、累计储备、批量回滚、伪造入口、观察写入及 D07 gas/尺寸门禁。
- [x] **I06｜P1｜小时预算与 holder 联动。**归集、释放、空窗转回购、权益记录与股币领取。依赖：I02、I05。负责人：Codex；交付物：`src/CookCore.sol`、`src/CookToken.sol`、`CookRewardMath.sol`、`CookMarketValidation.sol`；验收证据：[I06 实施记录](docs/implementation/i06-holder-rewards.md)与 `CookHolderRewards.t.sol` 9 项真实 V4 集成测试，覆盖线性释放、转让旧状态、退出前已赚权益、零供应/供应跌破流首次预算供应基准 1% 时未释放额重定向、临时大额持仓不抬高基准、1% 对照、跨小时新收入和 180 天 O(1) 领取。
- [x] **I07｜P1｜外部 LP 与成交奖励。**当前按成交段和活跃 liquidity 即时分配，使用官方原生费用账本、NFT 权限及纯领取。依赖：I06。负责人：Codex；交付物：`src/CookCore.sol`、`CookLpRewards.sol`、`CookRewardMath.sol`、`CookPayouts.sol`；验收证据：[I07 实施记录](docs/implementation/i07-lp-rewards.md)与当前 `CookLpRewards.t.sol`，覆盖逐段归属、全区间/指定区间、多仓位、NFT 转移、纯领取和退出。
- [x] **I08｜P1｜Creator 发行仓位收益。**任何人结算固定仓位双资产费用，仅固定 Creator 领取；本金不动、零额快照保护、收益不回流玩法。交付物：`CookLaunchSettlement.sol`、Core/Creator 账本与事件；历史实现及当前说明见 [I08](docs/implementation/i08-launch-position-recycling.md)、[D08](docs/specs/d08-creator-lp-rewards.md)，本轮相关回归重新运行。
- [x] **I09｜P1｜价格观察。**有效窗口、排序、容量与全部状态变更路径。依赖：I07。负责人：Codex；交付物：`CookObservation.sol`、`CookHooks.sol`、Core 的逐市场观察状态与 `observation`/`consultTwap` 查询；验收证据：[I09 实施记录](docs/implementation/i09-price-observation.md)、`CookObservation.t.sol` 8 项单测及 `CookCoreTrading.t.sol` 观察集成用例，覆盖 1799/1800 秒、旧价计时、负 tick、完整时间域、零流动性恢复、同时间戳、2,048 槽回绕、双排序、预演无残留、swap/LP/纯领取/内部结算路径。
- [x] **I10｜P1｜回购销毁。**预算快照、比例/时间/价格约束、净输出及真实销毁。依赖：I06、I08、I09。负责人：Codex；交付物：`src/libraries/CookBuyback.sol`、`CookBuybackMath.sol`、`CookSwapExecutor.sol` 的受控回购模式与 Core 公开入口；验收证据：[I10 实施记录](docs/implementation/i10-buyback-burn.md)、`CookBuyback.t.sol` 9 项真实 V4 集成测试及生产数学单测，覆盖双排序、0/9/10 raw、1799/1800 秒、299/300 秒、低于旧 1% 门槛的部分成交、双重价格限制、平均净输出、失败全回滚、免 COOK 费和真实销毁。
- [x] **I11｜P1｜联调接口交付。**查询、事件、错误、报价与交易样例、路由清单。依赖：I10。负责人：Codex；交付物：[V1 合约联调手册](docs/integration/v1-contract-integration.md)、`abi/ICookFactory.json`、`abi/ICookCore.json`、`abi/ICookToken.json` 与 `make abi`；验收证据：[I11 交付记录](docs/implementation/i11-integration-handoff.md)、公开查询/部署绑定测试及全量回归，创建实际量、用途账、应得/领取、回购结果和新收入/回流事件均有唯一口径。

I02 与 I03 可并行；I08 与 I09 可并行。每项完成包含自身测试；以下测试任务随实现开展，不留到最后才启动。

## 3. P1 测试与完整验收

- [x] **T02｜P1｜测试资产全周期重跑。**在最新 Sepolia 的隔离 Anvil fork 上，25 个角色、双市场、13 个 Holder 三窗口、四类 LP、Creator/Dev/回购及资产背书，增加独立发行费/交易费收款人换址和新地址领取历史及未来收入。所有交易仅发送到 localhost；本轮 `make t02-fork` 必须真实执行。交付物：[完整流程](docs/validation/t02-sepolia-fork-lifecycle-guide.md)、[本轮验收](docs/validation/t02-test-asset-lifecycle.md)及每次运行自动生成的脱敏证据。本轮退出码 0，19 笔部署、186 笔生命周期交易、15 个预期失败、336 项数值检查，失败为零，状态 `passed`。
- [x] **T03｜P1｜状态序列模糊测试与资金不变量。**I03 后开始；最终依赖：I11、T01。负责人：Codex；交付物：`test/invariant/CookStatefulInvariant.t.sol`、Foundry invariant profiles；验收证据：[T03 验收记录](docs/validation/t03-stateful-invariants.md)，两个共享资产市场上 11 类公开动作均实际命中，5 项 invariant 各完成 64×64 状态调用且 Handler 零回滚，覆盖资产背书、累计收入、供应销毁、holder 权益、跨池隔离、失败回购原子性及外部 LP。
- [x] **T04｜P1｜经济与可用性仿真。**D07 后开始；最终依赖：D07、I10。负责人：Codex；交付物：`CookEconomicSimulation.t.sol`、`CookNarrowLpSimulation.t.sol`、V1.8 收入代际门禁；验收证据：[T04 验收记录](docs/validation/t04-economic-availability.md)。新增仿真先复现 5 窗口正收益源码反例，并证明仅收紧单次限价会在 10 窗口再次失效；修复后同一收入快照最多连续回购两次，后续需至少等于上一笔实际支出的新增真实收入。既有 36+18 组矩阵继续通过；新增 12 组十窗口攻击全部负收益，双排序连续 6 轮新增预算均推进，窄区间 LP、30 天无人调用、零流动性断档和共享资产跨池场景通过。
- [ ] **T05｜P1｜攻击面、资源和压力验证。**随实现推进；最终依赖：I11、D07。回调/重入、长期空闲、gas 与尺寸检查通过。
- [ ] **G2｜测试资产上的 V1 功能验收。**I01–I11 与 T01–T05 完成；mockSPCX 及测试变体上的硬性不变量、经济标准和资源限制通过，不代表真实 Stove 已兼容。

## 4. P2 部署实参与发布准备

- [ ] **D01｜P2｜真实 Stove 接入与回归。**待用户部署阶段提供官方资料，核对登记/资产行为、补齐生产来源校验和必要适配，完成真实资产回归；完成依赖：G2。资料可提前整理。
- [ ] **D06｜P2｜部署实参。**确定 BNB 发行费 wei 值、发行费和平台交易费两个初始收款钱包与网络配置，验证收款地址可用。依赖：D02；可提前准备，不阻塞 G1。
- [ ] **R01｜P2｜安全复核、修复与部署演练。**包含真实来源校验和资产适配的最终版本，完成独立审计、本地 BSC fork 最终兼容性/资源回归；公共测试网演练使用 Sepolia。依赖：G2、D01、D06。
- [ ] **R02｜P2｜可重现发布包。**固定源码、构建产物、ABI、地址/权限参数、验证步骤及运维说明。依赖：R01。
- [ ] **G3｜发布准备完成。**D01、D06、R01、R02 全部通过，真实资产接入和部署实参齐全；实际主网发布另行执行。

任务关闭时在对应行附上：`负责人：…；交付物：…；验收证据：…`。改变收费、收益归属或权限时，先更新产品设计版本，再同步本计划和回归向量。
