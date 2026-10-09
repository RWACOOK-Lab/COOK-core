# COOK YAML 核心部署器

生产级入口为 `deploy/config.yaml` 与 `script/deploy-core.mjs`。一份 YAML 只描述一条链，部署器不按
网络名猜测任何地址；chain ID、RPC 环境变量、V4 PoolManager/runtime hash 和合约初始化参数
均在当前 YAML 中显式声明。

Node 部署脚本要求 Node.js `20.18.1` 或更高版本。

## 1. 部署范围

核心部署器只部署：

- `CookAssetRegistry`（部署者自动成为初始 admin）；
- CookCore 必需的链接库；
- `CookCreate2Factory` 和 `CookSequenceDeployer`；
- `CookSwapExecutor`；
- `CookCore`；
- `CookFactory`。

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

要部署其他 EVM 链，修改或复制整份 YAML。目标链必须支持 COOK/V4 需要的 EVM 特性，且所有
V4 地址与 runtime hash 必须经过独立核验。

## 3. 环境变量

YAML 只保存环境变量名，不保存 RPC URL 或私钥。示例：

```dotenv
SEPOLIA_RPC_URL=https://...
BSC_RPC_URL=https://...
COOK_DEPLOYER_PRIVATE_KEY=0x...
```

T02 fork 另使用 `SEPOLIA_DEPLOYER_PRIVATE_KEY`，不与核心部署私钥混用。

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
8. 每笔确认后原子写入可恢复 checkpoint。

checkpoint 位于：

```text
<output-directory>/.checkpoints/<output-filename>.json
```

checkpoint 使用当前 schema 3，旧 checkpoint 和报告不能用于恢复新版。配置指纹、init code、确定性地址或链上 runtime 不匹配时，恢复会拒绝继续。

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

`assetRegistryAdminVerified` 表示当前管理员已验证：首次或未完成部署要求 admin 为部署者，完整部署恢复允许合法转让后的非零 admin。报告 `deployer` 和两个初始收款人保持初始化值，`contracts.assetRegistry.admin` 和 `currentFeeRecipients` 保存当前值。

## 7. Sepolia Fork 测试

```bash
make deploy-core-fork-test
```

测试器会：

1. 从启动时最新 Sepolia 区块创建 localhost Anvil fork；
2. 生成临时 YAML，调用同一 `deploy-core.mjs`；
3. 确认生产 `CookAssetRegistry` 随核心系统部署，初始 admin 是部署者；
4. 验证批量注册/移除及重复跳过逻辑；
5. 确认核心部署器没有部署任何 mockSPCX；
6. 确认所有核心地址存在 runtime code，且 schema 3 最终报告没有交易记录；
7. 通过本地可控角色实际分别换址，验证旧地址失权与新地址接管；
8. 实际转让 Registry admin，再次调用部署器，确认系统地址、部署区块、初始化配置和交易数保持不变，当前角色更新且恢复不广播新交易。相同地址、零地址、金额越界和旧 schema 的边界由 `make deploy-test` 及合约回归覆盖。

## 8. BSC 发布边界

BSC 部署前仍必须完成 D01、D06、R01 和 R02。必须把 YAML 中两个初始收款地址和费用替换为正式值，
重新核对 BSC V4 地址/runtime hash，并先在固定 BSC fork 上演练最终字节码。部署后按
`deploy/ASSET_REGISTRY.md` 登记经过核验的 Stove 股票 Token。
