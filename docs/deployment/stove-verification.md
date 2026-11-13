# Stove Gateway 生产验收

Gateway 与 Cook Core 合约独立。Core 生命周期验证、Registry 股票登记、Gateway Mock 测试及
subgraph 构建均不能证明真实 Stove 申赎或主网准入已经完成。真实测试网 fork 与主网验收分别记录。
部署合约只需要 RPC、部署私钥、gas 和部署参数；Stove 生产准入及真实交易验收在部署后、业务开放前完成。

## 本地验证与迁移边界

```bash
make fmt lint build abi-check
forge test --match-path 'test/gateway/*.t.sol'
make deploy-test
make stove-fork-test-all
make anvil-smoke
```

Gateway 的单元、fuzz 和状态不变量测试保留在 `test/gateway/`，覆盖预算、退款、历史余额隔离、
授权清零、签名/重放、异常 Token、回调和权限。`make test` 会连同 Cook 原有测试执行。
当前统一使用 Cook-core 的 Solidity 0.8.26、Cancun、44,444,444 次优化和已有 OpenZeppelin 5.0.2。
源项目使用 OpenZeppelin 5.6.1、Shanghai、200 次优化；迁移后字节码不同，旧部署/字节码证据不能直接复用。

`make anvil-smoke` 使用隔离的本地 Anvil 和 Mock Router/Token，验证联合部署、在已有 Core 上追加
Gateway、广播响应丢失后的恢复、重复运行、双向交易、退款及授权清零；不读取生产私钥。

