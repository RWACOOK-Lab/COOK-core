# COOK YAML 核心部署器

生产级入口为 `deploy/config.yaml` 与 `script/deploy-core.mjs`。一份 YAML 只描述一条链，部署器不按
网络名猜测任何地址；chain ID、RPC 环境变量、V4 PoolManager/runtime hash 和合约初始化参数
均在当前 YAML 中显式声明。

Node 部署脚本要求 Node.js `20.18.1` 或更高版本。

## 1. 部署范围

核心部署器默认部署：

- `CookAssetRegistry`（部署者自动成为初始 admin）；
- CookCore 必需的链接库；
- `CookCreate2Factory` 和 `CookSequenceDeployer`；
- `CookSwapExecutor`；
- `CookCore`；
- `CookFactory`。

可选的 `stoveGateway.enabled: true` 会在上述流程结束后部署 `CookStoveGateway`。
Gateway 与 Core/Factory/Registry 没有业务关联，只共用部署入口；关闭或省略配置时保持原有行为。
它使用固定 Stove Router，构造时放行该链默认结算资产；可选配置 `additionalAssetToken`，部署后再放行第二币，最后将 owner 交给配置地址。之后由 owner 维护资产白名单。
它不自动注册股票，不绑定到 Cook 合约；白名单也不改变 Stove 每条链的结算限制。

它不部署 mockSPCX、Mock Registry 或其他测试资产。生产 `CookAssetRegistry` 是核心部署的一部分，
地址无需预先填写，部署完成后会写入最终报告并绑定到 `CookFactory`。

## 2. 配置

`deploy/config.yaml` 字段：

| 字段 | 含义 |
|---|---|
| `schemaVersion` | YAML 配置 schema，当前必须为 `2` |
| `chainId` | RPC 必须返回的 chain ID |
| `rpcUrlEnv` | RPC URL 所在的环境变量名 |
| `deployerPrivateKeyEnv` | 部署私钥的环境变量名 |
| `confirmations` | 每笔部署后等待的确认数 |
| `rpcTimeoutMs` | 单次 RPC HTTP 请求（含连接、TLS 和读取响应）的超时毫秒数，默认 `30000` |
| `output` | `deployments/` 下的最终 JSON 报告路径 |
| `v4.poolManager` | 目标链官方/已审批 V4 PoolManager |
| `v4.poolManagerRuntimeHash` | PoolManager 的预期 runtime code hash |
| `initialization.issuanceFeeRecipient` | Factory 初始发行费收款地址，非零 |
| `initialization.tradeFeeRecipient` | Factory 初始平台交易费收款地址，非零；允许与发行费地址相同 |
| `initialization.nativeIssuanceFee` | 以原生币单位表示的字符串，如 `"0.01"`；脚本精确换算为 wei |
| `stoveGateway.enabled` | 可选布尔值；当前仓库 BSC Testnet 配置已开启，会在同次流程末尾部署独立 Gateway；省略或设为 `false` 时只部署 Core |
| `stoveGateway.router` | 开启时必填，固定 Stove Router，须为非零且有代码的地址 |
| `stoveGateway.initialAssetToken` | 开启时必填，该链 Stove 默认结算资产；须为非零且有代码的地址，不能等于 Router，构造时只放行这一币 |
| `stoveGateway.additionalAssetToken` | 可选第二个结算币；省略或 `null` 时不添加。非零、有代码，不能等于 Router 或初始币；当前测试网填 USDC |
| `stoveGateway.owner` | 开启时必填，非零最终管理员，可与部署者不同。配置第二币时先由部署者完成初始化，再转交 owner |

要部署其他 EVM 链，修改或复制整份 YAML。目标链必须支持 COOK/V4 需要的 EVM 特性，且所有
V4 地址与 runtime hash 必须经过独立核验。

`releaseGate` 不属于部署配置。Gateway 的七项生产验收及证据路径放在独立的
`deploy/stove-verification.yaml`，部署完成后执行 `make stove-verify`，见 [生产验收](stove-verification.md)。

## 3. 环境变量

YAML 只保存环境变量名，不保存 RPC URL 或私钥。示例：

```dotenv
BSC_TESTNET_RPC_URL=https://...
BSC_RPC_URL=https://...
COOK_DEPLOYER_PRIVATE_KEY=0x...
```

部署合约不需要 Stove API Key/Secret 或 caller 白名单。生产报价和交易所需的 Stove 准入在部署后的业务验收阶段完成。

`make fork-test` 复用 `COOK_DEPLOYER_PRIVATE_KEY`，仅向 localhost 签名；运行器只在本地为部署者提供测试 BNB。

