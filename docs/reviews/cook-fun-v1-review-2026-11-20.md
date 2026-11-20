# Cook.fun V1 实施复查与修复任务

审查范围为 `74de1f460878..3c791e6e202d`，共 8 个本地提交。依据为 [PRD](../Cook_fun_PRD_v1.0_2026-11-20.md)、[实施计划](../Cook_fun_V1_contracts_subgraph_implementation_plan.md)和[进度记录](../Cook_fun_V1_implementation_progress.md)。发行及资金主路径已有真实 fork 成交证据。下一轮最值得做的是让验收能发现历史记录错误、移除旧协议的活动代码，并修正分红和配置边界。

## 实际复核结果

| 本轮检查 | 结果 |
| --- | --- |
| Foundry V1 测试 | `forge test --offline --match-path 'test/v1/*.t.sol' --summary` 通过 58 项，包含 1 个 stateful invariant、4,096 次调用 |
| Subgraph | `make subgraph-check` 的 codegen、编译、3 项 Matchstick 测试均通过 |
| 两套留存回执 | 分别核对 `ziB2XD` 和 `ayLgNR` 的交易哈希、成功状态、PoolId、方向和输入量。每套都有 72 个不同的普通成交哈希，三池各 12 买、12 卖，每个方向 12 个不同金额 |
| 同块独立复算 | 从 `ayLgNR` 原始回执重新运行整数模型，再只读查询现运行的本地 Anvil 和 Graph Node，固定块哈希 `0x2f64589ae329d7585e8387008abdf20609e4c31809f4bba538c0e11b9343592c`。现有比较项相符，涉及 3 池、80 条 Swap、11 条 burn、63 个奖励币周期、4 种资产。此次复用已有链历史，没有重新发起 72 笔交易 |
| 部署尺寸 | `forge build src --sizes --offline` 显示 Vault runtime 24,526 B，仅余 **50 B**。Factory initcode 47,401 B。改动 Vault 时需同时测两个产物 |

## 实现与产品规格

**P1 · 业务事件历史可以全丢而对账仍通过。** 在内存中分别对实际 GraphQL 快照做三个单变量检查：移除全部 **364** 条 `ledgerEvents`、改错收款角色和 signer/version、改错持有人的累计权重。三次均通过 `compareGraph`。现有断言确实核对了余额、领取汇总、成交和 burn，但这些结果不足以证明领取历史、跳过原因、权限和 TWAB 展示正确。按区块哈希、交易哈希、日志序号将受支持的业务事件与原始回执逐条匹配，并将角色及权重与同块 RPC 或独立积分结果比较。事件枚举要遵循数据源起始块和 handler 的实际语义。[对账实现](../../tools/v1-reconcile.mjs) · [实际查询字段](../../subgraph/v1/reconcile.graphql)

**P2 · 双币 claim 在首次外部付款时尚未扣完第二币负债。** `claimDividends` 先设置全部已领标记和 epoch.paid，随后逐币调 `_pay`，每次调用才扣该币 `totalLiability`。第一币转账期间，读取第二币会看到已领标记和旧负债。已有重入锁和 EVM 回滚保护最终结算，本次发现对应 PRD §9.5 规定的中间状态一致性。应先扣完所有本次应付款的负债，再执行逐币转账及实际到账检查，保留平台和 Dev 单币领取行为。另有一个较小的 API 差异：传入 `[A,A]` 会整批回滚；按 PRD 批内去重语义，同一权益应只付一次。建议在既有返回数组中保留第一个 A 的金额，重复位置返回零。[领取循环、批量校验和付款](../../src/v1/CookV1Vault.sol) · [当前接口说明](../integration/cook-fun-v1.md)

**P2 · 状态机测试尚未覆盖实际流出后的跨池偿付。** 当前 invariant 仅在单池随机执行 donate、harvest、移币或自烧，并断言原 NFT 的 L 恒等于初始值。单元和 fork 场景已分别覆盖领取及增仓。状态机还应覆盖共用 stock 的两个池交错领取、回购和复投，独立计算每次流出后的剩余负债，并验证原仓位 L 单调及供给守恒。报告分列各资金动作的成功调用数，避免随机序列只有 skip。[现有 handler 与断言](../../test/v1/V1Invariant.t.sol)

