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

## 4. 自动获取与增量注册配置

先在 `.env` 填写完整的 Stove share Token 查询 URL、对应链的 RPC 和 Registry admin 私钥。
URL 随环境切换，不在 JSON 中保存：

```dotenv
STOVE_TOKENS_API_URL="https://api-qa.proto.stove.finance/api/v1/chains/97/tokens?token_type=share"
BSC_TESTNET_RPC_URL=...
COOK_DEPLOYER_PRIVATE_KEY=...
```

编辑 `deploy/stove-assets.json`，将 `assetRegistry` 替换为核心部署报告中的真实地址：

```json
{
  "schemaVersion": 1,
  "chainId": 97,
  "rpcUrlEnv": "BSC_TESTNET_RPC_URL",
  "rpcTimeoutMs": 30000,
  "adminPrivateKeyEnv": "COOK_DEPLOYER_PRIVATE_KEY",
  "assetRegistry": "0x部署报告中的Registry地址",
  "operation": "register",
  "tokensApiUrlEnv": "STOVE_TOKENS_API_URL",
  "tokensApiTimeoutMs": 15000,
  "tokensApiMaxAttempts": 3,
  "confirmations": 2,
  "batchSize": 100,
  "assets": []
}
```

字段说明：

| 字段 | 含义 |
|---|---|
| `chainId` | RPC 返回值必须与其一致，防止操作错链 |
| `rpcUrlEnv` | `.env` 中保存 RPC URL 的变量名 |
| `rpcTimeoutMs` | 单次 RPC HTTP 请求超时，单位毫秒 |
| `adminPrivateKeyEnv` | `.env` 中保存当前 admin 私钥的变量名 |
| `assetRegistry` | 核心部署报告输出的 Registry 地址 |
| `operation` | 注册配置固定为 `register` |
| `tokensApiUrlEnv` | `.env` 中保存完整 share Token 查询 URL 的变量名 |
| `tokensApiTimeoutMs` | 单次 API 请求超时，单位毫秒 |
| `tokensApiMaxAttempts` | GET 请求最大尝试次数；只对网络错误、429 和 5xx 有限退避重试 |
| `confirmations` | 每批交易等待的确认数 |
| `batchSize` | 单笔交易包含的地址数，允许 1–500 |
| `assets` | 累积的 18 位精度 Stove 股票 Token 地址，自动追加并保留旧地址 |

JSON 不保存 API URL、RPC URL 或私钥，只保存环境变量名。主网需要同步调整 URL、chain ID、
RPC 变量名和 Registry 地址，不能仅替换查询 URL。

### BSC 主网

主网使用独立的 `deploy/stove-assets-bsc-mainnet.json`，不复用测试网资产清单。当前 Registry
`0xf28c50637b5EBe2F8Da5b5a4495f48AB339A6184` 来自已完成的
`deployments/bsc-mainnet/deployment.json`（chain ID 56）。重新部署 Core 后须更新该地址。

在 `.env` 增加以下变量，保留已有 `BSC_RPC_URL` 和当前 Registry admin 的私钥：

```dotenv
STOVE_MAINNET_TOKENS_API_URL="https://proto.stove.finance/api/v1/chains/56/tokens?token_type=share"
```

