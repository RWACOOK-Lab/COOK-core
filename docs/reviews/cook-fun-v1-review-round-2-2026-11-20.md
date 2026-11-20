# Cook.fun V1 第二轮复查与优化任务

审查对象是 `main` 的 `ec908aec84c4044ae44996b51d1085e64b5906c6`。全量基线为 `74de1f4`，上一轮复查的基线为 `3c791e6`。产品口径以 [2026-11-20 正式 PRD](../Cook_fun_PRD_v1.0_2026-11-20.md) 为准。当前交付为复查和实施 prompt，清理和代码修改由实施 agent 执行。

## 核验结果

| 范围 | 本轮核查 |
| --- | --- |
| 发行、交易、永久托管、分账、分红、复投、回购和 Dev/平台领取 | 复读 V1 合约和验收矩阵，重新运行 63 项 Foundry 测试，全部通过。上轮要求的双币扣账先于外部付款、重复资产去重、共享 stock 的跨池资金状态机均已落地。合约继续校验实际支出与到账、原 NFT 身份、许可目标、nonce、策略版本和回购额度 |
| 两种发行和多池成交 | 分别从完整运行 `rcelGa` 和恢复运行 `cEOUOm` 的回执复算。每套均有 72 个不同的成功普通成交哈希，三个池每池 12 买、12 卖，每个方向 12 个不同输入额。两套各有 7 笔预期回滚交易 |
| 同块索引与证据 | 在现有隔离节点对 `rcelGa` 实际重跑只读 `--check`。目标块哈希 `0x6a0884f07812be3328ae6eb8cb8eb92d4f64166d723ee60eb19b6e543d4f829e`。回执、整数模型、RPC、GraphQL 相符，2 个项目、3 个池、80 条 Swap、11 条 burn、63 个奖励币周期、364 条业务历史、219 个 TWAB 检查点。本轮没有重新发交易 |
| 工具与构建 | fmt、lint、ABI 一致性及正常合约尺寸检查通过。带新留存快照的 Node 测试 34 项通过，宿主 codegen/build 及 3 项 Matchstick 通过。Vault runtime 为 24,556 字节，余 **20 字节**；Factory initcode 为 47,431 字节 |
| PRD 边界 | 验收矩阵包含全部 70 个 AC、8 个 FE、11 个 P 编号。前端交互、美元行情覆盖、生产签发策略、keeper、官网发现与生产参数冻结，沿用文档中对应责任方与待验状态。主网 fork 的成交证据适用于合约与路由执行 |

### 产品规格与资金风险

1. **部署预演存在选错永久发行费的风险，优先修。** PRD §6.4 和 fork 配置使用 `nativeIssuanceFee`，独立部署预演只读取 `issuanceFee`。用当前的 `deploymentSettings` 实测：只填正式字段 0.01 BNB 会报缺项；同时填正式字段 0.01 BNB、短字段 0，结果为 **0 wei**。预演是只读的，目前没有因此错误收费的链上证据。应以正式字段为唯一对外口径，若兼容旧短名则显式处理并拒绝冲突，验证零、正数、大整数、漏填、冲突及最终构造参数。[部署预演配置](../../tools/v1-deployment.mjs) · [部署测试](../../tools/v1-deployment.test.mjs)
2. **换钥有可用性风险。** 管理地址可以是多签；当前签名校验使用 ECDSA recover，部署和换钥只对 signer 做地址检查。将普通合约多签误填为 signer，预演可以通过，但该多签常用的合约签名无法通过当前验证，直到管理方换钥。部署与换钥说明应分别写明两个角色，在离线交接中用无支出权限的挑战摘要验证签名控制权。此项属于操作风险，当前未发现借此越权提款或重复分红的路径。[签名与换钥实现](../../src/v1/CookV1Policy.sol)
3. **发行事件有一个具体的集成差异。** PRD §16.3 要求 `LaunchCreated` 本身包含绑定资产，现有 ABI 在同一交易后续的 `PoolRegistered` 中逐池提供。当前 subgraph 与 fork 能重建全部绑定资产，但只消费 `LaunchCreated` 的客户端读不到 stock。建议在 Factory 的该事件增加有序的绑定资产列表，保留各池事件，更新 ABI、manifest、mapping 和单/双池回执测试。不要为这个 Factory 事件修改托管仓位逻辑。[Factory](../../src/v1/CookV1Factory.sol) · [索引 manifest](../../subgraph/v1/subgraph.template.yaml)
4. **参数观测还不足以冻结生产限值。** 126 个池参数样本只取三个目标 tick；观测最大整数偏差 48 bps，不能据此推断整个模板的最坏值。补取下一合法对齐边界之前 1 个 Q96 单位，覆盖两种币序、价格上下界和三档供应。P09 的批量 harvest 上限候选为 8，还应测到所建议的上限及超限拒绝，区分实测样本与数学边界。P04–P06 的生产历史观察与拒签阈值继续由报价服务校准。[参数扫描](../../script/v1-calibrate.mjs) · [当前验收矩阵](../validation/cook-fun-v1-acceptance.md)