部署与资产登记的 Node 脚本支持 `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY`，也支持小写名称；
同时配置时小写优先。本地代理示例（端口替换成代理软件实际端口）：

```dotenv
HTTPS_PROXY=http://127.0.0.1:7890
HTTP_PROXY=http://127.0.0.1:7890
NO_PROXY=localhost,127.0.0.1
```

代理变量可由终端继承或放入 `.env`；不配置时直连。RPC 必须使用直接的 HTTP(S) 端点，
重定向会被拒绝。遇到 `TIMEOUT` / `ETIMEDOUT` 时先检查 RPC 和代理连通性，
不要通过写死网络信息跳过 chain ID 校验。`rpcTimeoutMs` 限制每次请求，
不限制等待交易确认的总时间，不会因超时自动重发交易。

## 4. 使用

```bash
make deploy-core
```

指定其他 YAML：

```bash
make deploy-core DEPLOY_CONFIG=deploy/another-config.yaml
```

在调用前必须替换 YAML 中的两个收款占位地址。配置 schema 2 不接受旧单地址字段；两个地址分别校验，不要求相同。

## 5. 部署与恢复机制

底层引擎 `tools/deploy-cook.mjs` 负责：

1. 核对 chain ID 和 PoolManager runtime hash；
2. 部署 `CookAssetRegistry`，并确认 admin 是部署者；
3. 递归部署并链接所有外部库；
4. 部署 `CookCreate2Factory`；
5. 挖掘 salt，使 SequenceDeployer 的第二个 CREATE 子地址具有 Hook 权限 `0x2fcc`；
6. 按 Executor → Core → Factory 部署；
7. 核对所有 immutable 绑定、Registry、发行费以及 Factory 的两个当前收款地址；Core 构造不再接收收款地址；
8. 如启用 Gateway，核对 Router/资产代码、部署地址及 nonce，独立部署并校验绑定及初始权限；
9. 每笔确认后原子写入可恢复 checkpoint；Gateway 广播前先保存交易身份，避免响应丢失后重复部署。

这些部署分多笔交易执行。Gateway 失败不会回滚已确认的 Core 部署；修复配置或 RPC 问题后复用 checkpoint 继续。
Gateway 交易 pending 或 RPC 超时时，先查询 checkpoint 中的交易哈希；重跑只等待原交易，不重复广播。
若进程在保存身份后、节点接收前中断，或节点明确拒绝广播，需人工核对原哈希与账户 nonce 后恢复；重跑不会自动创建另一笔 Gateway 交易。

checkpoint 位于：

```text
<output-directory>/.checkpoints/<output-filename>.json
```

checkpoint 使用当前 schema 3，更早 schema 的 checkpoint 和报告不能用于恢复新版。配置指纹、init code、确定性地址或链上 runtime 不匹配时，恢复会拒绝继续。

已完成且配置完全匹配的 schema 3 Core checkpoint 可以追加 Gateway，原 Core 地址保持不变。
一旦 checkpoint 包含 Gateway，不能通过更改其 Router、初始资产、第二资产或最终 owner 来覆盖部署；需要新部署时使用新输出路径。
未发布的旧 `assetToken` / `assetTokens` 配置字段不再接受，统一使用 `initialAssetToken`，不提供旧 ABI 兼容分支。
有第二币时，实际构造 owner 暂为部署者；脚本在 `setAssetSupported(additionalAssetToken, true)` 确认后，才将 ownership 转交配置 owner。每个管理步骤先保存交易身份再广播，可从中断恢复；全部完成后 Gateway 才标记 confirmed。没有第二币时保持原构造 owner 流程。独立生产验收材料不属于部署身份，不影响部署或恢复。已确认的 Gateway 允许合法转移 owner、暂停或变更白名单；
重跑读取当前状态，不恢复或覆盖白名单；即使初始资产已被移除，也不重新部署。

## 6. 最终报告

最终报告位于：

```text
<config.output>
```

报告 `schemaVersion` 为 `3`，消费者只接受该版本。发行费在广播前验证为 uint256 范围内的非负金额。报告不包含交易 hash、raw transaction、receipt、链接库明细或辅助部署合约明细。它只保留：

- chain ID、部署者、开始/完成时间与区块；
- PoolManager、两个初始收款人、可读费用、wei 费用和确认数；
- AssetRegistry（含当前 admin）、Executor、Core、Factory 的地址和部署区块；
- chain ID、PoolManager runtime、Registry admin、immutable 和 Hook 权限验证结果。