## 工程规范与旧版清理

**P1 · 默认入口仍会运行或部署旧协议。** `make deploy-core` 载入旧配置，调用旧 `deployCook`；`make ci` 默认跑旧 anvil-smoke，却未包含 V1 subgraph 检查。新版 Factory 和 Policy 的部署参数目前由 fork 脚本从测试角色构造。旧协议应退出活动源码、ABI 导出、默认部署、测试和索引；旧市场的已部署地址及用户查询、领取能力保留。V1 部署准备采用可配置且不广播的预演，验证发行费显式值、角色、官方依赖和模板。生产参数仍由责任方冻结。[Make 入口](../../Makefile) · [现有 V1 fork 部署](../../script/v1-fork.mjs) · [历史领取方式](../validation/legacy-deployments.md)

**P1 · 只安装 Docker、Compose 和 Make 的新环境无法直接运行端到端验收。** `make fork-test` 调用宿主 Forge 和 Node，JS 脚本又执行宿主 Docker CLI 来重启 graph。现有 tools 容器里的 `127.0.0.1` 指向其自身，且容器未获注入业务钱包参数。Graph 部署函数也没有生成 mapping 导入的绑定，当前工作区已有忽略目录 `subgraph/v1/generated`。应由 Make/Compose 负责服务生命周期，镜像运行工具链，并在实际 manifest 上先 codegen 后 deploy。在隔离实例验证从空产物、空卷运行，保留本地签名目标核验，凭证仅注入需要的进程。[Compose](../../compose.yaml) · [RPC 选择](../../tools/v1-fixture.mjs) · [Graph 部署](../../script/v1-reconcile.mjs)

**P2 · 金额读取和 tick 容量的配置校验会与 Solidity 不一致。** 用当前 YAML 解析器实测，裸整数 `9007199254740993` 经 Number 再转 BigInt 成为 `9007199254740992`，同值加引号则精确。当前样例的发行费采用字符串，但用户编辑的合法大整数可能被静默改值。另在 spacing=60 时，JS 的 tick 数分母为 29,575，锁定的官方 Core 计算为 29,576，边界上的 minLiquidity 可以通过预检而在构造函数失败。拒绝不安全的 Number 或无损解析整数，并对照锁定版本的 Core 增加一组数值边界测试。[配置读取及容量校验](../../tools/v1-fixture.mjs)

**P2 · 分段恢复缺少完整验收出口。** `--resume-maintenance` 完成维护并写入 onchain 结果后直接返回，正常模式后续执行的 Graph 部署对账、重启复核、短分叉重放和完整验证标记均被绕过。链上结果作为中间检查点合理；恢复模式应继续走共用的验收收尾，失败返回非零，并允许基于同一已确认链上结果重跑只读核对，避免重复执行业务交易。[恢复分支与正常收尾](../../script/v1-fork.mjs)

### 清理范围及保留清单

| 类别 | 操作 | 验收 |
| --- | --- | --- |
| 旧合约与实验 | 删除已替代的旧 CookCore/Factory/Token、Hook、Registry、SwapExecutor、QuickTrade、Stove、旧部署器及其专属 interfaces、libraries、experiments、mocks。同步删除仅服务它们的测试、脚本、配置和 ABI 导出项目 | 基于 import、动态 artifact 读取和 Make/npm 调用追踪。在干净产物目录构建，V1 不再编译旧协议；提交列出按用途分类的删除清单 |
| 旧索引与运行入口 | 删除旧 subgraph mappings、schema、manifest、绑定配置及专属测试。切换 npm 脚本、Make、README 和 ABI 漂移检查到 V1，退役旧发布、旧注册与旧 fork 命令 | V1 映射能从零 codegen/build。常规 CI 包含离线可跑的新版检查；清理前后的 V1 功能测试与真实 fork 断言可对应 |
| 共享依赖 | `test/v1` 仍用 `MockSPCX`；V1 manifest、fork 和对账仍用 `subgraph/abis/PoolManager.json`；V1 工具仍用 `tools/rpc-provider.mjs`。保留或最小迁移，并检查 `PoolDonateTest`、`BuybackBatch` 等运行时 artifact。旧测试里仍适用且 V1 尚缺的断言先迁移 | 在无历史 `out/`、`generated/` 或宿主缓存的环境执行 ABI 检查和端到端测试，确认没有依赖旧文件或旧缓存 |
| 历史权益与资料 | 保留 [旧市场查询与领取说明](../validation/legacy-deployments.md)、原 PRD、审计、进度、验收证据和部署记录。三个旧接口 ABI 可通过基线 `74de1f4608784293f3fb6e082e2dc42bda7620cd` 恢复，或保留最小归档。更新旧说明中仍指向待删运行命令的文字 | 核验基线 ABI 含文档列出的查询和领取方法。保留用户工作区、忽略的 `.env`、`deployments/`、`temp/` 及现有证据卷 |

