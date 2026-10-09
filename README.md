# COOK-core
COOK Smart Contract

## 产品与合约设计

- [COOK V1 合约产品设计](docs/COOK-contract-product-design.md)：面向产品、前端和合约团队的产品周期、关键公式、资金流和架构基线。
- [D08 Creator 初始 LP 收益权](docs/specs/d08-creator-lp-rewards.md)：当前 LP 收益归属、分段成交、Creator 领取及新的经济验收口径。
- [协议参考核验笔记](docs/references/protocol-research.md)：成熟协议的参考范围、第一方资料及待验证事项。
- [设计复核记录](docs/reviews/design-final-review.md)：已修正问题、各合约公式、边界覆盖、数值核对及实现关卡。
- [合约实施计划](docs/COOK-contract-implementation-plan.md)：优先级、待确认项、技术验证、实现依赖与测试验收标准。
- [开发 TODO](TODO.md)：按阶段维护任务状态与验收证据。
- [产品确认记录](docs/product-clarifications.md)：已确认偏好、FDV 范围建议、创建流程和测试网络安排。
- [YAML 核心部署器](docs/deployment/generic-js-deployer.md)：通过 `deploy/config.yaml` 部署生产 Registry、必需库和 Executor/Core/Factory，输出精简且不含交易记录的报告。
- [AssetRegistry 管理说明](deploy/ASSET_REGISTRY.md)：批量注册/移除 Stove 股票 Token、重复跳过和 admin 转移流程。

P0 实验验证已经完成。`src/experiments`、`src/mocks` 和对应测试用于证明 V4 结算、部分成交收费、发行数值、小时奖励与观察模型；它们不是正式部署清单，其中 mock 只用于测试。

## 手续费收款与权限

Factory 分别保存全局 `issuanceFeeRecipient` 和 `tradeFeeRecipient`，可以相同或不同。发行费全部归前者；平台的股票交易费 10% 分成归后者。各自当前收款人调用对应 setter 一步转让地址，新地址立即接管修改权及全部未领取和未来收入。换址不改变费率、分账或 Dev、Holder、Creator 权益。

合约尚未正式上线；仓库统一使用当前接口及部署配置，不保留旧接口或兼容分支。TO-MM 交付资料标为 `not_deployed`，公共网络地址和交易证据留待实际部署填写。

环境安排：本地使用 Anvil，T02 在启动时最新 Ethereum Sepolia（chain ID 11155111）及其官方 Uniswap V4 fork 上演练，生产目标为 BSC。P0/G1、I01–I11 及 T02–T04 的历史验收已完成；本轮手续费收款变更已通过全部相关门禁，结果见 [I11 验收](docs/implementation/i11-integration-handoff.md)。联调方从[V1 合约联调手册](docs/integration/v1-contract-integration.md)和 `abi/` 开始。下一步是 T05 与 G2；D01 真实 Stove 接入与 D06 部署实参仍按计划留在 P2。

## 本地验证

```bash
make deps
make fmt
make lint
make build
make abi
make abi-check
make deploy-test
make test
make anvil-smoke
make t02-fork
make d08-fork
make deploy-core-fork-test
```

核心部署统一编辑 `deploy/config.yaml`，然后执行：

```bash
make deploy-core
make stove-assets
```

一份 YAML 只描述一条链。chain ID、RPC 环境变量名、V4 PoolManager/hash、发行费和两个初始收款地址
都在 YAML schema 2 中明确配置（`initialization.issuanceFeeRecipient` / `initialization.tradeFeeRecipient`）；生产 Registry 由部署器自动创建并输出地址。部署后编辑
`deploy/stove-assets.json`，通过 `make stove-assets` 批量注册或移除股票 Token。RPC URL 和私钥
只保留在 `.env`。

固定区块 fork 需要在 `.env` 配置可读历史状态的 `SEPOLIA_RPC_URL` / `BSC_RPC_URL`；默认测试会明确跳过没有凭据的 fork suite。