原独立仓库的 `deploy-check`、`deploy-gateway` 和 `verify-stove` 命令未迁入。部署统一使用
`make deploy-core`；`make fork-test` 现已包含真实 Registry/Gateway 部署、USDT 买入 2 股 TSLAs 及 Cook 完整生命周期，Stove 范围是取得场景所需股票，不代替下述双向申赎专项。
`make stove-fork-test-all` 分别对 TSLA、TSLAs 建立独立 BSC Testnet fork，只部署 Gateway，对该链默认结算资产执行双向报价，并验证删除后双向禁用及恢复。
每轮证据保存到 `deployments/stove-fork-test/<run-id>/evidence.json`，汇总为单独的 `suite.json`；
单标的调试可用 `make stove-fork-test STOVE_TICKER=TSLAs`，见 [Gateway fork 说明](../validation/stove-fork-test.md)。
只有完整成交及断言通过才标记 `stove-testnet-fork-passed`；`preflight-only` 不算通过且以非零退出。
测试网 fork 不验证主网白名单、生产凭证/IP 或真实公网成交；源仓库的 BSC 主网固定块演练也不能替代本轮测试网证据。
2026-10-15 已通过统一入口完成 TSLA 整股、TSLAs 碎股真实测试网 fork 双向申赎、退款、入块失败回滚和重放检查；
同一最终字节码、入块错误码 trace、subgraph 回归及证据路径见 [双标的验收](../validation/stove-fork-test.md#双标的统一入口与-subgraph-复查)；
早期记录和碎股边界保留在同一文档中，不能用旧字节码报告替代最终产物验收。

## 部署后的独立验收

`make deploy-core` 不读取 `releaseGate`，不要求 Stove API 凭证或生产证据；仍校验 chain ID、
PoolManager/Router/资产代码、绑定及初始权限。部署报告中的绑定验证通过不代表可以开放业务。

独立验收使用 `deploy/stove-verification.yaml`，与部署配置分开：

```yaml
schemaVersion: 1
deploymentConfig: bsc-mainnet.yaml
releaseGate:
  routerPullsGatewayInput: false
  userReceivesBothDirections: false
  noSecondFeeAsset: false
  stableAssetAndAccountingVerified: false
  routerImplementationReviewed: false
  realQuoteReplayAndRollbackTested: false
  productionAccessApproved: false
  evidencePath: evidence/bsc-stove-gateway.yaml
```

`deploymentConfig` 和 `releaseGate.evidencePath` 都相对验收 YAML 文件。上述配置分别引用
`deploy/bsc-mainnet.yaml` 和 `deploy/evidence/bsc-stove-gateway.yaml`。完成下表七项真实验收后，
将对应字段设为 `true`，填写证据文件，然后运行：

```bash
make stove-verify
# 指定其他独立验收配置：
make stove-verify STOVE_VERIFICATION_CONFIG=deploy/another-verification.yaml
```

该命令仅用于 BSC 主网（chain ID 56），从部署 YAML 的 `output` 读取已完成报告及对应 checkpoint，
使用该 YAML 的 `rpcUrlEnv` 只读查询链上状态。它核对实际 Gateway、已确认部署交易、部署者及 nonce、
Router/资产代码和 Gateway 绑定，再验证证据；不需要部署私钥或 Stove API 凭证，不发送交易或改变 owner、暂停状态。
验收失败以非零状态退出，不影响已部署合约。它不会自动执行下表的业务测试、授予准入或证明证据文字真实；
测试网通过也不证明主网验收完成。

| 配置项 | 必须证明 |
| --- | --- |
| `routerPullsGatewayInput` | mint/redeem 均从 Gateway 拉取输入，不依赖用户其他授权或 `tx.origin` |
| `userReceivesBothDirections` | 两方向直接交割给普通用户；用户可持有和转回股票 |
| `noSecondFeeAsset` | 不要求 Gateway 额外持有第二种收费资产，实际费用与预算模型兼容 |
| `stableAssetAndAccountingVerified` | 验证初始默认资产的代码、精度、费用、支出、净到账和退款；管理员新增资产前需独立完成同等核验 |
| `routerImplementationReviewed` | Router 代码、代理实现、升级/管理权限和签名者已审查 |
| `realQuoteReplayAndRollbackTested` | 真实签名双向交易、授权清零、过期/重放、失败回滚已验证 |
| `productionAccessApproved` | 已部署 Gateway 的调用地址和机构权限已获准，并核实真实生产服务器的 API 访问及 IP 策略 |

若真实拉款、收费或交割模型不满足合约假设，应停止发布并修订资金路径，不能通过留库存、
扩大授权、关闭到账/退款检查绕过不兼容。

## 证据 YAML

独立验收配置的 `releaseGate.evidencePath` 相对当前验收 YAML 文件。证据文件必须含以下字段：

| 字段 | 要求 |
| --- | --- |
| `chainId` | 整数 `56` |
| `gateway` / `deployer` / `deploymentNonce` | 实际已部署 Gateway、部署者和已确认创建交易的 nonce；nonce 为整数，与部署报告、checkpoint 和链上交易一致 |
| `router` / `initialAssetToken` | 与配置中的 Router / 初始默认资产一致 |
| `routerCodeHash` / `initialAssetTokenCodeHash` | RPC 当前 Router / 初始资产 runtime code 的 keccak256，与本次验收一致 |
| `additionalAssetToken` / `additionalAssetTokenCodeHash` | 配置第二币时必填；地址与配置一致，runtime hash 与本轮 RPC 预检一致；该币需要独立完成资产兼容性核验 |
| `verifiedAt` | 有效的时间字符串，建议 ISO 8601 |
| `checks` | 上表七个同名项，每项具有 `verified: true` 和有实质内容的 `evidence` 字符串 |

每项 `evidence` 应引用网络、验证时间、代码/配置版本、交易或 Stove 官方确认及复核人；
工具要求至少 10 个字符，但文字长度不证明材料真实。不能用“已检查”代替真实凭证，秘密不写入仓库。
Router 为代理时，runtime hash 只覆盖代理本身；证据还必须记录实现地址、实现代码和管理权限。

先完成 Gateway 部署，保存同一次部署的报告和 checkpoint，再针对实际 Gateway 地址申请 Stove caller
白名单、配置生产 API 凭证并完成真实双向交易及异常路径验收。随后填写证据，运行 `make stove-verify`。
证据记录的是已确认创建交易的 nonce，部署账户之后的交易不会改变它；无需提前预测 Gateway 地址。
验收命令不调用报价 API，生产 API 凭证只用于获取真实签名报价及业务测试，秘密不写入证据。

## 部署后交付

使用 [统一部署入口](generic-js-deployer.md) 后，保存确认区块、checkpoint 交易身份、最终报告、
构造参数、当前源码/编译设置和实际 runtime code 核对结果。检查 `stoveRouter()`、`isSupportedAsset(initialAssetToken)`、
`owner()`、`paused()` 及构造时的 `AssetSupportUpdated` 事件。配置第二币时还需核对其 `isSupportedAsset`、后续白名单交易和最终 ownership 转交；实际构造 owner 读取 `constructorOwner`，不能总用最终 owner 替代。并将新的 Gateway 地址和当前 ABI 交给前后端。
`verification.stoveGatewayBindingsMatched` 只验证绑定，不代表真实协议验收全部通过。
任一固定地址、依赖字节码、上游实现或权限变化后，重新复核相应证据及接入地址。