启用 Gateway 时，报告仍为 schema 3，额外包含 `contracts.stoveGateway`（地址、部署区块、Router、
初始资产 `initialAssetToken`、其当前支持状态 `initialAssetSupported`、实际构造 owner `constructorOwner`、可选第二资产 `additionalAssetToken` / 当前支持状态 `additionalAssetSupported`、当前 owner 和 paused）、
`configuration.stoveGateway` 及 `verification.stoveGatewayBindingsMatched`。报告不枚举当前全部白名单；
上述两个配置资产地址保持部署配置值，当前支持状态在重跑时读取；完整当前资产列表通过 `AssetSupportUpdated` 历史或独立 subgraph 查询。
未启用时不输出这些可选字段。绑定验证仅证明配置与链上值一致，不能代替真实 Stove 申赎和准入验收。

`assetRegistryAdminVerified` 表示当前管理员已验证：首次或未完成部署要求 admin 为部署者，完整部署恢复允许合法转让后的非零 admin。报告 `deployer` 和两个初始收款人保持初始化值，`contracts.assetRegistry.admin` 和 `currentFeeRecipients` 保存当前值。

## 7. 完整 Fork 演练

```bash
make fork-test
```

运行器读取 `DEPLOY_CONFIG`（默认 `deploy/config.yaml`），从 BSC Testnet（chain ID 97）的最新块建立 localhost Anvil fork，校验并复用既有 V4 清单，不重新部署 V4。随后使用同一生产部署器部署真实 `CookAssetRegistry`、链接库、Executor/Core/Factory 和启用的 Gateway，保留配置中的发行费、收款地址及合约绑定；不部署 mockSPCX 或 Mock Registry。

完整入口需要配置指定的部署私钥、`STOVE_TOKENS_API_URL`、`STOVE_API_KEY`、`STOVE_API_SECRET`，以及能持续读取固定源块状态的 RPC。上游优先使用 `forkTest.rpcUrlEnv` 指定的变量，其次为非空 `BSC_TESTNET_FORK_RPC_URL`，最后使用生产 `rpcUrlEnv`。Anvil 仅注入本地 BNB；默认用部署钱包在源块已有的 USDT 买入 2 股 TSLAs，累计上限 3 股，不请求 USDC 报价，也不自动发放 USDT。Gateway 的可选 USDC 白名单仍保留，但不代表 Stove 测试网支持 USDC 成交。

完成资产登记并通过 Gateway 取得真实股票后，执行双市场、买卖、Holder、LP、Creator/Dev/平台、收款换址和回购，使用独立整数模型验证。所有链上写交易只发送 localhost，不能作为公网部署确认，也不代替部署恢复及输入边界的专项回归。完整启动协议、证据与签名边界见 [fork-test 说明](../validation/fork-test-guide.md)。

`make fork-test` 的 Stove 范围是买入用于 Cook 的股票；双向申赎、重放及移除结算资产后的拒绝仍由独立 Gateway 演练验证。Gateway 的本地合约测试在
`test/gateway/`，可运行 `forge test --match-path 'test/gateway/*.t.sol'`。独立演练使用：

```bash
make stove-fork-test
```

该入口读取 `deploy/stove-fork.yaml` 和 `.env` 中的 `BSC_TESTNET_RPC_URL`，只在 BSC Testnet 的
localhost fork 部署 Gateway，自动获取真实双向签名报价并验证申赎、退款、重放和失败回滚，不部署 Core。
它不使用 `DEPLOY_CONFIG` 或生产部署私钥；可另选 `STOVE_FORK_CONFIG` 和 `STOVE_FIXTURE`。
参数、报价鉴权和证据状态见 [Gateway fork 说明](../validation/stove-fork-test.md)；主网业务开放仍需下述独立验收。

## 8. BSC 发布边界

BSC 部署前仍必须完成 D01、D06、R01 和 R02。必须把 YAML 中两个初始收款地址和费用替换为正式值，
重新核对 BSC V4 地址/runtime hash，并先在固定 BSC fork 上演练最终字节码。部署后按
`deploy/ASSET_REGISTRY.md` 登记经过核验的 Stove 股票 Token。

如果同时部署独立 Gateway，部署后、业务开放前还必须完成 [Gateway 生产验收](stove-verification.md)，
并用 `make stove-verify` 独立核对证据。部署命令不读取 `releaseGate` 或调用 Stove 报价 API。Cook Registry
登记与 Gateway 的 Stove 主网准入是两项独立工作，任一项完成都不能替代另一项。