生产域名见 [Stove Public API](https://docs.proto.stove.finance/developer/public/overview.html)，
[股票列表接口](https://docs.proto.stove.finance/developer/public/chain-tokens.html)是无需 API Key/Secret
的公开接口。不带分页参数时返回完整列表；注册只使用链上精度复核通过的 18 位 ShareToken。

在项目根目录执行（会广播主网注册交易并消耗 BNB）：

```bash
make stove-assets STOVE_ASSETS_CONFIG=deploy/stove-assets-bsc-mainnet.json
```

新配置从 `assets: []` 开始，脚本在预检后自动追加正式资产，再分批注册并回读验证。后续保留该
累计列表，重跑会跳过已登记资产，不会自动移除旧资产。该操作只维护 Cook Registry，与 Gateway
结算币白名单及 Stove caller 准入分开。若 admin 已转交其他 EOA，更新 `adminPrivateKeyEnv`；
多签 admin 需要通过多签发起 `registerAssets`，不能使用旧部署钱包代签。

## 5. 自动注册与人工移除

执行：

```bash
make stove-assets
```

注册脚本按以下顺序执行：

1. 获取完整 share 列表，检查响应结构、链 ID、条目数量及地址，只选择 `decimals === 18` 的条目，提取 `token_address`，不使用 `underlying_token`。
2. 检查 RPC 链 ID、Registry 合约和当前 admin；核验候选 Token 的链上 code 与实际 `decimals() == 18`。
3. 按地址去重，将新地址追加到现有 `assets` 末尾，保留既有顺序和地址，通过原子替换写回 JSON。
4. 重新读取已落盘 JSON，再查询 Registry 状态，跳过已登记地址，按 `batchSize` 分批注册；写后回读固定到该批交易所在区块，核对该次交易的状态。

输出分别统计接口候选数量、JSON 原有数量、本次追加数量和最终数量，以及链上已登记跳过数量、
实际登记数量。例如 JSON 原有 33 个地址、接口新增 2 个合格地址，写回后为 35 个，本次追加为 2。
接口不再返回的旧地址会保留，脚本不自动移除任何资产。

API 失败、空列表、结构/总数异常、链 ID 不符、地址无效，或候选 Token 链上没有 code、精度不为 18 时，
脚本中止，不改 JSON、不发交易。链上注册发生错误时返回失败；已经写入的完整 JSON 保留，已成功的批次
也保留，修复原因后重跑即可跳过已完成地址。不自动重试发送交易，不自动回退地址清单。

同一注册 JSON 同时只允许一个同步任务运行，另一次调用会被 `<配置路径>.lock` 拒绝，防止并发追加覆盖。
锁中仅保存 PID 和启动时间，正常完成、抛错、Ctrl-C（SIGINT）或 SIGTERM 退出时会清理；SIGKILL 等无法处理的终止仍可能留下锁，先确认该 PID 已退出再删除遗留锁。
中断前已提交的交易可能继续入块，应先核对终端记录的交易 hash，再运行注册脚本；不要仅凭进程中断判断交易未发送。
日志中的 `addedCount` 是本次 JSON 新增地址数，链上 `changed` 则取自 Registry 的批次事件，二者分别统计。

指定另一份注册 JSON：

```bash
make stove-assets STOVE_ASSETS_CONFIG=deploy/bsc-stove-assets.json
```

移除使用独立的 `deploy/stove-assets-unregister.json`，由管理员人工审阅并填写 `assets`，
设置对应链、Registry 和 admin key 变量名：

```json
{
  "schemaVersion": 1,
  "chainId": 97,
  "rpcUrlEnv": "BSC_TESTNET_RPC_URL",
  "adminPrivateKeyEnv": "COOK_DEPLOYER_PRIVATE_KEY",
  "assetRegistry": "0x部署报告中的Registry地址",
  "operation": "unregister",
  "confirmations": 2,
  "batchSize": 100,
  "assets": ["0x人工确认需要移除的股票Token地址"]
}
```

然后执行独立入口：

```bash
make stove-assets-unregister
```

该命令不请求 Stove API、不自动填写移除清单，仅对人工清单执行移除，已不存在的地址跳过。
为允许清理失效 Token，移除不要求 Token 合约仍存在或仍为 18 位精度。两份配置不能互用；注册入口只接受
`register`，移除入口只接受 `unregister`。

指定另一份移除 JSON：

```bash
make stove-assets-unregister STOVE_ASSETS_UNREGISTER_CONFIG=deploy/bsc-stove-assets-unregister.json
```

人工移除的地址如果仍保留在注册 JSON 的 `assets` 中，下次 `make stove-assets` 会重新注册；如果仍由
Stove API 返回，即使手工从注册 JSON 删除，也会再次追加。当前没有自动封禁名单，应在人工移除后确认
是否适合继续执行全量同步注册。

两个入口都检查 chain ID、Registry runtime code、签名地址是否为当前 admin，统计输入重复项和已处于
目标状态的地址，并在每批完成后重新读取链上状态验证结果。输出不会打印 API URL、RPC URL 或私钥。

## 6. 更换 Admin

Registry admin 可直接调用：

```solidity
transferAdmin(address newAdmin)
```

更换后需要同步修改注册、移除两份 JSON 的 `adminPrivateKeyEnv`。例如新 admin 使用：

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

## 8. 自动同步验证记录

2026-10-15 20:52（Asia/Shanghai），在 BSC Testnet 源区块 `136937225` 的自建 Anvil fork 上，
使用真实 Stove QA share 列表和本地部署的 `CookAssetRegistry` 完成验证：

- 接口的 33 个候选地址均通过链上 code、18 位精度校验；临时注册 JSON 追加 33 个地址，实际注册 33 个。
- 原样再次运行，JSON 追加 0 个、链上新增 0 个，跳过已登记的 33 个地址，没有发送新交易。
- 独立人工清单移除 1 个地址，重复移除新增变更 0 个；移除入口未提供 API URL，未请求接口。
- 所有写交易均仅发送该 localhost fork，退出后节点已清理，未向公共网络发送交易。

证据保存在 `deployments/stove-assets-sync-test/1792068754265-056cfbb9-4bda-46cd-8d4c-55960f69e8fc/evidence.json`；
同目录的注册/移除 JSON 仅对应这次本地演练，不能作为公网部署地址使用。
`npm run test:deploy` 的 67 项 Node 回归通过，其中同步注册的 6 项测试还覆盖筛选去重、追加保留、
先落盘再发交易、错误预检、接口有限重试、同配置并发锁，以及部分批次失败后保留 JSON、重跑只补未完成地址。

复查后修复了错误响应流清理异常绕过重试的问题，去除注册时的重复 Token 预检，写后回读固定到 receipt 区块，
并补齐 CLI 的 SIGINT/SIGTERM 清锁。最终 68 项 Node 测试通过，同步注册定向 7 项还验证了断流重试、
单次预检调用次数、确认区块回读和真实 CLI 中断行为。
最终真实 API fork 在源区块 `136938304` 再次验证：33 个地址全部注册，原样重跑零新增交易，人工移除与幂等重跑通过；
证据为 `deployments/stove-assets-sync-test/1792069240297-review-af5f9ae2-64ab-44f0-bd10-7a77e8bc9593/evidence.json`。
