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
- [YAML 核心部署器](docs/deployment/generic-js-deployer.md)：通过 `deploy/config.yaml` 部署生产 Registry、必需库和 Executor/Core/Factory，可选在同一次流程末尾部署独立 Stove Gateway，输出精简且不含交易记录的报告。
- [AssetRegistry 管理说明](deploy/ASSET_REGISTRY.md)：自动同步 18 位精度 Stove 股票、增量注册、独立人工移除和 admin 转移流程。
- [Stove Gateway 接入](docs/integration/stove-gateway.md)：独立的 Stove 股票 mint/redeem 合约、报价字段、授权、退款和管理权限。
- [快捷交易增量部署](docs/deployment/quick-trade-incremental.md)：复用已有主网/测试网报告，只部署QuickTradeRouter，自动保存新报告并衔接subgraph和后端integrations。
- [Stove Gateway 生产验收](docs/deployment/stove-verification.md)：部署后的 BSC 主网独立只读验收及验证边界。
- [Stove Gateway 测试网 fork](docs/validation/stove-fork-test.md)：单独 fork BSC Testnet，自动获取真实报价并验证双向申赎，无需部署 Cook Core。

P0 实验验证已经完成。`src/experiments`、`src/mocks` 和对应测试用于证明 V4 结算、部分成交收费、发行数值、小时奖励与观察模型；它们不是正式部署清单，其中 mock 只用于测试。

## 手续费收款与权限

Factory 分别保存全局 `issuanceFeeRecipient` 和 `tradeFeeRecipient`，可以相同或不同。发行费全部归前者；平台的股票交易费 10% 分成归后者。各自当前收款人调用对应 setter 一步转让地址，新地址立即接管修改权及全部未领取和未来收入。换址不改变费率、分账或 Dev、Holder、Creator 权益。

合约尚未正式上线；仓库统一使用当前接口及部署配置，不保留旧接口或兼容分支。公共网络地址和交易证据留待实际部署核验后生成。

环境安排：公共测试网使用 BSC Testnet（chain ID 97），生产目标为 BSC。`make fork-test` 从启动时最新 BSC Testnet 块建立隔离 Anvil fork，复用既有 V4 清单，按 `deploy/config.yaml` 部署 Cook/Registry/Gateway，从 Stove 发现登记并买入真实 ShareToken，再执行完整 Cook 生命周期；所有交易只发送 localhost。新版联调以本次运行证据为准，2026-10-15 的 Mock 旧流程结果见[历史验收](docs/validation/t02-test-asset-lifecycle.md)。联调从[V1 合约联调手册](docs/integration/v1-contract-integration.md)和 `abi/` 开始；真实 Stove、正式参数、T05 与发布门禁仍需独立完成。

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
make official-fork-test
make fork-test
make stove-fork-test-all
```

`make test` 运行本地 Solidity、Python 和部署工具回归，不连接外部 RPC。
主网官方合约的检查独立运行，RPC 在 `.env` 配置：

| 命令 | RPC 要求 | 检查范围 |
| --- | --- | --- |
| `make official-fork-test` | `BSC_RPC_URL`，支持最新状态的 full node 即可 | 最新块的 chain ID、官方合约 runtime hash 和 getter 绑定 |
| `make official-fork-test-archive` | `BSC_ARCHIVE_RPC_URL`，必须可读固定历史状态 | 区块 `122065116` 的相同合约检查，以及固定块号和 block hash |

只有 full node 时运行 `make test` 和 `make official-fork-test`；`BSC_ARCHIVE_RPC_URL` 可以留空。
两个显式主网检查入口缺少对应 RPC 配置时均会失败；历史检查不会自动切到最新块。
最新块检查和本地回归通过，不代表固定历史块检查通过。
直接运行 `forge test` 会包含两类主网 fork 测试，需要同时配置上述两个 RPC；日常本地回归使用 `make test`。

核心部署统一编辑 `deploy/config.yaml`，然后执行：

```bash
make deploy-core
make stove-assets
```

一份 YAML 只描述一条链。chain ID、RPC 环境变量名、V4 PoolManager/hash、发行费和两个初始收款地址
都在 YAML schema 2 中明确配置（`initialization.issuanceFeeRecipient` / `initialization.tradeFeeRecipient`）；生产 Registry 由部署器自动创建并输出地址。部署后编辑
`deploy/stove-assets.json` 的 Registry 地址，并在 `.env` 填写完整的 `STOVE_TOKENS_API_URL`、RPC URL 和 admin 私钥。
`make stove-assets` 获取 share 列表，只选择 `decimals === 18` 的 `token_address`，在链上校验后去重追加到 JSON，
再重新读取 JSON 增量注册，已登记地址跳过。输出区分本次 JSON 新增数与链上实际注册数，既有地址不会自动删除。
主网需要切换 API URL、chain ID、RPC 变量名和 Registry 地址。

当前 BSC 主网使用独立配置 `deploy/stove-assets-bsc-mainnet.json`，Registry 地址已按主网部署报告填写。
在 `.env` 配置 `STOVE_MAINNET_TOKENS_API_URL=https://proto.stove.finance/api/v1/chains/56/tokens?token_type=share`，
执行 `make stove-assets STOVE_ASSETS_CONFIG=deploy/stove-assets-bsc-mainnet.json`，自动获取并增量登记
18 位 ShareToken。列表 API 无需 Stove 凭证；注册交易由当前 Registry admin 签名。

