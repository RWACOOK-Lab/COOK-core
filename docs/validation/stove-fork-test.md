# Stove Gateway BSC Testnet fork

使用 `make stove-fork-test-all` 验证 Gateway 对接真实 Stove 测试网 Router 的 TSLA、TSLAs mint/redeem。
整个流程只向自己启动的 localhost Anvil 发交易，不部署 Cook Core/Factory/Registry，不读取生产私钥。
上游 RPC 提供固定块链上状态，Stove QA API 提供签名报价；测试用户和部署钱包临时生成。

## 启动

安装仓库现有 Foundry、Node 与依赖，在 `.env` 中填写 `BSC_TESTNET_RPC_URL` 后执行：

```bash
make stove-fork-test-all
```

默认无需 fixture，也不需要 `COOK_DEPLOYER_PRIVATE_KEY`。配置在 `deploy/stove-fork.yaml`，
由独立入口 `script/stove-fork-lifecycle.mjs` 读取，与生产部署的 `DEPLOY_CONFIG` 无关。
`initialAssetToken` 仅配置该链 Stove 当前支持的默认结算币；BSC Testnet 使用 USDT，构造时不会同时放行 USDC。
白名单由 Gateway owner 增删，放行其他币不会改变 Stove 每链唯一默认结算资产的限制。

```bash
make stove-fork-test STOVE_FORK_CONFIG=deploy/stove-fork.yaml
make stove-fork-test STOVE_TICKER=TSLAs
make stove-fork-test STOVE_FIXTURE=fixtures/stove-testnet.json
```

`make stove-fork-test` 仅测试 `quoteApi.ticker`（默认 TSLA），`STOVE_TICKER` 可临时指定一个标的。
`make stove-fork-test-all` 按 `quoteApi.testTickers: [TSLA, TSLAs]` 顺序测试，每轮使用独立 fork、钱包与报价；
只在首轮构建，并要求各轮使用同一 Gateway creation bytecode hash。任一标的失败则汇总失败、非零退出。
`--all`、`--ticker`、`--fixture` 互斥，避免误把单标的 fixture 或覆盖参数当成全部验收。

默认使用官方列出的 BSC Testnet（chain ID 97）地址：

| 合约 | 地址 |
| --- | --- |
| StoveRouter | `0xD1fCC25B80Ec3d7f00ab948c1fFF0Ba75994ac0e` |
| USDT | `0x09671802Cc9Bbf6402f2e7a07b220Aa7b43D8c91` |