## 可复制的 Goal prompt

```text
/goal 在 Cook-core 当前分支完成 docs/reviews/cook-fun-v1-review-2026-11-20.md 列出的修复和旧版清理。读取该复查、PRD、V1 实施计划与进度文档，按 Ponytail full 执行。以本轮开始时的实际 HEAD 为新基线，保留原进度记录。阶段验收通过可本地 commit，每次在 docs/Cook_fun_V1_implementation_progress.md 登记完整 SHA、内容、命令、结果与证据。禁止 push、切分支、向公网广播交易或发布 subgraph。

1. 先锁定基线，再实际清掉已退役的旧版代码。按复查中的清理表从 V1 的构建、测试、运行时 artifact、Make/npm 和 subgraph 反查依赖，移除旧 Hook 市场、旧交易路由、Registry、Stove、实验、旧索引与专属脚手架。别把旧树整体搬到另一个活动目录。保留被新版实际使用的 mock、PoolManager ABI、RPC 工具，以及旧用户查询和领取权益所需的地址、ABI 获取方式和说明。更新所有默认入口与引用。用无旧编译产物的环境验证。

2. 修复双币 claim 的付款顺序：先对全部应付项写标记、累计支付并扣减各币总负债，再调用任一外部转账；保证平台/Dev 领取只扣一次。保留原子回滚和真实到账验证。批内重复资产及 epoch 只支付一次，维持 ABI 与返回位置。增加首币付款时可读取两币一致账务、第二币失败完整恢复、[A,A] 与单选 A 金额相同的回归。扩展资金状态机，至少两个池共享 stock，记录成功领取、增仓、回购后的独立负债与供给，验证原 NFT 的 L 单调。用正常编译限制报告 Vault runtime、Factory initcode 及 gas 差异；Vault 原先仅余 50 B，不得放宽尺寸限制。

3. 补齐验收器。按同一目标块，将应索引的业务历史用 blockHash、txHash、logIndex 与原始回执对应，检查来源、受益人、资产、金额、nonce、skip 原因、漏项、重复及错项。将两个收款角色、签名者、策略版本与 RPC 核对，持有人及全局 TWAB 与独立积分核对。结果超过 GraphQL 单页时按需要分页。用留存快照做离线负向回归：删除历史、改金额或接收方、改 signer/version 或权重均必须失败。原始证据保持原样。

4. 修正工具入口与配置。让普通 CI 覆盖 V1 映射；通过 Docker/Compose/Make 从干净环境完成生成绑定、fork、图部署、重启及重放。仅注入各服务所需的环境变量，保留本地 fork 身份检查。为完整模式和恢复模式复用同一验收收尾；只有全部对账与重放成功才能写 complete。让 JS 对大整数无损解析或明确报错，tick 容量公式对齐锁定的官方 Core。为 V1 提供显式角色、费额和模板的部署预演，复用 fork 验证部署产物；不广播主网交易、不用测试参数代填生产参数。

5. 每阶段运行对应回归。最终在独立的本地 BSC 56 来源 fork（本地链 31337）重跑真实 SPCXB、TSLAB，两个项目三个发行池，每池至少 12 买和 12 卖，另验已有 V3/V4 上游多跳及完整经济流程。在同一 block hash 对回执、整数模型、RPC、GraphQL 四方复核，并检验短分叉与恢复入口。不要清空用户已有卷。交付删除/保留清单、验证命令、六组普通交易计数、负向回归结果、尺寸差异、证据路径、阶段 SHA 和未验证事项。
```
