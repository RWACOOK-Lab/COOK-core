# Cook.fun V1 复查修复验收

本轮从 `main` 的 `3c791e6e202db4f0e174b22ef7858be985607d62` 起步。原实施记录、实测回执和快照保留。阶段完整 SHA、命令及证据见 [实施进度](../Cook_fun_V1_implementation_progress.md#2026-11-20-复查修复)。

## 退役和保留

| 类别 | 处理 |
| --- | --- |
| 旧协议合约 | 删除 CookCore/Factory/Token、Hook 市场、SwapExecutor、QuickTrade、Registry、Stove、旧部署器和专属 interfaces、libraries、types、mocks、experiments |
| 配套脚手架 | 删除上述实现的活动测试、旧 Python 模型、部署及注册配置、旧交易和测试网 fork 脚本、旧 Make/npm 入口及 ABI 导出 |
| 旧索引 | 删除旧 schema、manifest、mappings、测试、示例配置和 ABI。V1 是当前 codegen、WASM build、映射测试和 fork 索引入口 |
| 运行依赖 | 保留 MockSPCX、官方 PoolManager ABI、RPC 工具及测试。干净镜像从固定依赖构建 PoolDonateTest，从 V1 Execution 测试构建 BuybackBatch |
| 历史权益与当时证据 | 保留文档、用户 `.env`、`deployments/` 和已有 `temp/`、Compose 卷。历史三项权益 ABI 从原基线 Git 导出。主网、测试网地址和用户领取说明见 [历史部署](legacy-deployments.md) |

删除清单共 186 项，见 `temp/cook-v1-review-baseline/deleted-paths.txt`。也可用 `git diff --name-only --diff-filter=D 3c791e6e202db4f0e174b22ef7858be985607d62..HEAD` 重建。历史 ABI 方法的对照文件在 `temp/cook-v1-review-baseline/*-methods.txt`。

## 合约和配置

| 指标 | 原基线 | 修复后 | 差值 |
| --- | ---: | ---: | ---: |
| Vault runtime | 24,526 B | 24,556 B | +30 B，余 20 B |
| Factory initcode | 47,401 B | 47,431 B | +30 B，余 1,721 B |
| Foundry 30 epoch 双币 claim 执行 | 3,387,330 gas | 3,387,850 gas | +520 gas |
| 真币 fork 30 epoch 双币 claim 回执 | 3,488,391 gas | 3,488,911 gas | +520 gas |

尺寸由正常 `forge build src --sizes` 检查。显式测试部署预演含参数的 Factory 创建数据为 47,911 B。预演在 BSC 固定来源块的本地 fork 执行一次 `eth_call`，真实走三个构造函数，精确保留测试费额 `9007199254740993`。配置校验支持 YAML 裸整数及引号整数，拒绝小数字面量。spacing 60 验证官方 Core 的 29,576 tick 和容量边界。

Foundry 共 63 项。双币用例覆盖首次外部付款读到两币已结清负债、第二币失败还原全批及 `[A,A]` 一次支付。两池共享 stock 的状态机额外以 256 轮、32,768 次调用和 0 revert 复查。两条确定性轨迹合计每池 2 次有效领取、2 次增原 NFT、1 次回购。每步独立核对原生实收、逐池资金、共享总负债、供给和 NFT 的 L。

宿主 Matchstick 3 项通过。Node 在留存旧快照的 19 种历史/角色/权重损坏以及 1,001 条分页回归通过，新快照另验证检查点缺失。旧五个原证据文件 SHA-256 相符。见 `temp/cook-v1-review-claims/`、`temp/cook-v1-review-reconcile/`、`temp/cook-v1-review-tooling/final-ci-no-install.log`。

## 实际验证命令

```sh
forge build src --sizes --offline
forge test --offline --match-path 'test/v1/*.t.sol' -vv
FOUNDRY_INVARIANT_RUNS=256 FOUNDRY_INVARIANT_DEPTH=128 forge test --offline --match-contract V1InvariantTest -vv
COOK_V1_SNAPSHOT=temp/cook-v1-run-ayLgNR npm test
COOK_V1_SNAPSHOT=temp/cook-v1-run-cEOUOm make -o deps ci
docker compose config --quiet
make deploy-plan DEPLOY_CONFIG=temp/cook-v1-review-tooling/preview-fixture.yaml
make fork-test
make fork-test FORK_MODE=resume RUN_DIR=temp/cook-v1-run-cEOUOm
make reconcile RUN_DIR=temp/cook-v1-run-cEOUOm
```

首次隔离运行 `cook-v1-review-1120` 到 M2 时 Anvil 无响应。停止 Graph 后基础 RPC 仍超时，重启后恢复到最近的持久块。随后新项目 `cook-v1-review-1120b` 从空卷先运行 Anvil，以 `docker compose up -d --no-build --wait anvil` 和当时的 `make -o up fork-test FORK_MODE=routes` 完成交易。当前入口直接按该顺序启动，资金阶段完成后再拉起 Graph。预演在另一实例串行运行。首次失联的内部根因未独立复现。

恢复验收在交易块 134631431 拒绝提前 complete，随后继续维护。目标块 134631612 的哈希为 `0x7361f5a93304d60c469c472cc7002c60dd4e603bc3095d2d2048bb152e3cb64d`。336 笔回执、1,267 条原始日志、80 条 Swap、11 条 burn、365 条业务历史、219 个权重检查点和 170 组 RPC TWAB 查询通过。Graph Node 重启后同块结果一致。成功替换短分叉后，另以空块使 Graph 追平 Anvil 恢复链，两项目及替换 Swap 的消失可复核。原业务块的只读复核再次通过。证据为 `temp/cook-v1-run-cEOUOm/` 和 `temp/cook-v1-review-tooling/` 中的 `resume.log`、`premature-complete.log`、`resumed-index-restored.log`、`resumed-read-only.log`。

## 最终真币 fork

默认完整模式使用独立项目 `cook-v1-review-full` 和空卷。源链 BSC 56 固定于 134631242，哈希 `0xaebfa60ac4db309349e1f54c609d7873eaaa489ddcdc4e5f423d9ff069673b9a`。业务节点为 31337。使用干净构建的合约 artifact，并在复用该镜像依赖的验证镜像中更新本轮脚本。隔离端口和 Compose 覆盖见 `temp/cook-v1-review-tooling/compose-full.env`，恢复模式端口见同目录 `compose-resumed.env`。

| 池 | 普通买 | 普通卖 |
| --- | ---: | ---: |
| M1 / SPCXB | 12 | 12 |
| M2 / SPCXB | 12 | 12 |
| M2 / TSLAB | 12 | 12 |

两个运行各有 72 个独立成功交易哈希，六组各有 12 个不同输入额。四条真实多跳涵盖 SPCXB 的 V3/V4 买卖和 TSLAB 的 V4/V4 买卖。资金维护涵盖外部 LP、单池与批量 harvest、逐币分账、签名回购与原 NFT 增仓、空周期结转、30 日双币分红、平台与 Dev 提取和发行费。逐笔交易和回执核验见 `temp/cook-v1-review-tooling/ordinary-receipts-audit.json`。

完整模式业务完成后，首次 Graph 收尾遇到本地 Anvil 无响应。重启该隔离 Anvil 后确认链头仍为已保存业务块，再以 `make fork-test FORK_MODE=retry RUN_DIR=temp/cook-v1-run-rcelGa` 完成索引收尾。335 笔回执、1,266 条原始日志、80 条 Swap、11 条 burn、364 条业务历史、219 个 TWAB 检查点、63 个奖励币周期和 170 组 RPC TWAB 检查在同一块通过。业务块为 134631611，哈希 `0x6a0884f07812be3328ae6eb8cb8eb92d4f64166d723ee60eb19b6e543d4f829e`。

| 证据 | 本地路径 |
| --- | --- |
| 原始回执、普通交易、资金和许可 | `temp/cook-v1-run-rcelGa/` 中的 `receipts.jsonl`、`trades.jsonl`、`ordinary-summary.json`、`dividend-claim-30.json`、`fund-rounds.jsonl`、`permits.jsonl` |
| RPC、模型、Graph | 同目录 `rpc-reconciliation.json`、`receipt-reconciliation.json`、`graphql-snapshot.json`、`reconciliation.json`、`reconciliation-after-restart.json` |
| 短分叉及完成状态 | 同目录 `graphql-replay.json`、`verification.json`。替换分支确认后恢复到原业务状态，空块追上索引，恢复高度 134631618，哈希 `0x0f91cc28b7ad926d7ab1c89efe5589ceecd8ee8220008dc910fe08f3f0cdaefb` |
| 命令和异常恢复 | `temp/cook-v1-review-tooling/full.log`、`full-retry-ready.log`、`final-image-build.log` |
| 卷和历史留存 | 同目录 `volume-persistence.log`、`volume-persistence-retry.log`、`retained-sha-final.log`。恢复实例 `make down` 后三个 named volume 仍在，重启服务后同块对账通过。首次立即复核出现连接未就绪，等待 RPC 可读后复核成功。开工前的卷均存在 |

## 未验证

生产费额、角色、模板和经济参数仍需责任方冻结。生产行情和签发服务、keeper、前端交互及 Uniswap 官网发现由对应团队验收。链上动作全部在本地 fork 完成，索引部署使用本地离线 IPFS 和 Graph Node。部署预演以测试配置验证构造产物。

构建日志中，现有锁定的 Graph CLI 开发依赖审计报告 27 项待处理，见 `temp/cook-v1-review-tooling/final-image-build.log`。本轮验收范围为固定版本的本地工具链。