官方说明测试网不要求 caller 白名单，主网要求准入；运行器仍读取链上代码并核对签名域，
不把文档地址存在当作交易已通过。[官方 Instant Swap 概览](https://docs.proto.stove.finance/developer/maker/swap/overview.html)

## 报价与鉴权

默认从 `https://api-qa.proto.stove.finance/api/v1/router/quote` 为 `initialAssetToken` 取得相同股票的一买一卖签名报价。
`quoteApi.ticker`（默认 `TSLA`）、`exchange`、`buyAmount`、`sellAmount` 和 `slippageBps` 在 YAML 配置。
请求金额为自然单位字符串，响应和链上约束均保持精确整数；使用买入所得股票作为卖出输入。
实际 Token 精度通过 `decimals()` 读取，不能根据 ticker 后缀或示例直接假定 18 位。
[官方报价字段及金额说明](https://docs.proto.stove.finance/developer/maker/swap/quote.html)

官方资料的报价鉴权描述不一致：[Quickstart 的 Instant Swap 路径](https://docs.proto.stove.finance/developer/getStarted/quickStart.html)
写明获取报价无需凭证，而 [Instant Swap 专页](https://docs.proto.stove.finance/developer/maker/swap/overview.html)
与[报价专页](https://docs.proto.stove.finance/developer/maker/swap/quote.html)要求机构鉴权。
本轮 QA API 预检观察到未带凭证仍返回 `code: 0` 的签名报价，这仅描述当时测试环境的行为。
默认允许两项凭证均为空；环境要求鉴权时，在 `.env` 同时填写 `STOVE_API_KEY` 和 `STOVE_API_SECRET`，不能只填一项。
`STOVE_API_BASE_URL` 可覆盖 YAML 的 API origin，必须是无路径、参数和嵌入凭证的 HTTPS origin。

工具按 `GET|/api/v1/router/quote||<毫秒时间戳>|<原始query>` 计算 HMAC-SHA256，再 Base64 编码，
通过 `X-API-Key`、`X-API-Timestamp`、`X-API-Signature` 发送，不传 `X-Maker-Addr`。
该签名用于 HTTP 鉴权，响应中的 EIP-712 签名用于链上报价，两者不同。
[官方 REST 鉴权算法](https://docs.proto.stove.finance/developer/maker/authorization.html)

## Fork、资金与断言

1. 校验上游真实 chain ID 为 97，读取配置块；`fork.blockNumber: null` 表示启动时最新块，证据保存其 number/hash/timestamp。
2. 仅监听 `127.0.0.1` 启动空 Anvil，默认端口 8567，再通过本地 `anvil_reset` 请求体加载固定块；上游 RPC URL 不进入进程参数。端口已占用则拒绝复用，初始化失败或运行结束后关闭自己的节点。
3. 核对 Anvil fork 元数据及实例 ID，保留 chain ID 97，并冻结本地时间为源块时间。短期报价按该 fork 时间执行，不修改已签字段。
4. 读取真实 Router、USDT 代码/hash/精度和签名域，使用本次编译产物部署独立 Gateway，检查固定绑定、owner 和暂停状态。
5. 为本地钱包注入测试 gas。稳定币优先调用测试资产的 `faucet(uint256)`；配置 `funding.assetHolder` 时改为本地 impersonate 该持有人转账。
6. 用户批准输入 Token 给 Gateway，Gateway 临时授权 Router；分别验证实际余额增量、支出、退款、事件、历史余额隔离及最终 Router 授权为零。
7. 对每个报价先用高于真实到账的下限提交失败交易，验证余额、总供应、授权和报价消费状态均回滚；随后正常成交并检查报价已消费。
8. 重放已消费报价，验证真实 Router 的 `QuoteAlreadyUsed()` 及失败后状态不变。若卖出后没有足够股票再次转入 Gateway，则在本地以 Gateway 身份直接调用 Router 触发重放检查，证据记录入口。
9. owner 调用 `setAssetSupported(initialAssetToken, false)`；两方向报价都须在 Gateway 以 `UnsupportedAsset()` 拒绝，并通过失败 receipt 验证余额、授权和报价状态没有变化，再启用该资产确认恢复。

这些是本地 fork 交易及 receipt。冻结时间使短期报价可重复调试，不能据此推断现实网络中钱包确认、
报价有效期或成交延迟的表现。源码和 ABI 的验签边界参见[官方链上执行文档](https://docs.proto.stove.finance/developer/maker/swap/build-tx.html)。

## 可选 fixture

`STOVE_FIXTURE` 指向 JSON，顶层包含 `trades`，必须恰好一买一卖，使用同一 caller、股票 Token、ticker/exchange 和初始默认结算币。
每笔需要 `caller`、完整 camelCase `quote`、`signature`、`maxAmountIn`、`minAmountOut`；
所有 `uint256` 和资金约束均为十进制整数字符串，`exchange` 为整数，`isBuy` 为布尔值，签名 chain ID 必须为 `"97"`。
可选 `expectedQuoteSigner` 用于匹配独立确认的签名者，不能从任意签名恢复地址后当作独立信任来源。
Quote 字段见[接入说明](../integration/stove-gateway.md#quote-字段)。

可选 `setupTransactions` 数组（至多 100 笔）用于在 fork 中准备资金或权限，每笔含 `from`、`to`、
hex `data` 和可选 raw wei 字符串 `value`。calldata 中的 `$GATEWAY` 会替换为本次部署地址的 32 字节 ABI word。
历史报价须选择其有效时间内且已有对应合约/签名者状态的源块，并使用可读取该历史状态的 RPC；
只修改时间不能修复签名域、状态或地址不匹配。

## 产物与结果

每轮写入 `deployments/stove-fork-test/<run-id>/evidence.json`，默认构建日志为同目录的 `build.log`。
全标的入口另保存 `deployments/stove-fork-test/<suite-id>/suite.json`，含每轮证据路径、通过状态及统一字节码 hash。
只有全部标的完成才有 `allPassed: true`；全部同时满足官方真实 fork 条件才有 `realStoveVerified: true`，
对应汇总状态为 `stove-testnet-fork-suite-passed`。自定义流程全部完成时为 `configured-router-fork-suite-passed`，
任一失败或中断则为 `stove-fork-suite-failed`。单标的状态见下表。
证据记录源块、编译设置和字节码 hash、Router/资产/Gateway 代码 hash、部署 receipt、签名摘要、
恢复的签名者、Token 精度、实际金额、成功/失败 receipt、退款和授权断言；`assetSupport` 记录删除后双向拒绝和恢复结果。
不保存 API 秘密、钱包私钥或签名交易原文。

| 状态 | 含义 |
| --- | --- |
| `stove-testnet-fork-passed` | 官方测试网 Router/USDT、真实 HTTPS 上游、无显式 setup 且完整双向交易断言通过；`realStoveVerified: true` |
| `configured-router-fork-passed` | 自定义 Router/资产、本地测试上游或含显式 setup 的流程完成，不能标记为官方原始状态验收 |
| `preflight-only` | 仅部署/预检完成，报价获取失败，未完整成交；非零退出 |
| `not-verified` | 在记录的 stage 失败；非零退出，结合证据定位 |

主网状态 `productionReleaseVerified` 始终为 `false`。运行结果以本轮 `evidence.json` 的状态、时间、
source block 和两笔交易为准，旧成功记录不能覆盖新失败。只有 API 报价成功或只读模拟成功也不能标记完整通过。
本入口与原 `make fork-test` 的 Cook 生命周期、源仓库的 BSC 主网历史固定块演练独立；
生产发布仍需[七项主网门禁](../deployment/stove-verification.md)。

报价失败时先看 HTTP 状态和 Stove 业务 code。`Invalid price` 表示该股票当前无法取得有效价格，
不能仅凭这类失败断定缺少凭证；检查 ticker、市场及当前 QA 数据后重跑。余额、授权、签名域或资金模型
断言失败时检查相应 stage，不能通过降低下限、改写签名字段或把预检状态视为通过来绕过。

## 本轮真实执行记录

以下早期记录来自初始单资产版本，不能替代当前管理员白名单版本的验收；新版结果见本文最后的白名单验证记录。

2026-10-15 16:02:17–16:02:48（Asia/Shanghai），TSLA 整股完成真实测试网 fork 双向申赎，
状态为 `stove-testnet-fork-passed`，`realStoveVerified: true`，`productionReleaseVerified: false`。
证据为本地 `deployments/stove-fork-test/1792051337687-b8f070c8-7d1c-4c4b-b09a-1b18a85cb14a/evidence.json`；
源链为 97，固定块 `136898521`，hash 为
`0xd5fbf02eb9437666093e4ce66049307b713cc37eeb04a992e9aff92d4aeaf87f`。

QA 报价未携带机构凭证，未通过 setup 交易更改 Router 权限。USDT 实读精度 18，TSLA 实读精度 0。
下表均为各自 Token 的 raw units：

| 方向 | 实际支出 | 实际到账 | 输入退款 |
| --- | --- | --- | --- |
| mint | `1822883500501504347111` USDT | `5` TSLA | `179157622868605983515` USDT |
| redeem | `1` TSLA | `357392531029889692462` USDT | `0` TSLA |

股票总供应量依次为 `276 → 281 → 280`，分别证明 mint 5 股和 redeem 1 股。两方向均通过实际入块的
最低到账失败回滚、Gateway 入口重放回滚（`QuoteAlreadyUsed()` selector `0x39c3e398`）、
事件/退款核算、历史余额保持和 Router 授权归零断言。成功和失败交易哈希及区块保存在证据中。

本轮还有两项上游边界：`AAPLs` 卖出报价返回 HTTP 400 / code `17010012`（`Invalid price`）；
`TSLAs` 双向报价可取得，但 Router 执行内部以 `0x1eb00b06` 回滚，签名域、摘要、资金和授权检查此前已通过。
该次记录当时尚未确认内部回滚的根因，后续复查结论见下文。TSLAs 上游修复后的通过记录见本文最后一节；
旧的整股成功记录不能单独证明 ShareToken 或所有股票均可用。

默认配置改为 `TSLA` 后，直接执行 `make stove-fork-test` 再次通过；复跑证据为
`deployments/stove-fork-test/1792051449014-aab7ca51-185d-4b4b-8bd6-e3b051d5cdc3/evidence.json`。
未传 fixture、未修改 Router 权限，结束后本轮 Anvil 已清理。

## TSLAs 回滚定位与实现复查

2026-10-15 复查已确认：QA 返回的碎股 Token 与 Router 当前使用的 Factory 登记关系不一致。
失败在上游 Router 的 Token 地址校验，发生于验签/扣款之前；Gateway 的资金、授权或 Cook Registry 均不是这次回滚的原因。

关键链上读取如下。getter 证据固定在 BSC Testnet 区块 `136900026`，hash 为
`0x105d1aac2d7877fcef096b147613db7dd43a6c7f2f48b8292b16dc12cc7b21b7`：

| 检查 | 结果 |
| --- | --- |
| QA 报价中的 TSLAs Token | `0x0389323a59c289111808d167b080253150948231` |
| 该 Token 的 `stockToken()` | `0x504fcd24e5b229b514f1647623da5fd3dab42de7`，与 TSLA 整股一致 |
| 该 Token 的 `symbol()` / `decimals()` | `TSLAs` / `18` |
| `Router.shareTokenFactory()` | `0x49e4a95a509010df71b2ef55170c664aba2d6beb` |
| 该 Factory 的 `getStockToken(TSLAs地址)` | 零地址 |
| 该 Factory 的 `getShareToken(TSLA地址)` | 零地址 |
| 该 Factory 的 `stockTokenManager()` | 零地址 |

追加 QA 请求的 `required_approvals[].spender` 仍为当前官方 Router `0xD1fCC25B80Ec3d7f00ab948c1fFF0Ba75994ac0e`，
并通过客户端的 chain、ticker、asset 和 spender 校验，因此不是本地自行填错了 Router；
QA 要求执行的 Token 与该 Router 的登记状态不匹配。公共字段投影保存于 `approval-evidence.json`，未保存签名。

完整 Gateway 调用 trace 和 Router 字节码分支共同表明：Router 先查询碎股到整股的映射；
映射返回零时进入整股路径，再按已签 ticker `TSLAs` / exchange `0` 查询股票登记。
登记表仅能查到 `TSLA`，查 `TSLAs` 返回零，随后该返回地址与报价 Token 地址比较失败，回滚 `0x1eb00b06`。
同一时期的 TSLA 地址能与登记结果匹配，并已完成两方向真实 fork 交易。

需要 Stove 端对齐 QA 报价 Token 与 Router 所用 Factory 的登记/部署配置。仅凭当前证据不能确定其发布意图
是补登记现有 Token、迁移碎股，还是让 API 返回新体系中的 Token；也不能把碎股 Token 的 `owner()`
直接当作可替换的 Factory。Gateway 不应改写已签 ticker 或 Token 地址来绕过该检查，修改 Cook Registry 也无效。

本地证据位于 `deployments/tslas-diagnostics/` 下的 `diagnosis.md`、`probe-evidence.json`、`getter-evidence.json` 和 `approval-evidence.json`，
包含固定块、读取结果及裁剪后的 trace，不保存报价签名。原 RPC 后续返回 403，getter 复核使用
[BNB Chain 官方公开备用 RPC](https://docs.bnbchain.org/bnb-smart-chain/developers/json_rpc/json-rpc-endpoint/)，未修改 `.env`。

实现复查另修正两点：Gateway 部署不再把单次 HTTP 超时当作等待确认的总时限；
失败诊断删除了缺少当笔资金/临时授权的直接 Router 模拟，仅保留原 caller→Gateway 完整调用 trace。
59 项 Node 测试及格式、lint、ABI 核验通过；改动后 TSLA 双向 fork 再次通过，证据为
`deployments/stove-fork-test/1792052004698-84e1caa4-ef29-4822-b251-838b07016e2d/evidence.json`。

## 管理员白名单初版验证（历史）

当前构造参数为 `(router, initialAssetToken, owner)`，只初始化该链默认币。owner 可使用
`setAssetSupported(token, true/false)` 管理白名单；移除会同时阻止买入和卖出，未发布的双固定资产 ABI 不保留。
资产增删由 `AssetSupportUpdated` 事件索引，移除不删除历史交易和分币统计。

2026-10-15 已在 BSC Testnet 源区块 `136912165` 完成真实 Stove USDT / TSLA 双向测试：买入 5 股、卖出 1 股，
并完成退款、历史余额隔离、授权清零、失败回滚和重放验证。owner 移除 USDT 后，两方向原报价的只读模拟均返回
`UnsupportedAsset()`（`0x24a01144`），实际本地交易 receipt 的 `status` 为 `0` 且相关状态未变化；随后恢复白名单并确认支持状态。
结果为 `stove-testnet-fork-passed`，`realStoveVerified: true`，`productionReleaseVerified: false`。
证据：`deployments/stove-fork-test/1792057479395-79ec90a6-3788-49c6-935e-9ce788293e8b/evidence.json`。
所有写交易仅发送本轮 localhost Anvil，未改变公网 Stove 配置，也未修改 `.env`。
该报告创建字节码 hash 为 `0x5f0736d5556fc354df0bf434dcae8b7072fff9adb1a5b8a1e30aa7e9cb4d3dec`，
早于最终修饰器顺序调整，不能作为最终字节码的验收记录。其失败交易错误码来源于静态调用，未从入块交易 trace 读取；
仅有失败 receipt 不能独立证明回滚原因。最终版本的复跑和 trace 核验另行记录如下。

## 管理员白名单复查与最终字节码验证

本次复查未发现白名单权限、移除后的双向阻断或资金核算需要调整。工具侧修正两点：

- 通用部署入口自建 provider 与 YAML 入口一样禁用短期状态缓存，确保签名前后的 pending nonce 重查实际读取 RPC。
- 所有预期失败的入块交易均使用本地 `debug_traceTransaction` 核验实际 `revertSelector`，覆盖最低到账、重放和移除资产三类错误。
  若交易因 OOG、其他错误失败，或无法读取 trace，验收直接失败；不再把静态调用的错误码当作入块结果。

2026-10-15 使用最终产物重新执行真实 Stove fork，固定源区块 `136913535`，hash 为
`0x7b5e6de0263bc44c09a7d69d851460d2e83fd2149533d428923d32a8659ca93a`。
当前 artifact 与新报告的创建字节码 hash 已逐字节比对一致：

```text
0x63fb97902b09bb3f2e43efe58727e2dbed38d2c85f591fd5fe9cbef65b0dc413
```

USDT / TSLA 双向申赎、退款、余额隔离、授权清零、移除和恢复均通过。两方向入块失败交易的 trace 均确认：

| 负向检查 | 实际 revert selector |
| --- | --- |
| 最低到账不满足 | `0x2c19b8b8` |
| 重放已消费报价 | `0x39c3e398` |
| 移除资产后买入 / 卖出 | `0x24a01144` |

新证据：`deployments/stove-fork-test/1792058096056-4cf3629a-2b23-41e6-98cf-1e5a451725d0/evidence.json`。
状态为 `stove-testnet-fork-passed`，所有写交易仅发 localhost，节点已清理；未执行公网部署。
本轮 107 项 Gateway Solidity 测试、62 项 Node 测试以及格式、high lint、ABI 核验通过。

## TSLAs 上游修复后复测

2026-10-15 在最新 BSC Testnet 源区块 `136931720` 重新获取 TSLAs 买卖报价并执行完整测试，
区块 hash 为 `0x961c155412341e7c239d469a7f930eb8aa94a27ef3f43636bddf31661ff5f07e`。
现有 Gateway 无需修改，已成功买入 `5 TSLAs`、卖出 `1 TSLAs`，TSLAs 与 USDT 实读精度均为 18。
本轮实际支出 `1824.246238716148295426 USDT`，买入退款 `177.7948846539620352 USDT`；
卖出到账 `356.423496879889668350 USDT`，金额仅对应本轮 QA 签名报价。

退款、历史余额隔离、Router 授权归零、最低到账失败、报价重放、白名单移除后双向拒绝和重新启用全部通过；
所有负向入块交易均经 trace 核对实际错误码。未修改上游权限或合约，所有写交易仅发送本地 Anvil，节点已清理。
报告创建字节码 hash 与当前 artifact 一致，结果为 `stove-testnet-fork-passed`，不代表完成主网发布验收。
证据：`deployments/stove-fork-test/1792066272210-9db9c36b-c5b2-4e30-9d39-d941cbb617e6/evidence.json`。

额外只读复核固定于区块 `136931886`，确认 Router、Factory、原 TSLAs 与底层 TSLA 地址均未改变。
原 Factory 的 `getStockToken(TSLAs)` / `getShareToken(TSLA)` 现已双向匹配，
`stockTokenManager()` 也已从零地址配置为 `0xfd806e473fba407963f92c41a0d3828789f1906d`，旧登记缺口已补齐。
公开读取证据：`deployments/tslas-diagnostics/fix-readback.json`。本轮仅临时选择 `TSLAs`，未更改默认测试或部署配置。

## 双标的统一入口与 subgraph 复查

2026-10-15 20:28–20:29（Asia/Shanghai）执行 `make stove-fork-test-all`，退出码为 0，
汇总为 `stove-testnet-fork-suite-passed`、`allPassed: true`、`realStoveVerified: true`。
两轮 creation bytecode hash 均为 `0x63fb97902b09bb3f2e43efe58727e2dbed38d2c85f591fd5fe9cbef65b0dc413`，
与当前编译产物一致。每轮完成 15 类检查、双向正常成交及入块错误 selector 核对，
包括最低到账失败、重放失败、移除 USDT 后双向 `UnsupportedAsset()`（`0x24a01144`）和恢复支持。

| 标的 | 源区块 | 股票精度 | 买入 / 卖出数量 | 结果 |
| --- | --- | --- | --- | --- |
| TSLA | `136933980` | `0` | `5` / `1` | 通过 |
| TSLAs | `136934053` | `18` | `5` / `1` | 通过 |

汇总：`deployments/stove-fork-test/1792067294676-381d837b-a400-4e20-86e2-73f3687fe39f/suite.json`。
单轮证据：

- TSLA：`deployments/stove-fork-test/1792067294681-58550213-7144-416b-8eb2-98d62cb0aafe/evidence.json`。
- TSLAs：`deployments/stove-fork-test/1792067327891-67006d04-eedb-49a5-8575-48b4c7f50287/evidence.json`。

两轮均无显式 setup，所有写交易仅发送本轮 localhost，退出时各自的 Anvil 已清理。
运行器通过本地 `anvil_reset` 初始化 fork，含凭证的上游 RPC URL 不再进入 Anvil argv。
Node 部署/报价/fork 回归共 63 项通过，无失败或跳过。

subgraph 现有 ABI、schema、mapping 和 manifest 已支持动态结算资产白名单，无需新增索引逻辑。
补充的 mapping 回归使用此前真实 TSLA（0 位）/TSLAs（18 位）成交数值重建事件，验证 raw 金额、退款保留，
成交量只按相同结算资产累计；这是数值回归，不是原始 receipt 重放。`cd subgraph && npm run check`
通过 27 项配置/manifest 测试、31 项 mapping 测试、codegen 及 WASM 构建，未部署索引服务。

Core 独立的 `make fork-test` 也在源区块 `136933317` 复跑通过：386 项检查、19 项预期错误，
证据为 `deployments/fork-test/20261015T122316Z-22241/evidence.json`。该流程不读取生产部署 YAML 的 Gateway 开关，
保持 Core 与 Gateway 分开验收。

上述结果不等于仓库所有外部链测试都已通过：`test/fork/OfficialDeploymentFork.t.sol` 的 BSC 主网固定块
`122065116` 测试被现有 RPC 的 `429 / Monthly capacity limit exceeded` 阻塞。
两个 BNB 官方公共端点虽能读取块头及正确 hash，但历史状态分别返回 `missing trie node` / `not supported`，
不能替代 archive RPC。此项需要可用的主网历史状态 RPC 后再跑，不修改或跳过合约断言。
