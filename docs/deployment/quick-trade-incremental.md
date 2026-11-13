# 增量部署 QuickTradeRouter，并衔接 subgraph / 后端

这套入口复用已部署的 Cook 合约，只新增 QuickTradeRouter。复用原配置中 `.env` 的RPC和 `COOK_DEPLOYER_PRIVATE_KEY`，不要求新建钱包或keystore。真实广播由操作者运行 `make deploy-quick-trade`。

## 1. 文件来源

| 网络 | 快捷配置 | 已有合约报告 | 新增公共报告 |
| --- | --- | --- | --- |
| 测试网97 | deploy/quick-trade-testnet.yaml | deployments/bsctest-core/deployment.json | deployments/bsctest-core/quick-trade.json |
| 主网56 | deploy/quick-trade-mainnet.yaml | deployments/bsc-mainnet/deployment.json | deployments/bsc-mainnet/quick-trade.json |

快捷配置引用原 `coreConfig`，继承 chainId、rpcUrlEnv、deployerPrivateKeyEnv、confirmations、rpcTimeoutMs，以及 `stoveGateway.owner` 作为新Router的owner。可在快捷YAML中显式设置 `owner` 覆盖；`exchanges: [0,3]` 表示美股、韩股。现有 `deployment.json` 只读，旧部署器的checkpoint不改。

测试网快捷配置显式指向实际的 `deployments/bsctest-core/deployment.json`，不使用旧 `deploy/config.yaml.output` 的其他路径。

## 2. 第一步：检查并准备测试网计划（不广播）

在Cook-core根目录：

```sh
make quick-trade-plan QUICK_TRADE_CONFIG=deploy/quick-trade-testnet.yaml
```

确认输出的 `chainId=97`、owner、exchanges及原Core/Gateway等绑定。生成文件：

```text
deployments/bsctest-core/
  deployment.json                 # 已有报告，保持原样
  quick-trade-plan.json           # 新Router的创建交易及构建证据，0600
```

此命令读取真实RPC、检查依赖并编译，只写本地计划。已有相同配置的计划会复用；配置与计划不一致时明确失败，不覆盖已审查计划。准备计划不要求读取部署私钥。

## 3. 第二步：部署测试网新Router

核对计划后执行，**该命令会签名并广播真实测试网交易**：

```sh
make deploy-quick-trade QUICK_TRADE_CONFIG=deploy/quick-trade-testnet.yaml
```

使用原 `.env` 中配置的部署私钥。成功后自动核对实际创建交易、规范回执、部署地址及不可变绑定，生成：

```text
deployments/bsctest-core/
  deployment.json
  quick-trade-plan.json
  .quick-trade-transaction.json    # 广播前持久化的同一笔签名交易，0600
  quick-trade.json                # 验证后的公共manifest，0644
```

终端只输出公开状态，不输出私钥或原始签名交易。后续subgraph和后端读取公共 `quick-trade.json`。

网络超时/响应丢失后，重新执行同一条命令：

- 已上链：核对原交易并补齐报告。
- 未上链且nonce仍可用：只重发原始签名字节，不生成新nonce。
- 已有匹配的成功报告：返回 `action: already_deployed`，不会重复部署。
- nonce被其他交易消耗、回执失败或证据不一致：停止，要求核查，不能自动换nonce再部署。

保留计划和交易记录。进程强制退出可能留下 `.quick-trade.lock`；先确认原进程已退出再处理残留锁。不要删除交易记录来“解决”超时，否则会失去防止重复部署的依据。默认等回执最多120秒，可在快捷YAML调整 `receiptTimeoutMs`。

超时后也可以先运行同一网络的 `make quick-trade-plan`，读取公开的 `transactionHash`。记录和父目录必须同步落盘后才允许广播；落盘失败时停止，重跑也会重新核验该条件。

## 4. 你自行生成并发布测试网 subgraph

```sh
cd subgraph
npm run prepare:manifest -- \
  --deployment ../deployments/bsctest-core/deployment.json \
  --network chapel
npm run codegen
npm run build
```

生成器会自动读取同目录的 `quick-trade.json`，将原合约和新Router一起加入 `subgraph.yaml`。不再需要重复手填新地址/区块。文件不存在时保留旧行为；存在但链、状态或绑定不正确时失败，不静默遗漏新Router。仍支持显式 `--quick-trade PATH`。