移除时人工审阅并填写独立的 `deploy/stove-assets-unregister.json`，执行 `make stove-assets-unregister`；
该入口不获取 API。仍保留在注册清单中的地址，下次自动注册会重新加入；仍由 API 返回的地址也会再次追加。
完整校验、失败恢复及独立配置参数见 [AssetRegistry 管理说明](deploy/ASSET_REGISTRY.md)。

`CookStoveGateway` 与 Cook Core 合约没有业务关联，仅放在同一仓库并共用构建、ABI 和部署入口。
它直接调用固定 Stove Router，既不读取 Cook Registry，也不调用 Core/Factory，不自动注册任何股票资产。
要一并部署，在同一 YAML 的 `stoveGateway` 中填写经核验的 `router`、该链默认结算币 `initialAssetToken`、`owner` 并设置
`enabled: true`，然后执行 `make deploy-core`；当前 BSC Testnet 配置已开启，关闭或省略此项时保留原有部署范围。
部署不需要 Stove API 凭证或生产准入证据；部署器仍核对网络、合约代码、参数绑定和初始权限。
BSC 主网 Gateway 部署完成后，业务开放前须通过[七项真实协议验收](docs/deployment/stove-verification.md)。
验收配置独立保存在 `deploy/stove-verification.yaml`，填写真实证据后运行 `make stove-verify`；该命令只读核对已部署地址、部署交易和当前链上状态，不发送交易，也不需要部署私钥。
Gateway 构造时放行默认币；配置可选的 `stoveGateway.additionalAssetToken` 后，部署器再调用 `setAssetSupported(token, true)` 放行第二个结算币（当前 BSC Testnet 配置为 USDC），完成后交给配置的 owner。`make fork-test` 复用同一流程并核对第二币已放行；管理员后续仍可增删白名单，移除后双向交易均禁止。
Gateway 放行不代表 Stove 支持该币，实际结算仍遵循 Stove 每链默认资产限制。
Gateway ABI 为 `abi/CookStoveGateway.json`；[subgraph](subgraph/README.md) 可选择独立索引其事件和白名单变更。

Gateway 的独立真实协议演练只需在 `.env` 填写 `BSC_TESTNET_RPC_URL`，然后执行：

```bash
make stove-fork-test-all
```

它按 `deploy/stove-fork.yaml` 的 `quoteApi.testTickers` 顺序验证 TSLA、TSLAs，每个标的分别获取买卖报价，
在独立 localhost Anvil fork 中部署 Gateway 并执行交易，核对余额、退款、重放及移除结算资产后的双向禁止。
只构建一次并核对各轮字节码相同，任一失败则命令失败；不部署 Core、不向公共网络广播，也不需要生产私钥。
单独调试可运行 `make stove-fork-test`（默认 TSLA）或 `make stove-fork-test STOVE_TICKER=TSLAs`。
QA 报价鉴权、可选 fixture、固定块和证据状态见[完整说明](docs/validation/stove-fork-test.md)。

在 BSC Testnet（chain ID 97）自部署 Cook 所需的 Uniswap V4：