### 验收、运行与依赖安全

1. **失败回执和完成凭证仍可能漏验。** 在内存中从完整运行移除 `RevokedQuoteRejected` 的回执，声明仍为 335 笔，现有真实 RPC 比较器核了 **334 笔、1,266 条日志**后正常返回。回滚没有日志，仅依赖事件无法重建这些交易。另在现有完成测试中，正例未生成回执对账、RPC 对账、GraphQL 快照三个文件，也可以写出 `verification.json`。现有两个运行实际上有回执和快照。修复应验证实际回执数与 `result.receipts` 一致、必跑失败场景身份和状态均存在，并在 complete 之前核对所列证据的存在、可解析性及对应块。必要的档案摘要可写进完成记录供后续离线复核。[回执核对](../../tools/v1-reconcile.mjs) · [完成判定](../../script/v1-reconcile.mjs) · [当前完成测试](../../tools/v1-completion.test.mjs)
2. **默认 CI 会跳过关键负向回归。** 显式提供 `rcelGa` 快照时 Node 34 项通过；不设 `COOK_V1_SNAPSHOT` 时实测为 13 项通过、1 组跳过，那一组包含 20 个负向用例。应提供小型、脱敏、纳入 Git 的 fixture 或确定性内存输入，默认覆盖漏项、重复、错金额、角色和 TWAB。真实大快照保留为补充测试。[Node 测试入口](../../tools/v1-reconcile.test.mjs)
3. **标准工具镜像的映射测试无法执行。** 使用当前验收实例同一镜像、临时断网容器运行锁定的 Matchstick 0.6.0，实际得到 `Unsupported platform: Linux arm64 12`。宿主三个测试通过，容器 codegen/build 与真实 Graph Node 也有通过证据。为映射测试选择明确支持的平台和固定二进制，或采用能验证相同映射行为的既有容器方案。让只装 Docker、Compose、Make 的干净机器有一个能跑完的默认验收命令；测试镜像不挂载业务凭证。[Dockerfile](../../Dockerfile) · [映射测试入口](../../subgraph/package.json)
4. **Graph 开发工具存在可定位的供应链风险。** 2026-11-20 通过 npm 官方 registry 对两个锁文件分别审计，根包结果为 0，subgraph 为 **27 个受影响包条目，1 critical、16 high、10 moderate**。锁定树为 `@graphprotocol/graph-cli@0.98.1 → decompress@4.2.1`；检查本地 CLI 源码，解压功能由下载本地 Graph Node 的 `graph node` 命令调用。现有 Compose 路径使用固定 Graph Node 镜像，本轮没有发现该告警触发链上资产损失。按实际使用路径逐项排查 high/critical，优先采用兼容且受维护的升级或移除途径。上游尚无兼容修复时，记录受影响命令是否可达、怎样隔离、复查日期，保留升级前后 codegen/build/映射结果；避免自动强制降级或仅删除 lockfile。默认镜像源的 audit 接口返回 404，复查命令显式指定 `--registry=https://registry.npmjs.org`。[GitHub 安全公告 GHSA-h39j-r5qq-r9mm](https://github.com/advisories/GHSA-h39j-r5qq-r9mm) · [GHSA-mp2f-45pm-3cg9](https://github.com/advisories/GHSA-mp2f-45pm-3cg9)

## 旧 PRD 及派生文件清理清单

在本轮基线，`git ls-files docs subgraph/docs` 共 55 项。按内容识别出以下 **49 项旧版资料，45 篇 Markdown、4 张图**。前三份 `COOK-*.md` 和 `product-clarifications.md` 属于此前的 Hook/Core 产品设计。旧设计还自称“当前产品与架构基线”，与 11 月 20 日正式 PRD 同名或冲突，给新开发者带来的误导最大。

| 本轮基线下的待清理路径 | 数量 | 处理 |
| --- | ---: | --- |
| `docs/COOK-contract-product-design.md`、`COOK-contract-implementation-plan.md`、`COOK-market-maker-guide.md`、`product-clarifications.md`（均位于 docs） | 4 | 删除旧 PRD、配套计划、做市手册及产品澄清 |
| `docs/implementation/`、`docs/specs/`、`docs/assets/` | 11 + 5 + 4 | 删除 I01–I11、旧 D03/D04/D05/D07/D08 及旧机制配图 |
| `docs/deployment/`、`docs/experiments/`、`docs/references/` | 3 + 1 + 3 | 删除旧部署手册、实验及旧设计调研；正式 PRD 已自行列出参考依据 |
| `docs/integration/stove-gateway.md`、`docs/integration/v1-contract-integration.md` | 2 | 移除 Stove 和旧协议集成，保留现行 `cook-fun-v1.md` |
| `docs/validation/fork-test-guide.md`、`stove-fork-test.md`、`t02-test-asset-lifecycle.md`、`t03-stateful-invariants.md`、`t04-economic-availability.md` | 5 | 删除旧测试网、旧收益和旧状态机说明 |
| `subgraph/docs/DATA_MODEL.md`、`USAGE.md`、`REVIEW-2026-10-08.md`、`REVIEW-2026-10-17.md` | 4 | 删除旧 Market、Registry、Gateway 模型和命令 |
| `docs/reviews/` 中在 **ec908ae 已跟踪**的 6 篇旧评审，以及 `docs/external-audit/external-review-2026-10-13.md` | 6 + 1 | 从活动树移除。在历史领取说明内保留旧审计的精确 commit/path；用 `git show ec908aec84c4044ae44996b51d1085e64b5906c6:<原路径>` 验证可取回。严禁按目录删除当前两轮评审 |

保留当前正式 PRD、实施进度、新版集成说明、两次验收报告及历史资金查询/领取说明。保留当前工作区的新版实施计划和两轮复查；已跟踪进度文档链接了此前未跟踪的新版计划和首轮报告，实施 agent 应把用户要求交付的文档补入文档提交，或将进度中的链接指向确实可恢复的版本。修复新版实施计划中已失效的 `../src/interfaces/ICookFactory.sol` 引用，可改写为旧 Git 基线及源码路径。

当前 `script/` **8 个已跟踪文件全部服务 V1**。其中 `v1-preflight.mjs` 可独立只读核对上游；`v1-calibrate.mjs` 服务 P01/P02/P03/P11；`V1DeployPreview.sol` 为部署预演 helper。保留它们。另在本机发现旧 subgraph 根目录的忽略产物 `subgraph.yaml`、`subgraph.fixture.yaml`、`generated/`、`build/`；与 `subgraph/v1/` 的现行产物区分，确认来源后只清理可再生成的旧项。用户本地配置 `subgraph/config/bsc-testnet.json`、`.env`、`deployments/`、`temp/` 以及现有 Docker 卷不纳入批量删除。不要用 `git clean -fdx`。

## 给实施 agent 的优化 prompt

```text
/goal 在 Cook-core 当前分支按 docs/reviews/cook-fun-v1-review-round-2-2026-11-20.md 完成第二轮修复和清理。产品基准是 docs/Cook_fun_PRD_v1.0_2026-11-20.md。使用 Ponytail full。记录实际起始 HEAD，保留用户已有改动。阶段通过后可以本地 commit，在 docs/Cook_fun_V1_implementation_progress.md 逐次登记完整 SHA、实际命令、结果及证据；全程不 push、不切分支、不向公网广播或发布。

1. 清理旧 PRD 全套。按本报告列出的基线白名单逐项删除 49 个旧文件，包括旧产品设计和澄清、旧计划、旧规格、配图以及旧部署和索引文档。旧审计保留精确 Git 取回索引，验证历史领取 ABI 与地址说明。保留 11 月 20 日正式 PRD、当前实施计划、进度、评审、验收和集成文档。处理当前活文档的断链和未跟踪依赖，检查 README、子目录文档及生成路径。8 个现行 V1 脚本按实际功能保留。忽略文件只处理能确认可再生的旧生成件；保留私有配置、验收档案、部署记录和现有卷。交付删除与保留清单。

2. 先修配置和签名交接。V1 所有公开配置一致采用 nativeIssuanceFee，拒绝漏填、空值及矛盾输入；只有显式零才免费。测试 0、0.01 BNB、超过 JS 安全整数的金额及两字段冲突，在构造参数和只读预演报告逐项对齐。写清 quoteManager 可为多签、当前 quoteSigner 是 ECDSA 签名身份，并使用无资金权限的测试摘要校验控制权。明确生产配置与本地 fixture 的边界。

3. 对齐 PRD §16.3 的发行事件，在 Factory 层让 LaunchCreated 可独立读出有序的绑定资产。同步事件 ABI、映射、文档和单/双池的同笔回执测试；现有 PoolRegistered 继续提供每个 NFT、价格和库存。新增事件签名涉及的消费者重新 codegen，并用新部署验证，保留旧部署 ABI 的取回依据。复跑正常编译尺寸检查。对于这项接口修正，避免变更永久托管合约。

4. 收紧验收收尾。按 full/resume 实际生成的回执总数和场景清单，校验每个必须回滚的交易 hash、调用对象和失败状态。离线删一笔零日志失败回执，也必须使验收失败。写 verification.json 之前核验清单上的原始回执、RPC 结果、Graph 快照、重启与重放依据均可读、可解析、对应本轮目标块，记录可复核摘要。加入缺文件、错块、损坏、重复的负向回归；禁止改写已有验收目录充当新证据。

5. 默认 CI 从干净 checkout 运行主要负向回归，不依赖 ignored temp 或 COOK_V1_SNAPSHOT 才执行。提交小型脱敏 fixture 或确定性生成它，原始大快照另跑。提供 Docker/Compose/Make 可执行的映射测试，使用受支持的固定平台和测试二进制。对根包和 subgraph 分别用 npm 官方 registry 复核锁文件公告，按使用路径修复或隔离高危依赖；不得把开发凭证注入依赖安装和映射测试。

6. 补测发行价格对齐边界与单批 harvest 上限。分别记录观测值、整数边界及尚未冻结的生产参数。按阶段执行 fmt、lint、ABI、build/size、Foundry、Node 和容器映射测试。最终用独立的 BSC 主网来源 fork 和新索引重跑单/双 stock、三池各 12 买与 12 卖、四条多跳、费用、分红、复投、回购和领取，验证恢复、短分叉和同块四方对账。交付 72 笔独立普通交易的计数、预期失败与成功回执、负向测试、新旧依赖告警、证据摘要、提交清单和未验证事项。
```