按你现有的The Graph Studio流程发布测试网子图。保存真实查询URL与 `_meta.deployment` CID，确认索引已追过QuickRouter部署区块。构建不等于发布，CID不能用Git提交号代替。

## 5. 主网使用同样流程

回到Cook-core根目录：

```sh
make quick-trade-plan QUICK_TRADE_CONFIG=deploy/quick-trade-mainnet.yaml
```

核对 `chainId=56` 及管理员后，再由你执行真实主网部署：

```sh
make deploy-quick-trade QUICK_TRADE_CONFIG=deploy/quick-trade-mainnet.yaml
```

这次读取 `deploy/bsc-mainnet.yaml` 的 `BSC_RPC_URL`，报告写入 `deployments/bsc-mainnet/`。两个网络的计划、签名交易和公共报告隔离存放。

然后自行生成、构建并按已有Goldsky流程发布主网子图：

```sh
cd subgraph
npm run prepare:manifest -- \
  --deployment ../deployments/bsc-mainnet/deployment.json \
  --network bsc
npm run codegen
npm run build
```

生成下一条链清单会替换本地 `subgraph.yaml`；先完成当前链发布，并核对网络和地址，再切换下一条链。

## 6. 子图发布后同步后端 integrations

以下命令在Cook-core根目录执行。先确认两条链的实际部署成功；只部署了一条链时只同步那一条。

```sh
make abi-check
install -m 0644 deployments/bsctest-core/quick-trade.json ../Cook-backend/integrations/cook/97/quick-trade.json
install -m 0644 deployments/bsc-mainnet/quick-trade.json ../Cook-backend/integrations/cook/56/quick-trade.json
install -m 0644 abi/CookQuickTradeRouter.json ../Cook-backend/integrations/cook/97/abi/CookQuickTradeRouter.json
install -m 0644 abi/CookQuickTradeRouter.json ../Cook-backend/integrations/cook/56/abi/CookQuickTradeRouter.json
```

后端原 `deployment.json` 仍表示原合约部署，本轮无需改旧地址。原 `uniswap-v4.json` 也不因新增Router而改变。后端运行时只读自身integrations，不读取相邻Cook-core目录。

分别更新 `Cook-backend/integrations/cook/97/subgraph.json` 和 `56/subgraph.json`：

- `deploymentCID`：各链实际发布后的 `_meta.deployment`。
- `sourceCommit`：实际发布的合约/subgraph源码提交。
- `quickTradeRouter`：对应 `quick-trade.json.address`。
- `quickTradeStartBlock`：对应 `quick-trade.json.deployedAtBlock`。
- 保留正确的 `chainId`、`gatewayIndexed`、`gatewayStartBlock` 和原Gateway索引信息。

如需同时留存后端的subgraph源码快照，按各链分别保存渲染清单并同步 `subgraph-schema.graphql`；这些快照不是已发布CID的替代。

后端 `.env` 更新实际 `SUBGRAPH_97_URL` / `SUBGRAPH_56_URL`；URL和凭证仅在.env。其他RPC、Stove凭证及数据库配置保留正确现值。对应 `config.yaml.chains[].quickTrade.manifestFile` 已指向本链新增报告，市场仍为 `[us, kr]`。

在后端依次执行：

```sh
make quick-policy-check CHAIN_ID=97
make quick-policy-check CHAIN_ID=56
```

检查 `matches: true` 且未暂停。部署、子图和真实交易验收完成后，再将各链 `quickTrade.enabled` 改为true并 `make up`；配置及integrations会重新打包进镜像。主网Stove机构鉴权和双向成交仍须独立通过，不能仅凭部署成功就开放。

当前操作者按聊天逐步执行即可：先生成测试网计划，把公开的状态输出回传；再进入广播、subgraph发布和后端同步步骤。

## 验证范围

本轮部署工具回归113项通过，subgraph清单生成24项通过。新增用例覆盖响应丢失恢复、同nonce重播、nonce被占用、配置改变、并发锁、文件和父目录同步失败、公共文件权限及原部署报告不变。独立本地Anvil使用真实签名广播验证新Router创建和重复执行不重复部署，协议依赖为本地fixture。真实测试网仅执行只读依赖核对与计划生成，未执行真实广播；主网未部署。