```bash
# 在 .env 填写 BSC_TESTNET_RPC_URL 和 COOK_DEPLOYER_PRIVATE_KEY，部署者需持有测试 BNB。
make deploy-uni
```

参数在 `deploy/uniswap-v4.yaml`；脚本使用仓库锁定的官方源码，部署完整 Cook 功能需要的 V4 组件：

| 合约 | 用途 |
| --- | --- |
| PoolManager | 池、底层流动性、交易结算及 LP 手续费账本，owner 为部署者 |
| Permit2 | 外部 LP 对 PositionManager 的双层授权 |
| PositionDescriptor | LP NFT 的 JSON/SVG metadata |
| PositionManager | 外部 LP 的 NFT、加仓、减仓、费用领取、转让及退出 |
| StateView | 读取原始价格、tick、流动性和 fee growth |

`wrappedNative` 配置为 BSC Testnet 已有的 [WBNB](https://docs.pancakeswap.finance/welcome-to-pancakeswap/how-to-guides/v3-v2-migration/migration/masterchef-v2)，
脚本在部署前检查链上代码与 decimals；无需另发 WBNB。`nativeCurrencyLabel` 和 `unsubscribeGasLimit`
分别用于 NFT 展示和订阅取消回调的 gas 上限。Permit2 单独使用 solc 0.8.17；PositionManager、
PositionDescriptor 分别使用 30,000 和 1 次优化，所有产物在广播前检查 EIP-170 大小限制。
各组件的 `out/uniswap-v4*` / `cache/uniswap-v4*` 编译产物隔离，不改变 COOK 构建。

创建 Meme、交易、holder 分红、Creator/Dev/平台收入及回购由 Cook 合约实现；仍需执行 `make deploy-core`
并登记配对股票资产。Cook 买卖必须走 Core 的 `previewExactInput` / `exactInput`，授权 SwapExecutor；
外部 LP 才使用 ERC20 → Permit2 → PositionManager 授权。Universal Router 与原始 V4 Quoter 不支持
Cook 的交易 Hook，因此不部署，也不能作为 Cook 交易/报价入口。

部署记录写入 `deployments/uniswap-v4/bsc-testnet.json`，包含 chain ID、部署者、owner、
`contracts` 中每个合约的地址、实际链上 runtime hash、交易 hash 和区块，以及完整构造配置。
顶层 `poolManager` / `poolManagerRuntimeHash` 可直接供 Cook 部署配置使用。
重复运行会校验并复用记录；等待超时后重新运行会继续检查原交易。旧 schema 1 的单 PoolManager
记录会自动升级为 schema 2，复用已部署的 PoolManager，仅补齐外围合约。更换部署者、字节码或
外围构造配置需要指定新的输出文件。
RPC URL 和私钥不会写入部署记录。

当前 `deploy/config.yaml` 使用 BSC Testnet，Cook 配置的 `schemaVersion` 必须为 `2`。
将部署记录的 `poolManager` 和 `poolManagerRuntimeHash` 填入 `v4`，确认两个手续费收款地址及 BNB 发行费后执行：

```bash
make deploy-core
```

完整 fork 验收使用 `make fork-test`（可指定 `DEPLOY_CONFIG`），复用 `deployments/uniswap-v4/bsc-testnet.json`，需要部署配置指定的 RPC/私钥以及 `.env` 的 `STOVE_TOKENS_API_URL`、`STOVE_API_KEY`、`STOVE_API_SECRET`；固定块状态需持续可读，可独立填写 `BSC_TESTNET_FORK_RPC_URL`。默认只用部署钱包已有 USDT 买入 2 股 TSLAs，不请求 USDC 报价；Stove 测试网当前不支持 USDC。本地注资和股票数量见部署 YAML 的 `forkTest`。日志、既有 V4 清单快照、Cook/Gateway 部署、资产登记和真实买入及数值证据保存到 `deployments/fork-test/<UTC timestamp-pid>/`。步骤与产物见[完整说明](docs/validation/fork-test-guide.md)。本地 fork 结果与公网部署记录分开；公网交付在真实部署核验前保持 `not_deployed`。

BSC 主网的历史固定块回归使用 `make official-fork-test-archive`，需配置可读相应状态的 `BSC_ARCHIVE_RPC_URL`；该回归与 BSC Testnet 的最新块完整演练独立。
