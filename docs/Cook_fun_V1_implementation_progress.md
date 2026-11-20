# Cook.fun V1 实施进度

首次开工时填写基线，后续交接沿用同一 SHA。阶段范围和提交方式见[实施计划 §6.3](Cook_fun_V1_contracts_subgraph_implementation_plan.md#63-阶段提交与进度记录)。

| 基线 | 值 |
| --- | --- |
| 实施分支 | `main`（跟踪 `origin/main`） |
| 起始 HEAD（完整 SHA） | `74de1f4608784293f3fb6e082e2dc42bda7620cd` |
| 开工 `git status --short --branch` | `## main...origin/main`；`?? docs/Cook_fun_V1_contracts_subgraph_implementation_plan.md`；`?? docs/Cook_fun_V1_implementation_progress.md` |
| 用户已有改动 | 计划与本进度初始模板未跟踪；已跟踪文件及暂存区干净。保留原计划，随实施在本文件登记。 |

开工时 `README.md`、`Makefile`、`abi/`、`subgraph/subgraph.template.yaml` 及 `deploy/` 指向既有部署。旧 Factory 提供 `createMarket`、`previewCreation`、`claimIssuanceFees`。旧 Hook Core 提供 `market`、`accounting`、`launchPosition`、`exactInput`、`claimDevIncome`、`claimPlatformTradeFees`、`claimCreatorIncome`。持有人从旧 Token 的 `pendingDividends`、`claimDividends` 查询和领取。QuickTrade 的 `buy`、`sell` 与 Stove Gateway 的 `trade` 有独立旧版部署记录。新版端到端验收后切换 README、`make fork-test` 及索引入口，并整理[旧市场查询与领取](validation/legacy-deployments.md)。

阶段依次为 §3.1 发行、§3.2 托管与分账、§3.3 分红、§3.4 复投与回购、§4 索引、§5 本地环境、§6 fork 联调与对账。2026-11-20 开工核对基线至 HEAD 的 `git log --reverse --oneline` 为空。

## 阶段记录

每个阶段提交占一行，登记实际运行的命令及结果。证据可指向测试文件、验收报告或脱敏的运行目录。可用 `git show <SHA>` 查看该次改动。

| 阶段 | 完整 commit SHA | 提交标题与完成内容 | 验证命令与结果 | 证据路径 |
| --- | --- | --- | --- | --- |
| §3.1 发行 | `82263c31d06f7e631b3046b9875b34827360a72c` | feat(v1): launch one or two native pools atomically。冻结编码和资金不变量；实现 CREATE2、三档供应、无 Hook 单/双池及永久 NFT、原生发行费、MEME burn；复核 UTF-8、独立币种与粉尘边界。 | `make verify-deps`、`make fmt lint`、`forge build --sizes --skip test`、`make abi`、`make abi-check` 均通过。`forge test --match-path 'test/v1/Launch.t.sol' -vv` 18 通过，含 1,000 轮 fuzz。Factory runtime/initcode 20,528/30,606 B，Vault 7,871/8,522 B，Token 3,662/4,836 B。 | `test/v1/Launch.t.sol`；`docs/integration/cook-fun-v1.md`；`temp/cook-v1-stage1-{test,build,lint,abi}.log` |
| §3.2 托管与分账 | `c81ab960dfe4c01be03bcdae2836c259824c0918` | feat(v1): account for harvested liquidity fees by pool and asset。实现原 NFT 零 L 双币实收、累计分配与舍入、用途预算和独立的 Dev/平台领取及偿付检查。用真实本地 V4 验证外部 NFT 收费/撤出与直接转金库隔离；补烧毁及批收失败、跨 UTC 重试、共享资产与负债缺口。 | `make fmt lint`、`make build`、`make abi`、`make abi-check` 通过。`forge test --match-path 'test/v1/*.t.sol' -vv` 28 通过，其中分账 10 项。Factory runtime/initcode 20,528/39,786 B，Vault 16,871/17,667 B。 | `test/v1/Revenue.t.sol`；`temp/cook-v1-stage2-{test,build,lint,abi}.log` |
| §3.3 分红 | `5b84e07c4b64efa0b50d3d98fd5f492c80682d56` | feat(v1): settle UTC dividends from permanent TWAB history。余额与资格按本地永久检查点积分，实现双币成熟 claim、空日结转及单币故障隔离。验证同秒往返、历史位图偏移、400+ 日领取、正尾差及真实 30 日两币付款。 | `make fmt lint`、`make build`、`make abi`、`make abi-check` 通过。`forge test --match-path 'test/v1/*.t.sol' -vv` 38 通过，分红 fuzz 1,000 轮。30 日两币 Foundry 调用执行 gas 3,390,493。Factory 21,971/42,016 B、Vault 17,645/18,455 B、Token 6,168/8,596 B。 | `test/v1/Dividends.t.sol`；`temp/cook-v1-stage3-{test,build,lint,abi}.log` |
| §3.4 复投与回购 | `f26148691e28ac4627ea1793ec1bcd2de118fd19` | feat(v1): authorize and settle signed compounding and buybacks。两个 EIP-712 类型、共享策略版本和每池独立 nonce；原 NFT 精确增仓；官方原生单池精确回购后销毁；同交易全局 transient 成功标记。修复金额归因及复投临界取整，完成独立审查及测试签发器。 | `make fmt lint`、`make build`、`make abi`、`make abi-check`、`node tools/v1-permits.mjs` 通过。`forge test --match-path 'test/v1/*.t.sol' -vv` 54 通过，含 §3.4 的 16 项。Factory 20,086/47,401 B，Vault 24,526/25,461 B，Policy 7,746/8,038 B。 | `test/v1/Execution.t.sol`；`temp/cook-v1-stage4-{test,build,lint,abi}.log`；`temp/cook-v1-permit-vectors.json` |
| §4 索引 | `702a527b44bc9b133c054a8e0f3e966d263868dd` | feat(v1): index native swaps and original-unit ledgers。独立 manifest、动态 MEME 模板、按项目和池索引官方 Swap、按权威 MemeBurned 汇总销毁和原币台账。提供同块哈希对账查询。 | `make subgraph-check` 通过（manifest 渲染、Graph CLI codegen/build、Matchstick 0.6.0 共 3 项）。 | `subgraph/v1/tests/v1.test.ts`；`subgraph/v1/reconcile.graphql`；`temp/cook-v1-stage5-test.log` |
| §5 本地环境 | `4e507b84ce8c6376e13480ad306c2b4aa2d80ee4` | build(v1): start the isolated fork and index stack with Docker。固定工具镜像、Anvil/Graph Node/PostgreSQL/离线 IPFS 和三个 named volume，加入配置校验与脱敏预检。 | `docker compose config --quiet`、`make verify-deps`、`node --test tools/v1-fixture.test.mjs`（2 项）、`COOK_V1_RPC_PORT=18645 node --env-file=.env script/v1-preflight.mjs`、隔离项目的 `make up`、`make down`、`make up`、`make delete` 均通过。Anvil 余额、Postgres 行、IPFS CID 在 down 后可恢复，delete 后卷清空。 | `temp/cook-v1-preflight.json`；`temp/cook-v1-fixture-config-test.log`；`temp/cook-v1-stage6-up-final.log`；`temp/cook-v1-docker-volume-test.log` |

| §6 fork 联调与对账 | `8b4beb91e32bbc7c04ff15133f43aebdd54a25e3` | test(v1): reconcile BSC fork receipts, balances, and GraphQL。三池实际 72 笔普通交易、四条既有上游多跳、完整资金维护、实付 30 日双币、同块四方对账、真实 Graph Node 重启与动态模板短分叉。更新新版默认和旧资金说明，登记逐项 AC/FE/P。 | `make fmt lint build abi-check`、`make test`（470 Foundry、14 Python）、`npm run test:deploy`（116）、`make subgraph-check`（3）、`COMPOSE_PROJECT_NAME=cook-v1-final make fork-test`、`node script/v1-reconcile.mjs temp/cook-v1-run-ayLgNR`、`node --env-file=.env script/v1-replay.mjs temp/cook-v1-run-ayLgNR`、固定块预检与 126 池参数扫描均通过。 | `docs/validation/cook-fun-v1-acceptance.md`；`temp/cook-v1-run-ziB2XD/`；`temp/cook-v1-run-ayLgNR/`；`temp/cook-v1-final-fork.log` |

## 阻塞与待办

实施中遇到阻塞时，在此记录对应阶段、失败命令、原因和下一步；解决后补上对应提交或验证证据。

- §3.1 已修复。首轮编译混用了 V4 Core 的两个 remapping，统一类型后复跑通过。首轮 lint 标出了 CREATE2 initcode 拼接和原生币发送，已使用 `bytes.concat` 和 `Address.sendValue`，保留先扣账和重入保护。
- §3.2 已修复。测试首轮有 solc via-IR 内联栈过深、外部 LP 太小导致费用取整为零及测试受益人未提供 payable receiver。分离输入编码、改用可获得非零原生收益的外部 L 并补接收器后，所有用例保留原验收条件并通过。`--skip test` 只过滤 `.t.sol`，测试夹具仍编译了超限的非生产优化档 PositionManager；`make build` 改为显式 `forge build src --sizes`，继续对全部产品合约执行默认字节码上限检查。
- §3.3 已修复。TWAB 进入 Factory 的 CREATE2 initcode 后，原 44,444,444 runs 档产生 24,888 B Factory runtime。1,000 runs 档下本地依赖 PoolManager 的 solc via-IR 编译报栈过深，30,000 runs 档仍无法缩小 Factory。仅针对 `src/v1/**` 固定为 10,000 runs，产品字节码限制及真实 V4 测试均通过。旧版编译配置继续用于旧合约。
- §3.4 已修复。复投/回购合入后，Factory initcode 和 Vault runtime 超限。拆出固定 Policy，复用官方 V4 transient 重入锁，V1 编译档调整为 2,000 runs。1,500 runs 可缩小字节码，但原生 PoolManager 本地测试遇到 via-IR 栈过深。复核发现 stock 回调引入的同笔直转可能混入 Router MEME 余额差，故回购选用官方 PoolManager 固定单池 `BalanceDelta`，并用真实双币结算复核。普通/多跳继续选 Universal Router 2.1.1。
- §4 已修复。Graph CLI 要求可变实体显式配置 `immutable: false`。Matchstick 子目录需要设置 `libsFolder: ../node_modules`。codegen、build 及映射测试复跑通过，真实 Graph Node 创建块和分叉重放留待 §6。
- §5 已修复。嵌套 Git 子模块的 `.git` 标记以及未复制进容器的 `.env` 文件曾使依赖树指纹依附于安装环境。验证改为只覆盖非凭证依赖内容，保留全部 revision 校验。Graph Node 初次迁移前会检查数据库 locale；默认 locale 触发对尚未创建表的读取。新建本地 PostgreSQL 卷时明确 `C` locale 和 UTF-8 后复跑通过。
- §6 已修复。首两轮备资的单次查询或区块订阅式等待会错过刚出块的回执。改为有界逐哈希轮询后，三账户备资、72 笔普通交易和维护流程通过。从干净 Compose 实例再跑 `make fork-test` 通过。
- §6 已修复。本地签名 RPC 改为直接 loopback 且拒绝重定向，依赖 `undici` 更新至 7.30.2。独立模型补齐原 NFT 的原生收付日志归因，带有效发行与首买的替换分支已实测。
- §6 已恢复。额外重放后，Compose 中 Anvil 的健康探针曾超时。重启该隔离 Anvil，从保留的卷加载，健康恢复并在同一验收块重新通过 RPC、回执、模型、GraphQL 核对。证据见 `temp/cook-v1-anvil-late-restart.log` 与 `temp/cook-v1-after-anvil-restart.log`。V3 池 slot、L 及失败回执的补测使用独立 Anvil，见 `temp/cook-v1-v3-rollback-proof.json`。
- fork 预检已校验固定块哈希，部分只读 RPC 并行请求超时。串行重试核对了新 Router、Quoter、StateView、Permit2、V3 Factory 与 V3 Quoter 的代码哈希。`temp/cook-v1-anvil-probe.json` 另保存本地 chain ID 31337 与源链 56、固定块哈希匹配结果。签名前仍须完整核对本地代码哈希和依赖关系。
- 生产参数冻结、行情及签发、keeper、前端交互与官网发现归外部团队。126 个池输入和链上实测证据已列入[验收矩阵](validation/cook-fun-v1-acceptance.md)。

## 2026-11-20 复查修复

本轮基线为 `main` 的 `3c791e6e202db4f0e174b22ef7858be985607d62`，开工时比 `origin/main` 超前 8 个提交。暂存区与跟踪文件干净。原工作区有未跟踪的实施计划及本轮复查，原样保留。基线命令为 `git rev-parse HEAD`、`git status --short --branch`、`git diff --stat`。原记录继续保留。

基线和历史查询 ABI 核验见 `temp/cook-v1-review-baseline/`。复查及范围见 [Cook.fun V1 实施复查](reviews/cook-fun-v1-review-2026-11-20.md)。

| 阶段 | 完整 commit SHA | 内容 | 验证命令与结果 | 证据路径 |
| --- | --- | --- | --- | --- |
| 复查 1 · 旧版清理 | `1077a913e5500f291761b3b925dd4e1c4f4cea8e` | 移除 186 个旧合约、实验、Registry/Stove/QuickTrade、测试、部署与 fork 脚手架、索引和 ABI 文件。迁移原生费 Q128 高频/批量领取及不可编辑元数据断言。保留 V1 的 MockSPCX、PoolManager ABI、RPC 工具及旧市场两条链的查询和领取说明。 | 从仅含跟踪源文件和锁定依赖的目录执行 `make ci`。fmt、lint、尺寸、ABI、59 Foundry、8 Node 测试与 V1 codegen/build 通过。新目录 Matchstick 下载等待，使用宿主已有的 0.6.0 可执行文件在新目录运行，3 项通过。三个历史 ABI 的方法用 `git show` 与 `jq` 核对。 | `temp/cook-v1-review-baseline/deleted-paths.txt`、`*-methods.txt`、`temp/cook-v1-review-clean-ci.log`、`temp/cook-v1-review-clean-matchstick.log` |
| 复查 2 · Claim 与跨池资金状态机 | `e32d5d5ffaf97d41c321678166239f9a5b554b66` | 所有股币负债在首笔转账前扣完，付款仍核对实际到账。平台/Dev 共用单次扣账路径。重复资产保留返回位置并只支付一次。两项目共享 stock 的独立模型按 V4 原始 fee growth 计算实收，再核对付款、复投、回购后逐池预算、逐币负债、供给和原 NFT。 | `forge test --offline --match-path 'test/v1/*.t.sol' -vv` 63 项通过。状态机 64 轮/4,096 次调用/0 revert。确定性轨迹中每池 2 次成功领取、2 次增仓、1 次回购。fmt、lint、ABI 漂移与运行时两个辅助 artifact 构建通过。正常尺寸限制下 Vault runtime 24,526 → 24,556 B，Factory initcode 47,401 → 47,431 B，30 epoch 双币执行 gas 3,387,330 → 3,387,850（+520）。 | `temp/cook-v1-review-claims/{test,build,quality,artifacts}.log`、`temp/cook-v1-review-baseline/{build,claim-gas}.log` |
| 复查 3 · 同块回执、Graph 与 TWAB 对账 | `3d084593f046b7fd8281fedf38ac8ac61084d2a8` | 逐回执验证完整区块、来源和日志，再按 blockHash/txHash/logIndex 核对业务历史、Swap、burn、权限、全局与用户 TWAB 及检查点。按 ID 遍历 Graph 分页，校验漏项、错项及重复。 | `COOK_V1_SNAPSHOT=temp/cook-v1-run-ayLgNR npm test` 25 项通过，含 15 种独立篡改和 1,001 条分页回归。留存链同块只读复核 335 笔回执、1,266 条原始日志、364 条业务历史、219 个权重检查点、170 组 RPC 权重。五个原始文件 SHA-256 核对均通过。 | `temp/cook-v1-review-reconcile/{node-tests,offline,retained-live,evidence-intact}.log` |
| 复查 4 · Docker、恢复与部署预演 | `59394fd96c98e4737a9e8eac274106bc450d857b` | 分阶段启动 Anvil 与 Graph，在实际 manifest 上 codegen。完整与恢复模式共用重启对账、短分叉及 complete 门槛。保留签名 RPC 的 loopback 与 fork 身份校验。YAML 裸整数无损，小数拒绝，spacing=60 校验 29,576 ticks。部署预演显式配置角色、费与模板，复用 fork 构造数据。补齐历史实体链号、区块号及 ID 校验。 | Docker 从空编译/绑定产物构建，断网容器 fmt/lint/build/ABI、63 Foundry 与 V1 codegen/build 通过。宿主 `COOK_V1_SNAPSHOT=temp/cook-v1-run-cEOUOm make -o deps ci` 通过 63 Foundry、34 Node、3 Matchstick。`make deploy-plan DEPLOY_CONFIG=temp/cook-v1-review-tooling/preview-fixture.yaml` 在本地固定 fork 通过，准确保留 9,007,199,254,740,993 wei。真实 routes 检查点拒绝提前 complete，resume 通过重启、重放和四方对账。只读复核与恢复后的索引验证通过。 | `temp/cook-v1-review-tooling/` 下的 `docker-build.log`、`docker-offline.log`、`preview-docker-restart.log`、`premature-complete.log`、`resume.log`、`resumed-index-restored.log`、`resumed-read-only.log`。恢复运行 `temp/cook-v1-run-cEOUOm/` |
| 复查 5 · 隔离真币 fork 最终验收 | `c19253f8858c34294a3179e7d2819e1220b25812` | 独立 BSC 56 来源、本地 31337，完整与分段恢复各实测两个项目三池。每池 12 买和 12 卖、四种上游多跳和完整资金流程。检测 Graph 重启及短分叉，并验证恢复后索引移除测试分支。 | 默认 `make fork-test` 的业务阶段通过。收尾遇 Anvil 无响应，重启隔离节点并复核持久块后，`make fork-test FORK_MODE=retry RUN_DIR=temp/cook-v1-run-rcelGa` 在同一业务块通过全部对账及重放。只读 `make reconcile` 再次通过。末块 134631611，335 笔回执、364 条业务历史、219 个权重检查点、170 组 RPC 权重。两个运行的六组成交及 20 种负向回归通过。旧快照 SHA-256 相符，已有卷均存在。 | [最终验收报告](validation/cook-fun-v1-review-acceptance-2026-11-20.md)、`temp/cook-v1-run-rcelGa/`、`temp/cook-v1-run-cEOUOm/`、`temp/cook-v1-review-tooling/` |

首次冷启动的 Anvil 超时未确定内部根因。当前验收先起 Anvil，完成链上动作后再启动 Graph。曾遇 RPC 重启后短时连接未就绪，确认 persisted block hash 后继续同块验收。恢复和默认完整模式均保存了真实交易及验收证据。

## 2026-11-20 第二轮复查

实际起始 HEAD 为 `ec908aec84c4044ae44996b51d1085e64b5906c6`，分支 `main`，开工时比 `origin/main` 超前 14 个提交。用 `git rev-parse HEAD`、`git status --short --branch`、`git diff --stat`、`git diff --cached --stat` 确认跟踪文件及暂存区干净。开工状态、三份未跟踪文档的原始 SHA-256 和卷清单见 `temp/cook-v1-round2/start-*`。本轮范围见[第二轮评审](reviews/cook-fun-v1-review-round-2-2026-11-20.md)。

### 文档清理清单

下列 49 个路径来自起始 HEAD 的 55 项基线清单，包含 45 份 Markdown 和 4 张配图。旧审计及评审见[历史取回索引](validation/legacy-deployments.md#旧审计和评审归档)。

```text
docs/COOK-contract-implementation-plan.md
docs/COOK-contract-product-design.md
docs/COOK-market-maker-guide.md
docs/assets/buyback-curves.png
docs/assets/issuance-curves.png
docs/assets/market-maker-reward-share.png
docs/assets/reward-release.png
docs/deployment/generic-js-deployer.md
docs/deployment/quick-trade-incremental.md
docs/deployment/stove-verification.md
docs/experiments/p0-validation-2026-09-16.md
docs/external-audit/external-review-2026-10-13.md
docs/implementation/i01-foundation.md
docs/implementation/i02-cook-token.md
docs/implementation/i03-cook-core-base.md
docs/implementation/i04-factory-issuance.md
docs/implementation/i05-trading-fees.md
docs/implementation/i06-holder-rewards.md
docs/implementation/i07-lp-rewards.md
docs/implementation/i08-launch-position-recycling.md
docs/implementation/i09-price-observation.md
docs/implementation/i10-buyback-burn.md
docs/implementation/i11-integration-handoff.md
docs/integration/stove-gateway.md
docs/integration/v1-contract-integration.md
docs/product-clarifications.md
docs/references/d02-foundation-verification.md
docs/references/protocol-research.md
docs/references/single-sided-meme-launch-landscape.md
docs/reviews/design-final-review.md
docs/reviews/economic-fix-recheck-2026-09-18.md
docs/reviews/economic-math-review-2026-09-18.md
docs/reviews/external-audit-remediation-2026-10-14.md
docs/reviews/p0-implementation-review-2026-09-18.md
docs/reviews/p1-implementation-review-2026-09-18.md
docs/specs/d03-issuance-parameters.md
docs/specs/d04-accounting-precision.md
docs/specs/d05-interfaces-and-execution.md
docs/specs/d07-resource-economic-thresholds.md
docs/specs/d08-creator-lp-rewards.md
docs/validation/fork-test-guide.md
docs/validation/stove-fork-test.md
docs/validation/t02-test-asset-lifecycle.md
docs/validation/t03-stateful-invariants.md
docs/validation/t04-economic-availability.md
subgraph/docs/DATA_MODEL.md
subgraph/docs/REVIEW-2026-10-08.md
subgraph/docs/REVIEW-2026-10-17.md
subgraph/docs/USAGE.md
```

保留的 9 项文档（6 项基线文件和 3 项用户已有文档）

```text
docs/Cook_fun_PRD_v1.0_2026-11-20.md
docs/Cook_fun_V1_contracts_subgraph_implementation_plan.md
docs/Cook_fun_V1_implementation_progress.md
docs/integration/cook-fun-v1.md
docs/reviews/cook-fun-v1-review-2026-11-20.md
docs/reviews/cook-fun-v1-review-round-2-2026-11-20.md
docs/validation/cook-fun-v1-acceptance.md
docs/validation/cook-fun-v1-review-acceptance-2026-11-20.md
docs/validation/legacy-deployments.md
```

保留的 8 个现行入口

```text
script/V1DeployPreview.sol
script/v1-anvil.mjs
script/v1-calibrate.mjs
script/v1-deploy-plan.mjs
script/v1-fork.mjs
script/v1-preflight.mjs
script/v1-reconcile.mjs
script/v1-replay.mjs
```

清除下列可复现的忽略产物。根 `subgraph/build` 曾混有 V1 产物，保留其 V1 ABI、WASM、schema、manifest 和 PoolManager 输出。现行生成路径为 `subgraph/v1/`。保留私有 `.env`、`subgraph/config/`、部署归档、验收目录和既有 Docker 卷。

```text
subgraph/subgraph.yaml
subgraph/subgraph.fixture.yaml
subgraph/generated/CookAssetRegistry/
subgraph/generated/CookCore/
subgraph/generated/CookFactory/
subgraph/generated/CookQuickTradeRouter/
subgraph/generated/CookStoveGateway/
subgraph/build/CookAssetRegistry/
subgraph/build/CookCore/
subgraph/build/CookFactory/
subgraph/build/CookQuickTradeRouter/
subgraph/build/CookStoveGateway/
subgraph/generated/PoolManager/
subgraph/generated/templates/
subgraph/generated/schema.ts
subgraph/generated/templates.ts
subgraph/build/CookToken/
subgraph/build/fixture/
subgraph/build/PoolManager/CookCore.json
```

### 提交与验证

| 阶段 | 完整 commit SHA | 实际命令与结果 | 证据 |
| --- | --- | --- | --- |
| 第二轮 1 · 文档清理 | `e0766b15ee9bde046b22217607ec7bbb54ee03c8` | `git ls-tree -r --name-only ec908aec84c4044ae44996b51d1085e64b5906c6 docs subgraph/docs` 得 55 项。按评审白名单展开后用 `git rm -- <49 个精确路径>` 删除，`git diff --cached --name-only --diff-filter=D` 核对 49 项。用 `git show <完整SHA>:<路径>` 验证 7 篇旧审计/评审可取回及 3 份旧领取 ABI。以本地 `deployment.json` 核对两个网络、四个地址及部署块，检查 13 份现行 Markdown 相对链接与 `git diff --cached --check` 均通过。 | 清单见上文，`temp/cook-v1-round2/legacy-and-links.log` |
| 第二轮 2 · 费用与签名交接 | `5154a8e819ebee1f77a6a5a85afbbc68c77f9e60` | `node --test tools/v1-deployment.test.mjs tools/v1-fixture.test.mjs` 6 项通过。覆盖费用缺失、空值、冲突、精度及无资金权限的签名挑战。 `make fmt lint build abi-check`、`forge build script/V1DeployPreview.sol` 通过。对 `0`、`10000000000000000`、`9007199254740993` 分别用 `COOK_V1_RPC_PORT=28646 node script/v1-deploy-plan.mjs temp/cook-v1-round2/preview-<wei>.yaml` 调用固定块只读预演。三次 `jq -e` 均确认配置值等于模拟部署实际 immutable。 | `temp/cook-v1-round2/{config-tests,config-quality,preview-build}.log`、`preview-*.json` |
| 第二轮 3 · 发行事件 | `dca2397d1a7a11f5408a06b958e10b21e9b2be61` | `make fmt lint build abi abi-check` 通过。Factory runtime/initcode 20,145 / 47,483 B，Vault runtime 24,556 B。 `forge test --offline --match-contract LaunchTest -vv` 19 通过。变更事件对应 ABI、Graph 字段及绑定。原 `npm --prefix subgraph run check` 重新 codegen/build，3 个映射测试通过。 `COOK_V1_SNAPSHOT=temp/cook-v1-run-rcelGa node --test tools/v1-reconcile.test.mjs` 对旧 ABI 的历史快照通过。 | `temp/cook-v1-round2/event-*.log`、[旧部署 ABI 取回方式](../abi/README.md) |
| 第二轮 4 · 回执与完成凭证 | `2930a50f182f56d91c4de81fe07b31ca1c9479b2` | `npm test` 53 项通过、0 跳过。离线修改从本轮恢复档案复制出的流水，在保持 `result.receipts=336` 的情况下删去 `RevokedQuoteRejected`，`node script/v1-reconcile.mjs <副本> --complete` 以 `335 !== 336` 失败，未写凭证。只读副本在复核加强后能重建同一份完整凭证。另验证缺文件、损坏、错块、重复、状态、角色、金额及 TWAB。 | `temp/cook-v1-round2/{strong-completion-node,real-zero-log-negative,resumed-strong-offline}.log`、`temp/cook-v1-run-NRFaut/verification.json` |
| 第二轮 6a · 价格与批收边界 | `883584cebe6f344a2fa677ed66aa7c0524bccd97` | `forge test --offline --match-test 'test_(candidatePriceAlignmentIntegerBounds|harvestEightDistinctPoolsAndRejectNine)' -vv` 两项通过。上限 8 个不同有收益池实测批收，9 个有效池在扣账前回滚。 `COOK_V1_RPC_PORT=38545 node script/v1-calibrate.mjs temp/cook-v1-run-NRFaut temp/cook-v1-round2/calibration-resume.json` 与 `COOK_V1_RPC_PORT=38547 node script/v1-calibrate.mjs temp/cook-v1-run-ygVutW temp/cook-v1-round2/calibration-full-cached.json` 均为 252 个在界输入及 12 个越界拒绝。 | `temp/cook-v1-round2/parameters-foundry.log`、`calibration-{resume,full-cached}.json`、[参数矩阵](validation/cook-fun-v1-acceptance.md#p01p11) |
| 第二轮 5 · Docker CI 与索引依赖 | `35415d5c2fadf27fed00b8a2ce0d2d911654ca49` | `COMPOSE_PROJECT_NAME=cook-v1-round2-ci make subgraph-check` 通过 Linux amd64 断网 codegen/build 与 4 项固定 Matchstick 测试，包含显式零 reason 的回归。干净导出不带 `.env`、`COOK_V1_SNAPSHOT` 或旧快照，`npm ci --ignore-scripts --no-audit --registry=https://registry.npmjs.org` 后 `npm test` 54 项通过。真实旧版与本轮 Full 快照分别用 `COOK_V1_SNAPSHOT=<运行目录> npm test` 复验，各 75 项通过。 | `temp/cook-v1-round2/{container-mapping-offline,mapping-credential-check,clean-node,final-legacy-snapshot,final-full-snapshot}.log` |

### 第二轮链上验收

两轮均使用独立的新 Anvil 和本地索引。预检分别从 BSC 主网 RPC 和 fork 获取 chain ID、固定源块及官方合约代码哈希并比对。BSC 为 56，本地为 31337，源块为 `134631242`、`0xaebfa60ac4db309349e1f54c609d7873eaaa489ddcdc4e5f423d9ff069673b9a`。新 Factory codehash 为 `0x5e50f5f0ac8402360cf23cb3401515c755e16a10705e0231b2f20731132c5551`。启动和所有签名调用均在隔离项目中完成。

| 实例 | 目标块与 hash | 普通交易 | 回执总数 | 成功 | 预期回滚 | 索引 |
| --- | --- | --- | ---: | ---: | ---: | --- |
| Full · `temp/cook-v1-run-ygVutW/` | `134631611` / `0x393f94c846163b89a922b9d902c951668aa4f696df5a6232a7974f088ed65073` | 72 个独立成功 hash | 335 | 328 | 7 | `cook/v1-ygvutw`，GND v0.45.0 |
| Routes → Resume · `temp/cook-v1-run-NRFaut/` | `134631612` / `0x8f15f14bbdf59fe590713ce5cf0912f3dc8418ba6938c7a078a62e21da512592` | 72 个独立成功 hash | 336 | 329 | 7 | `cook/v1-nrfaut`，原 Graph CLI，证据用加强后校验器复验 |

- `M1/spcxb`、`M2/spcxb`、`M2/tslab` 各 12 买、12 卖，各方向 12 个独立输入量。单/双 stock 发行的有序 `LaunchCreated.stocks` 与同笔 `PoolRegistered` 匹配。四条多跳成功 hash 列在 `temp/cook-v1-round2/{full,resume}-summary.json`。
- 两轮各有四笔多跳最小输出回滚（USDT→V3→V4、MEME→V4→V3→USDT、USDT→V4→V4、MEME→V4→V4→USDT），目标为官方 Universal Router。超 30 个日历日、Creator 不能领 Dev 收益、已撤销签名三笔回滚目标为 Vault。七笔的 hash、调用对象和失败状态在各轮 `verification.json` 的 `expectedReverts`。全部原始成功和失败回执在 `receipts.jsonl`。
- 四方核对了发行费、分账、分红含 30 日双币实付、原 NFT 复投、回购、领取及余额。Full 有 1,266 条日志、364 条业务历史，Resume 有 1,267 条日志、365 条业务历史。两轮各 2 个项目、3 池、80 条 Swap、11 条 burn、63 个奖励币周期、219 个 TWAB 检查点、170 项 RPC TWAB 核对。Full 的 30 日双币实付为 3,488,911 gas，交易为 `0x2066099d57b51b212f01fd86ea9a03566f24786cbe62a4a06facf45a6fd8286b`。
- 索引重启后重新以同一目标块对账。重放各有五笔成功回执，核验创建与首买同块、旧分支移除、替换成交出现、恢复后移除实验分支。证据含原始回执、GraphQL 五个块快照、RPC 对账及源文件摘要。
- Full 完成文件 SHA-256 为 `f2b8da30be637521d83cc8c1f0c643e46528a2343cb73e91228664de3470a29a`，交易流水 SHA-256 为 `45211b77aecad14d407e5231afc635097677c15cc98c8f159683e03e922cb0e3`。Resume 对应为 `bfa495ca6a3dcd63e8750d92e714a0477cc536699b680bb99d46827c68d23bf4`、`b2de1108a6f8cd70dd9c67bd41f286504ed7e8f2104ef318a8cf7e3102eac6ef`。独立复算脚本为 `temp/cook-v1-round2/summarize-run.py`，对每条流水和 `verification.json` 所列的全部文件复核。可在各运行目录执行 `jq -r '.evidence|to_entries[]|"\(.value.sha256)  \(.key)"' verification.json | shasum -a 256 -c`。
- Resume 实际执行 `make fork-test FORK_MODE=routes`、`make fork-test FORK_MODE=resume RUN_DIR=temp/cook-v1-run-NRFaut`，Compose 项目为 `cook-v1-round2-resume`。Full 实际执行 `make fork-test`，Compose 项目为 `cook-v1-round2-full-cached`，`COMPOSE_FILE` 加载 `temp/cook-v1-round2/cached-runtime-compose.yaml` 使用已校验的 Foundry 构建产物和最新索引工具。运行日志分别为 `fork-resume-routes.log`、`fork-resume.log`、`fork-full-cached-retry.log`。同一新 Run Dir 内完成本轮收尾，既有完成凭证拒绝重复写入。
- Resume 完成后 Anvil 一度超时。只重启本轮隔离 Anvil，使用 `cast rpc --rpc-url http://127.0.0.1:38545 eth_getBlockByNumber 0x80650bc false` 核对目标块 hash，再用 `COOK_V1_RPC_PORT=38545 COOK_V1_GRAPH_PORT=38000 node script/v1-reconcile.mjs temp/cook-v1-run-NRFaut --check` 通过同块只读复核。Anvil 偶发超时的内部原因尚未定位。原验收目录保持原样。Full 的 `make reconcile RUN_DIR=temp/cook-v1-run-ygVutW` 也以本轮 Docker 配置通过只读复验，详见 `full-read-only.log`。

### 参数和生产交接

新部署的 252 个有效观测覆盖三档供应与两种币序、候选上下界和下一合法对齐前 1 个 Q96 单位。最大观测整数偏差为向下取整 59 bps，合约定点比较在 7,001 个离散起点、两种方向所需上限为 60 bps。候选模板允许 61 bps。测试 Q96 目标区间为 `[24254261426760301279129, 32049334346847784677266769479579]`。最大观测粉尘为 `14838636065`，最小观测库存与 L 分别为 `2100000000000000000000`、`676566113829122`。8 池 harvest 的 Foundry 夹具调用消耗 5,366,748 gas，9 池调用拒绝。

生产 FDV、区间、流动性、粉尘、经济门槛、批量、keeper 调度和索引确认策略仍待冻结。生产行情、报价历史及拒签规则、前端和官网发现以及生产角色和实际签名身份由对应责任方交接。只读预演测试了 0、0.01 BNB 和大整数，遗漏、空值及冲突 YAML 在解析阶段拒绝。签名交接的命令行用一次性 ECDSA 身份和无资金权限的 EIP-191 摘要实测通过。

### 依赖审计与容器证据

2026-11-20 用 `npm --userconfig=/dev/null audit --registry=https://registry.npmjs.org --json` 和 `npm --userconfig=/dev/null --prefix subgraph audit --registry=https://registry.npmjs.org --json` 分别审计根包和索引锁文件。根包前后均为 0。索引从 27 个受影响包条目（1 critical、16 high、10 moderate）降至 0。原锁中的 `decompress` 由 `graph node` 下载和解包本地节点，项目实际运行固定 Graph Node 镜像。移除 `@graphprotocol/graph-cli` 同时移除了这条依赖树，保留 AssemblyScript 和 Matchstick。完整审计 JSON 在 `temp/cook-v1-round2/audit-{root,subgraph}-{before,after}.json`。

Graph Node Dev v0.45.0 与 Matchstick 0.6.0 下载后二进制均核验 SHA-256。固定 AssemblyScript 0.19.23 与 GND codegen 调用的 Prettier 3.6.2。映射容器使用 Linux amd64 上的固定 Matchstick 二进制和 `network_mode: none`。GND 在本地索引部署时也禁止 npm 隐式下载并绕过 IPFS 和 Graph 的代理。对运行镜像检查确认开发凭证、私有配置、部署和验收目录均未进入映射容器。[Graph Node Dev v0.45.0](https://github.com/graphprotocol/graph-node/releases/tag/v0.45.0) · [Matchstick 0.6.0](https://github.com/LimeChain/matchstick/releases/tag/0.6.0)

复核中发现 GND 0.45 的可空 Int setter 会丢失显式 0。现行 mapping 直接存储 reason 的整数类型，新增断网回归分别测试撤销和跳过事件，Full 的 GND 索引也验证了真实撤销值和业务历史。

从单独的干净源码目录执行 `make -C <干净目录> ci` 全部通过。此次 `COMPOSE_FILE` 叠加 `temp/cook-v1-round2/seeded-ci-compose.yaml`，复用经 `verify-deps` 验证的 Solidity 依赖与固定工具链；索引镜像按正常 Compose 入口构建。fmt、lint、ABI、正常 build/size、66 个 Foundry、54 个默认 Node 和 4 个 Matchstick 全通过。无缓存重拉 Git 子模块遭遇上游慢速和传输中断，完整验收和 CI 使用上述已校验的缓存。命令与结果见 `temp/cook-v1-round2/{clean-ci-seeded-build,clean-ci-seeded-run,clean-docker-ci-real,stopped-cold-attempts}.log`。开工已有的 30 个 Docker 卷均保留，最终检查见 `temp/cook-v1-round2/{start-volumes,end-volumes,final-worktree-check,event-topics}.log` 或对应 `.txt`。

## 2026-11-20 第三轮复查

分支为 `main`，起始 HEAD 为 `7e1845063303fadb98a781e7a58fc70b8ab52cfa`，比 `origin/main` 超前 21 个提交。跟踪文件及暂存区干净，已有未跟踪的[第三轮复查](reviews/cook-fun-v1-review-round-3-2026-11-20.md)。起始状态、该文件摘要和原卷清单见 `temp/cook-v1-round3/{start-head.txt,start-status.txt,review.sha256,start-volumes.txt}`。最终核对中该文件与两份原始验收档案摘要一致，开工已有卷全部在列。

| 阶段 | 完整 commit SHA | 测试及结果 | 证据 |
| --- | --- | --- | --- |
| 路由、维护恢复与 P09 | `9632c842682e5fd2c6ae6c1aa38fe05e58917688` | 路由和恢复定向测试 6 项通过，覆盖两种币序方向、checksum/小写/ABI tuple、无关地址和重复币、两条混合路线建单余额前提、最终 minOut、维护入块后拒绝和未知链头拒绝。真实 SPCXB/TSLAB 和官方 upstream 完成 72 笔普通交易和 4 条多跳；隔离 P09 八池实收两币，九池回滚，第九池单独可收。 | `temp/cook-v1-round3/{stage1-targeted,full-onchain,p09-onchain,p09-rpc-verification,p09-receipt-model}.log`，`temp/cook-v1-run-BmVCvA/p09.json` |
| 独立业务完成、离线重放与最低 Node | `892a616d29042f5dc46479e18bdb0534cbaedaf0` | 定向测试 39 项通过。默认无私有快照和 `.env` 的干净源码下，Node 20.18.1 与 22.15.1 各 76 项通过、0 跳过。第二轮 Full 和 Resume 的独立副本分别新封 12、13 个输入摘要；对两份原档可选快照回归各 40 项通过。 | `temp/cook-v1-round3/{stage2-targeted,clean-node20,clean-node22,snapshot-ygVutW,snapshot-NRFaut}.log`，`temp/cook-v1-round3/archive-{ygVutW,NRFaut}/` |

静态和容器检查通过 `make fmt lint abi-check build`、`forge test --offline --summary`（66 项）及 `COMPOSE_PROJECT_NAME=cook-v1-round3-ci make subgraph-check`（Linux amd64 断网映射 4 项）。Vault runtime 是 24,556 B，距上限 20 B。Factory runtime/initcode 是 20,145 / 47,483 B。合约、ABI、锁文件、候选设置及索引源码与基线一致。证据为 `temp/cook-v1-round3/{static-final,foundry-final,mapping}.log`。

负向回归覆盖少一笔、12 笔中重复输入、错池、回购冒充普通买、重复哈希、汇总被篡改、分红未成熟或缺少真实付款、回购缺真实 burn、复投新增 L 为零、流水和逐池汇总缺档。另用两个独立的第二轮 Full 副本分别移除 `trades.jsonl` 和 `ordinary-summary.json`，两次均退出 1 且未写新凭证。

新 Full 的业务目标块为 `134631611`、`0xde9bfa4d27f85bb14f1bda59094f18c67cf2dd024790a3ca5f81805754de5b71`。使用新 Compose 项目 `cook-v1-round3-full`，宿主 Node 完成链上流程，Docker `FORK_MODE=retry` 完成 Graph 部署、重启、同块对账、短分叉及封存。Graph 和之后 Anvil 分别重启，均在持久化目标块通过只读复核。记录在 `temp/cook-v1-round3/{full-index,full-read-only,full-read-only-after-anvil-restart,full-sealed-digests}.log`。新 `verification.json` SHA-256 为 `b9881a8bb1fb06fc4219507cf4f75f9da5c04f0c6ec60364de169a76c9bc14eb`。新旧数量、gas 和 P09 三笔回执见[验收矩阵](validation/cook-fun-v1-acceptance.md#第三轮-bsc-fork-结果)。

中断恢复实测使用另一新 Compose 项目 `cook-v1-round3-recovery`。在 routes 结束后启用 `temp/cook-v1-round3/interrupt-after-rotate.mjs`，通过 `node --import` 让恢复进程在签名者轮换已入块、回执追加到流水前退出。轮换回执的哈希是 `0xce1cee59812b2ae1fb317554b206bfe1efab1c461cddcfe5884488ed57c526b5`，状态成功，区块 `134631432`。再次执行 `resume` 返回 `MAINTENANCE_MAY_BE_PARTIAL` 并回报已入块交易，`retry` 因链上阶段只到 routes 拒绝。核对节点链头和原检查点、结果、流水摘要后确认两次拒绝没有发送交易。保留该卷，复现与隔离重跑步骤见 [README](../README.md#维护中断恢复)。证据见 `temp/cook-v1-run-d7F5xS/` 和 `temp/cook-v1-round3/{controlled-interruption,interrupted-resume,interrupted-retry}.log`。

参数预览在新 Full 的业务块重跑，252 个在界观测及 12 个越界拒绝，向下取整最大偏差 59 bps，按合约定点比较最大所需偏差 60 bps。初次预览调用超时后，重启本轮隔离 Anvil，以同一持久块重验通过。P09 的 8 池为候选上限，生产 keeper 调度、索引确认策略与批量余量由发布方冻结。混合路线生产资金归因、残留返还与 Dev 确认页由前端验收。完整冷构建未重跑，本轮 fork 复用固定工具镜像和已验证的 Solidity 构建产物，Docker 对账入口挂载当前源码。

## 2026-11-21 Stove Gateway 登记与 V1 索引

当前分支为 `main`，起始 HEAD 为 `9733827a374be5915270509f025d27c5f02b13a9`，实现提交为 `3b5c22c2fc7d003fd3ea3631ef73ed589e1cb14b`。实现提交包含集成依赖的既有多链发布代码、已恢复的 Stove 合约、ABI 和测试。开工时的 Chapel 多跳路由、根 README 和审计文件保留在工作区。

- [公共登记表](../deployment/stove-gateways.json)按数字 chain ID 提供已有 Gateway。56 和 97 的新完成记录写入 `externalContracts.stoveGateway`。旧记录按真实 chain ID 补读并保留原文件，快照冲突明确拒绝。Gateway 元数据在 journal `configHash` 之外。
- V1 从各自 Gateway 创建块回补，Cook 的起始块沿用原部署记录。新增 `StoveTrade`、`StoveGateway`、`StoveGatewayAsset` 和 `StoveGatewayChange`，使用块哈希、交易哈希与日志序号定位成交和管理事件。结算按地址累计原始整数，退款按输入币查询。[发布说明](../deployment/README.md) · [GraphQL 示例](../subgraph/v1/README.md#stove-股票申购与赎回) · [Gateway 调用](../src/stove/README.md)
- `goldsky.mjs` 以渲染器的期望数据源为准验证编译包，为地址保留 YAML 字符串引号，检查网络、块、上下文、ABI 和 WASM。映射镜像内置登记表，公共构建从挂载的发布目录读取。31337 fork 即使用 `bsc` 别名也只有四个 Cook 数据源。

| 验收命令或路径 | 结果 | 证据 |
| --- | --- | --- |
| `npm test` | 提交内容导出后 80 项通过，完整工作区 81 项通过，额外一项为开工已有的 Chapel 多跳测试。覆盖旧记录、错链、快照冲突、错地址、错起始块、编译包文件及中断后重跑。 | `temp/stove-validation/staged-node.log`、`temp/stove-node.log` |
| `make fmt`、`make build lint`、`make abi-check`、`forge test --offline --summary` | 全部通过。Foundry 172 项含 106 项 Stove 测试。 | `temp/stove-validation/{fmt,built-lint,all-foundry}.log`、`temp/stove-abi-check.log` |
| `make subgraph-check` | GND codegen、WASM 和断网 Matchstick 9 项通过。覆盖构造状态、资产移除、暂停与恢复、换 owner、两方向退款、同笔多事件、按地址保留不同精度的原始整数，以及同笔 Cook Swap 的台账隔离。 | `temp/stove-validation/subgraph-check.log` |
| `COOK_CHAIN_ID=<56、97 或 8453> make subgraph-release-build` | 隔离目录中的真实 GND 编译包全部通过验证。56 用带快照记录，97 用旧格式记录，8453 只有四个 Cook 源。编译容器断网。Cook 地址及部署块来自测试记录，产物用于验收。 | `temp/stove-validation/build-{56,97,8453}.log`、`temp/stove-validation/releases/<chainId>/subgraph/` |
| `COOK_V1_SNAPSHOT=temp/cook-v1-run-cDn1y3 node --test tools/v1-reconcile.test.mjs tools/v1-completion.test.mjs` | 保留的 V1 对账和负向回归 66 项通过。用同一 31337 记录实际渲染了四个 Cook 源，Docker 构建上下文断网可读取登记表，私有设置排除于上下文。 | `temp/stove-v1-reconcile.log`、`temp/stove-validation/{v1-fork.yaml,docker-context.log}` |
| `docker compose build release` | 使用 `deployment/compose.verified.yaml` 和本地已校验的 Solidity 依赖完成工具镜像构建。镜像断网运行时可读取登记表，31337 仍只生成 Cook 源。 | `temp/stove-validation/docker-release.log` |
| 隔离 Chapel Anvil fork，真实运行 `runDeployment` | 首次运行恰好两笔创建交易，nonce 从 0 到 2。新版和旧版完成记录重跑均返回同一 deployment，旧文件及两个 journal 保持原样。错起始块快照拒绝，nonce 和链头都未移动。 | `temp/stove-validation/chapel-deploy.{mjs,log}` |

只读 RPC 以创建块复核两份公网回执的状态、目标合约、区块号与哈希。在同块复核 Gateway runtime hash 与 Router getter，解码得到 `OwnershipTransferred` 与 `AssetSupportUpdated` 两条构造事件，证据为 `temp/stove-public-receipts.log`。每条链抽查创建后 500 块及最新 500 块，样本内没有 `TradeExecuted`。完整公网成交历史与生产报价签名在本轮证据之外。见 `temp/stove-validation/trade-log-sample.log`。

本地 Graph Node v0.45.0 索引真实 Gateway 合约与 MockStoveRouter 的受控签名成交。Gateway 在 Cook 数据源起始块之前已可查询。两种同名结算币分别是 6 位和 18 位。两条 README 查询实际通过。短分叉前 mint/redeem 计数为 1/1，废弃分支曾到 2/1，回滚后替换分支为 1/2。废弃交易消失，既有 ID 保留，替换成交只计入一次。证据为 `temp/stove-validation/{local-replay.mjs,local-replay.log,local-replay.json,local-graph.log}`，快照 SHA-256 为 `6dfddd4bba7c564f3d6a68c370c63f794495fb60f05395f91f363f5825ed7460`。

公网广播、Goldsky 发布和完整公网历史回补由发布方执行。


## 2026-11-21 Goldsky 事件订阅校验

实现提交为 `561e64520c581e546938d86c4b9f900deb01dd25`。从原 Chapel GND 包复制出的临时包删除了 `TradeExecuted`，旧校验器仍然接受。新增回归先复现失败，再由修复通过。每个静态数据源和动态模板现在都按 `renderManifest(release)` 检查完整 `eventHandlers`，核对声明的 handler 在对应 WASM 中导出为函数，并逐字节比对构建输入和包内的 schema。校验通过后才写回 manifest。

| 命令或验收 | 结果 | 证据 |
| --- | --- | --- |
| `node --test tools/v1-release.test.mjs` | 覆盖漏订阅、额外与重复订阅、签名变化、错绑已有函数、错误订阅选项、动态模板、空 WASM 和错误 schema。原链、地址、起始块、context 和 ABI 回归保留。 | `temp/goldsky-handlers.GHmQmF/{baseline-repro,regression-before,regression-after}.log` |
| `npm test` | 当前工作区 81 项通过。仅导出暂存内容后用 `npm ci --ignore-scripts --no-audit` 安装依赖，80 项通过，保留在工作区的 Chapel 多跳测试另计。 | `temp/goldsky-handlers.GHmQmF/{npm-test,staged-npm-test}.log` |
| `make subgraph-check` | GND codegen、WASM 构建和断网 Matchstick 全部通过，共 9 项。 | `temp/goldsky-handlers.GHmQmF/subgraph-check.log` |
| `COOK_CHAIN_ID=<56、97 或 8453> make subgraph-release-build` | 在隔离的测试部署目录重新生成三条链的 GND 编译包，正常包全部通过，三个包的 schema 与源码逐字节一致。Chapel 的四个临时副本分别删除 `TradeExecuted`、改绑到同一 WASM 已导出的函数、替换为空 WASM 和替换为错误 schema。四个副本均被拒绝，失败前后的 manifest 字节一致。 | `temp/goldsky-handlers.GHmQmF/build-{56,97,8453}.log`、`temp/goldsky-handlers.GHmQmF/built-package-check.log` |

暂存区仅包含本次校验和回归测试，现有多跳测试补丁保留在工作区。验收使用本地及 Docker 离线产物。

## 2026-11-21 BSC Testnet 公网部署与多跳成交

实现提交 `a12522031ddf12795f745bd0be5203d9a33d7359` 收录了 Chapel 多跳脚本、Makefile 入口、配置示例及链 97 的公开部署记录。Policy 的成功回执位于块 `143874193`，Factory 在块 `143874210` 创建并部署 Vault。[部署记录](../deployment/97/deployment.json)

测试网 Universal Router 地址为 `0x3632cecDe5bBBf9329E7a6731E8F460cDd0a8390`，V4Quoter 地址为 `0x378683ab403124e425a10AFe088d06ceBe831D1d`。首轮用 0.001 测试 USDT 经测试股票买入 988.664053810212085937 枚测试 MEME，再卖出 494.332026905106042968 枚，收到 0.00048714995124321 测试 USDT。两笔交易均已复核成功回执，每笔结算经过两个池。[买入回执](https://testnet.bscscan.com/tx/0xb431661b41fabf55ef9338f901c3d4acb565cffce13e09bc5c724919d1fe0daa) · [卖出回执](https://testnet.bscscan.com/tx/0xd61d39430e3fa726d5e8537b98e58082f10071ad1a4b27e96988e973621d649b)

`npm test` 通过 81 项。对实际部署记录和子图包执行 `finalizePackage` 通过。Goldsky 版本 `cook-v1-chapel/1.0.0` 已响应 GraphQL 查询，复核时 `_meta.block.number` 为 `137170177`，`hasIndexingErrors` 为 `false`，当时仍在回补 Stove 历史。[公开子图](https://api.goldsky.com/api/public/project_cmw5c660zdo9l01xi0bbvfblk/subgraphs/cook-v1-chapel/1.0.0/gn)
