# Cook.fun V1

Cook.fun V1 在 BSC 官方 Uniswap V4 上创建无 Hook 的单池或双池 MEME。固定金库持有原发行 NFT，按池和原币累计分配实收收益。普通交易使用官方 Universal Router 2.1.1，分红、复投和回购分别结算。

- [产品需求](docs/Cook_fun_PRD_v1.0_2026-11-20.md) · [进度和本地提交](docs/Cook_fun_V1_implementation_progress.md)
- [合约与签名约定](docs/integration/cook-fun-v1.md) · [ABI](abi/) · [新版索引和 GraphQL](subgraph/v1/)
- [验收矩阵与证据](docs/validation/cook-fun-v1-acceptance.md) · [旧市场查询与领取](docs/validation/legacy-deployments.md)
- [部署到 BSC 测试网、主网或其他链，生成 Goldsky 子图，以及测试网 USDT 双向多跳](deployment/README.md)
- [Stove 股票 mint / redeem 独立 Gateway、现有地址与调用方式](src/stove/README.md)

## 本地环境

复制 `.env.example` 为 `.env`（已有文件直接沿用）。填写可读固定 BSC 块的 `BSC_RPC_URL` 及三个本地测试钱包的 `COOK_TEST_USER{1,2,3}_PRIVATE_KEY`。其余测试候选值在 `config.yaml`。

```sh
make up
```

Compose 构建工具镜像并等待 Anvil、PostgreSQL、离线 IPFS 和 Graph Node 就绪。宿主 Anvil 端口默认为 18545，GraphQL 端口为 18000，均绑定 127.0.0.1。测试链的 chain ID 是 31337，源链固定到 BSC 56 的块 134631242。Graph Node 从本次 V1 Factory 部署块索引。

`make down` 停止并移除容器和网络，保留三项数据卷。下次 `make up` 会加载同一份链和索引。`make delete` 会清除当前 Compose 项目的 Anvil、Postgres 和 IPFS 数据。需要一个新的验收实例时，可用独立的 `COMPOSE_PROJECT_NAME` 和端口启动 Compose。

## 验证

```sh
make fork-test
```

`make fork-test` 通过 Docker 构建和执行，要求本次 Compose 项目的 Anvil 仍在初始 fork 块。签名前核对 loopback RPC、本地链 ID、源块及官方部署。它在实际 manifest 上生成绑定，经离线 IPFS 部署本地 subgraph，执行同块对账、Graph Node 重启和短分叉重放。每次生成 `temp/cook-v1-run-*/`，核完成功与预期失败回执、四方对账及重放档案后，写入带文件 SHA-256 的 `verification.json`。

- 分段验收先执行 `make fork-test FORK_MODE=routes`。记下输出的运行目录，再在同一 Compose 项目执行 `make fork-test FORK_MODE=resume RUN_DIR=temp/cook-v1-run-…`。
- 链上阶段写出 `result.json` 且 `scope=onchain` 后，索引验收失败可执行 `make fork-test FORK_MODE=retry RUN_DIR=temp/cook-v1-run-…`。同块只读复核使用 `make reconcile RUN_DIR=temp/cook-v1-run-…`。
- P09 候选批量实测用新的 Compose 项目和 RPC 端口执行 `make fork-test FORK_MODE=p09`。该模式独立部署、准备九个有收益的发行池，并归档八池成功、九池拒绝及第九池单独付款的回执和逐币对账。
- `make ci` 使用 Docker、Compose 和 Make 运行 Solidity、ABI、Node 与索引映射检查。容器测试在禁用网络、无私有配置及业务凭证的环境执行。单独运行映射检查用 `make subgraph-check`。
- 上一轮验收目录可用相应历史提交导出的工具和 ABI 复核，历史版本入口见 [ABI 说明](abi/README.md)。

### 维护中断恢复

`resume` 仅接受同一个 routes 检查点链头和从未尝试过维护的目录。首笔签名者轮换前会创建 `maintenance-start.json`。若轮换或后续维护已入块，`resume` 返回 `MAINTENANCE_MAY_BE_PARTIAL`，并报告检查点、节点链头、最后可确认的流水回执及链头附近已入块的交易（可查到时）。源块、官方部署或归档检查点不匹配也会拒绝。日志追加到 `resume-errors.jsonl`。

保留该项目的数据卷及整个运行目录。先查看 routes 检查点和最后一条已记录回执，再向原项目的本地 Anvil 核对出错时返回的交易和区块。

```sh
jq '{blockNumber,blockHash,receipts}' "$RUN_DIR/routes-result.json"
tail -n 1 "$RUN_DIR/receipts.jsonl" | jq '{kind,txHash,blockNumber,blockHash,status}'
cast rpc --rpc-url "http://127.0.0.1:${OLD_RPC_PORT}" eth_getBlockByNumber latest false
# 若错误或流水给出了哈希，用本地节点读取 eth_getTransactionReceipt <txHash>。
```

对于 `scope=routes` 的中断实例，从头执行一套隔离验收。选用尚未使用的项目名及端口，沿用本地测试凭证。

```sh
COMPOSE_PROJECT_NAME=cook-v1-recovery-02 \
COOK_V1_RPC_PORT=39555 COOK_V1_GRAPH_PORT=39100 \
COOK_V1_GRAPH_ADMIN_PORT=39120 COOK_V1_GRAPH_STATUS_PORT=39130 \
COOK_V1_IPFS_PORT=39101 make fork-test
```

命令会创建新的证据目录。原实例可保留用于取证，卷、流水和检查点应一起保存。即使归档仍停在 routes，也可能已有维护交易入块；此时保留原状并用新实例重跑。

## V1 部署预演

启动本地 fork 后执行 `make deploy-plan DEPLOY_CONFIG=/path/to/config.yaml`。部署 YAML 需要逐项填写公开参数。

| 字段 | 填写内容 |
| --- | --- |
| `chainId`、`deployer` | BSC 主网 56、计划的部署账户 |
| `poolManager`、`positionManager` | `config.yaml` 所钉住的官方合约地址 |
| `issuanceRecipient`、`tradeRecipient` | 两项初始收款地址 |
| `quoteManager`、`quoteSigner` | 报价管理与签名地址 |
| `nativeIssuanceFee`、`maxHarvestBatch` | 经确认的 wei 整数和维护批量上限。免费须显式填写 `"0"` |
| `template` | `tickSpacing`、`widthTicks`、`minStartTick`、`maxStartTick`、`maxPriceDeviationBps`、`minInventory`、`minLiquidity`、`maxDust` |

大整数可用引号保留精度。费用配置只接受 `nativeIssuanceFee`，旧短名 `issuanceFee` 会报错。预演在固定 fork 块用一次只读 `eth_call` 执行 Policy、Factory 和 Vault 创建，核验 Factory 的实际 immutable 费额并输出地址、字节数和哈希。地址基于固定块读取的部署者 nonce，实际部署顺序和 nonce 由发布方确认。生产参数由责任方冻结后在独立部署 YAML 中显式填写，`config.yaml` 的 `candidate` 专用于本地验收。部署和换钥时执行 [签名身份交接](docs/integration/cook-fun-v1.md#签名身份交接)。

`node script/v1-calibrate.mjs temp/cook-v1-run-…` 在同一 fork 的已对账块上扫描发行模板，保存 `calibration.json`。配置中的 FDV、tick 范围、粉尘、许可和维护参数属于测试候选。生产行情、签发、keeper、前端和官网发现的验收责任见矩阵。
