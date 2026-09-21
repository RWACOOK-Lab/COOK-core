# COOK YAML 核心部署器

生产级入口为 `deploy/config.yaml` 与 `script/deploy-core.mjs`。一份 YAML 只描述一条链，部署器不按
网络名猜测任何地址；chain ID、RPC 环境变量、V4 PoolManager/runtime hash 和合约初始化参数
均在当前 YAML 中显式声明。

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
| `schemaVersion` | YAML 配置 schema |
| `chainId` | RPC 必须返回的 chain ID |
| `rpcUrlEnv` | RPC URL 所在的环境变量名 |
| `deployerPrivateKeyEnv` | 部署私钥的环境变量名 |
| `confirmations` | 每笔部署后等待的确认数 |
| `output` | `deployments/` 下的最终 JSON 报告路径 |
| `v4.poolManager` | 目标链官方/已审批 V4 PoolManager |
| `v4.poolManagerRuntimeHash` | PoolManager 的预期 runtime code hash |
| `initialization.platformBeneficiary` | Core/Factory 固定平台受益地址 |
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

## 4. 使用

```bash
make deploy-core
```

指定其他 YAML：

```bash
make deploy-core DEPLOY_CONFIG=deploy/another-config.yaml
```

在调用前必须替换 YAML 中的平台占位地址，并完成该网络的安全审批与参数冻结。

## 5. 部署与恢复机制

底层引擎 `tools/deploy-cook.mjs` 负责：

1. 核对 chain ID 和 PoolManager runtime hash；
2. 部署 `CookAssetRegistry`，并确认 admin 是部署者；
3. 递归部署并链接所有外部库；
4. 部署 `CookCreate2Factory`；
5. 挖掘 salt，使 SequenceDeployer 的第二个 CREATE 子地址具有 Hook 权限 `0x2fcc`；
6. 按 Executor → Core → Factory 部署；
7. 核对所有 immutable 绑定、Registry、发行费和受益人；
8. 每笔确认后原子写入可恢复 checkpoint。

checkpoint 位于：

```text
<output-directory>/.checkpoints/<output-filename>.json
```

配置指纹、init code、确定性地址或链上 runtime 不匹配时，恢复会拒绝继续。

## 6. 最终报告

最终报告位于：

```text
<config.output>
```

报告不包含交易 hash、raw transaction、receipt、链接库明细或辅助部署合约明细。它只保留：

- chain ID、部署者、开始/完成时间与区块；
- PoolManager、平台受益人、可读费用、wei 费用和确认数；
- AssetRegistry（含 admin）、Executor、Core、Factory 的地址和部署区块；
- chain ID、PoolManager runtime、Registry admin、immutable 和 Hook 权限验证结果。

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
6. 确认所有核心地址存在 runtime code，且最终报告没有交易记录。

## 8. BSC 发布边界

BSC 部署前仍必须完成 D01、D06、R01 和 R02。必须把 YAML 中占位的平台地址和费用替换为审批值，
重新核对 BSC V4 地址/runtime hash，并先在固定 BSC fork 上演练最终字节码。部署后按
`deploy/ASSET_REGISTRY.md` 登记经过核验的 Stove 股票 Token。
