# P0 实现复查与优化记录

> 本页保留当时的历史审计/实现结果；旧测试网络入口与地址已撤下。当前 BSC Testnet 全流程以 `make fork-test` 和[本轮验收](../validation/t02-test-asset-lifecycle.md)为准。
日期：2026-09-18。复查基线为 `750c012...d682382`（`finish P0`），并以当前 HEAD 的实际文件为准核对后续修订。规格来源为 TODO 的 P0 清单、D02–D05/D07、P0 实验报告和产品/实施计划。

## Standards

仓库没有自有编码规范文件；按既有 Foundry 格式、构建约束和通用代码异味复查，未发现硬性规范缺陷。P0 实验与 P1 正式实现的重复是独立验证资产，不应为了去重而合并。

发现一处判断性耦合：`P0ExactInputRouter` 原本为读取配对资产而依赖 `P0CompositeHook.configs()` 自动 getter 的完整返回布局。现已新增 `pairedAssetFor(PoolId)` 窄查询，Router 不再随 Config 其他字段变化而修改。

三个实验集成测试仍存在初始化 fixture 重复；它不影响正确性，并且各套件的部署差异较大。本轮不为减少少量测试代码引入新的继承层。

## Spec

复查发现并处理以下缺口：

1. P0 文档曾声称交付 `.github/workflows/ci.yml`，仓库实际没有该文件。项目已明确不需要 GitHub Actions，因此规格和验收记录改为平台无关的本地 `make ci` 门禁，不再虚构 workflow 交付物。
2. 固定 fork 配置保存了区块哈希，但测试只校验区块高度。`OfficialDeploymentForkTest` 现在先在固定块检查代码/绑定，再滚动一块并断言前一区块哈希。
3. D02 记录的是 Core 嵌套的 forge-std/Solmate revision，而 Makefile 使用项目直接依赖 revision，语义不清；并且已有的错误依赖目录会被静默接受。文档现已区分嵌套与直接版本，`check-dependencies.sh` 对四个直接依赖计算确定性树摘要并拒绝漂移。
4. `make ci` 原本不验证 Foundry 版本，也没有显式静态检查。现新增 `check-toolchain.sh` 和 production `src` 高严重度 lint 门禁。
5. Anvil smoke 原本可能在 8545 被占用时误连其他节点。脚本现在检测已存在 JSON-RPC 服务并明确失败。
6. `npm ci` 原本依赖用户级缓存的权限状态。Makefile 现在默认使用 `/tmp/cook-core-npm-cache`，也允许通过 `NPM_CACHE` 覆盖，避免本地门禁被损坏的全局缓存阻断。
7. 固定 Foundry v1.8.3 后，当时正式单笔 exact-input 实测 671,646 gas，而旧本机 v1.5.1 记录为 649,254。D07 当时把门槛校准为 700,000；后续 V1.6 holder 供应基准保护使正式路径增至 709,188 gas，门槛按同一规则再次校准为 725,000，其他 gas 门槛不变。V1.7 固定该基准、不再允许后续持仓抬高。

没有发现 P0 数学结论、真实 V4 部分成交、小时账务、观察/回购或组合回调的行为错误，也没有发现超出 P0 目标的实质范围蔓延。

## 验证

使用官方 Foundry v1.8.3（commit `cae51ad`；下载包 SHA-256 与 D02 固定值一致）执行完整 `make ci`：

- 工具链版本、四个直接依赖的确定性树摘要、格式和 production `src` 高严重度 lint 均通过，且 lint 抑制注释均实际命中；
- `forge build --sizes --skip test` 通过，CookCore runtime 为 22,929 B，低于 23,000 B 项目门禁；
- Solidity 29 个套件共 165 项：162 通过、0 失败、3 跳过；Python 独立模型 12 项全部通过；Node 部署器 11 项全部通过；
- Anvil smoke 完成整套部署、绑定验证和市场创建；仓库不维护 `.github/workflows/ci.yml`，本地与外部流水线统一调用 `make ci`。

跳过项是 BSC、旧测试网络 固定部署 fork 和 旧测试网络 完整生命周期测试，原因均为对应 RPC 未配置。这不替代后续提供 archive RPC 后的两链区块哈希验证。
