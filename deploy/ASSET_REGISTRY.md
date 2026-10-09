# COOK AssetRegistry 部署与管理说明

## 1. 当前方案

Stove 股票 Token 按普通 ERC-20 处理，不要求 Stove 实现 COOK 的 Registry 接口。COOK 自己部署
`CookAssetRegistry`，把允许作为配对资产的 Stove 股票 Token 地址加入白名单。

`CookFactory` 创建市场时只执行以下只读检查：

```solidity
IAssetRegistry(assetRegistry).isRegistered(pairedAsset)
```

返回 `false` 时，市场创建以 `InvalidPairedAsset()` 回滚。

## 2. 部署和权限

执行 `make deploy-core` 时，部署器会依次完成：

1. 部署 `CookAssetRegistry`；
2. 将部署交易的 `msg.sender` 自动设为初始 `admin`；
3. 部署 COOK 所需链接库和辅助部署合约；
4. 部署 `CookSwapExecutor`、`CookCore` 和 `CookFactory`；
5. 把新 Registry 地址写入 `CookFactory` immutable；
6. 在 schema 3 精简部署报告的 `contracts.assetRegistry` 中输出地址、admin 和部署区块。

因此 `deploy/config.yaml` 不再填写 `assetRegistry` 地址。Registry 与核心系统由同一个流程部署，
不会误用其他链或旧版本的 Registry。

Registry 的 admin 权限与 Factory 的发行费/交易费收款权限相互独立。手续费收款地址换址不会改变 Registry admin，admin 转让也不会修改手续费地址。完整部署之后合法转让 admin 不影响部署恢复；报告 `contracts.assetRegistry.admin` 刷新为当前值，`assetRegistryAdminVerified` 为 true。首次或未完成部署仍要求 admin 为部署账户。

Registry 的写权限规则：

- 部署者是初始 `admin`；
- 只有当前 `admin` 能批量注册或移除资产；
- 当前 `admin` 可调用 `transferAdmin(newAdmin)` 更换管理员；
- 新 admin 生效后，旧 admin 立即失去写权限；
- `newAdmin` 不能是零地址；
- 所有人都可以读取 `admin()` 和 `isRegistered(asset)`。

生产环境建议部署和初始化完成后，将 admin 转给平台多签。`transferAdmin` 是单步操作，执行前必须
逐字核对目标地址；填错地址无法由旧 admin 恢复。

## 3. 合约的批量与防重复逻辑

批量注册：

```solidity
registerAssets(address[] assets)
```

- 未注册地址会被登记并触发 `AssetRegistered`；
- 已注册地址直接跳过，不回滚；
- 同一批次内的重复地址也会跳过；
- 返回 `added` 和 `skipped` 数量；
- 发现零地址时整笔交易回滚。

批量移除：

```solidity
unregisterAssets(address[] assets)
```

- 已注册地址会被移除并触发 `AssetUnregistered`；
- 本来就不存在的地址直接跳过，不回滚；
- 同一批次内的重复移除也会跳过；
- 返回 `removed` 和 `skipped` 数量；
- 发现零地址时整笔交易回滚。

因此同一份批次可以安全重放。脚本还会先读取链上状态，减少不必要的 gas；合约自身仍保留防重复
逻辑，用于处理并发、脚本错误和其他调用方。

移除只影响之后能否使用该配对资产创建新市场，不会删除已经创建的 COOK 市场。

## 4. 批量管理配置

编辑 `deploy/stove-assets.json`：

```json
{
  "schemaVersion": 1,
  "chainId": 11155111,
  "rpcUrlEnv": "SEPOLIA_RPC_URL",
  "adminPrivateKeyEnv": "COOK_DEPLOYER_PRIVATE_KEY",
  "assetRegistry": "0x部署报告中的Registry地址",
  "operation": "register",
  "confirmations": 2,
  "batchSize": 100,
  "assets": [
    "0xStoveStockToken1",
    "0xStoveStockToken2"
  ]
}
```

字段说明：

| 字段 | 含义 |
|---|---|
| `chainId` | RPC 返回值必须与其一致，防止操作错链 |
| `rpcUrlEnv` | `.env` 中保存 RPC URL 的变量名 |
| `adminPrivateKeyEnv` | `.env` 中保存当前 admin 私钥的变量名 |
| `assetRegistry` | 核心部署报告输出的 Registry 地址 |
| `operation` | `register` 批量添加；`unregister` 批量移除 |
| `confirmations` | 每批交易等待的确认数 |
| `batchSize` | 单笔交易包含的地址数，允许 1–500 |
| `assets` | 本次需要处理的 Stove 股票 Token 地址 |

JSON 不保存 RPC URL 或私钥，只保存环境变量名。

## 5. 一键注册或移除

配置 `operation: "register"` 后执行：

```bash
make stove-assets
```

批量移除时，把同一 JSON 改为：

```json
"operation": "unregister"
```

然后执行同一个命令：

```bash
make stove-assets
```

指定另一份 JSON：

```bash
make stove-assets STOVE_ASSETS_CONFIG=deploy/bsc-stove-assets.json
```

脚本会检查 chain ID、Registry runtime code、签名地址是否为当前 admin，统计输入重复项和已经处于
目标状态的地址，按 `batchSize` 分批操作，并在每批完成后重新读取链上状态验证结果。输出不会打印
RPC URL 或私钥。

## 6. 更换 Admin

Registry admin 可直接调用：

```solidity
transferAdmin(address newAdmin)
```

更换后需要同步修改 `deploy/stove-assets.json` 的 `adminPrivateKeyEnv`。例如新 admin 使用：

```dotenv
COOK_REGISTRY_ADMIN_PRIVATE_KEY=0x...
```

则 JSON 改为：

```json
"adminPrivateKeyEnv": "COOK_REGISTRY_ADMIN_PRIVATE_KEY"
```

如果新 admin 是多签，不能直接把多签私钥写进 `.env`。应由脚本生成/模拟 calldata 或在多签界面
调用 `registerAssets`、`unregisterAssets`，并由多签完成审批和广播。

## 7. 上线前检查

1. 从正式部署报告复制 Registry 地址，不手工猜测地址。
2. 核对 chain ID、Registry 地址和当前 `admin()`。
3. 从 Stove 官方渠道取得并二次核对每个股票 Token 地址。
4. 先用小批次登记并检查事件和链上返回值。
5. 再批量登记剩余地址，保存终端输出与多签记录。
6. 抽查合法 Token 返回 `true`，普通 ERC-20/仿冒 Token 返回 `false`。
7. 需要下架时使用 `unregister`，并确认它只阻止新市场创建。
8. Registry admin 转给多签后，确认旧部署者调用批量入口会回滚。

测试使用的 `MockAssetRegistry` 仍只属于 T02/本地测试，不会由正式核心部署流程部署。
