# 测试资产全周期验收清单

当前执行协议为 [BSC Testnet fork-test 完整流程](fork-test-guide.md)，入口 `make fork-test` 已改为复用既有 V4、读取真实部署配置、部署 Cook/Gateway 并买入 Stove ShareToken 后跑完整生命周期。新版 USDT 正式路径已实测通过，结果见上述完整流程说明；下文均为 2026-10-15 自部署 V4 / Mock 资产旧流程的历史记录，不能替代新版证据。

每次运行以 `deployments/fork-test/<UTC timestamp-pid>/evidence.json` 为准；只有 runner 退出码为 0、`result.status=passed`、全部 `checks[].passed=true`、预期失败命中指定错误，才能判定该次演练通过。具体区块、地址、交易数和断言数必须读取实际产物，不沿用旧网络统计。

## 2026-10-15 BSC Testnet fork 实测

`make fork-test` 退出码 0，原始上游块为 `136890084`，chain ID 97。证据：[evidence.json](../../deployments/fork-test/20261015T065900Z-48827/evidence.json)，对应[完整 V4 manifest](../../deployments/fork-test/20261015T065900Z-48827/uniswap-v4.json)。`result.status=passed`，386 项检查全部通过，19 项预期失败均按指定错误通过。

同日复查在加入安全错误摘要、移除 `jq` 依赖后，以区块 `136891991` 重新完成整套部署和生命周期；386 项检查全部通过，188 笔生命周期交易、19 项预期回滚均符合预期。复查证据：[evidence.json](../../deployments/fork-test/20261015T071318Z-66197/evidence.json)。错误摘要另有本地伪 RPC 回归，验证广播错误中的已签名原始交易、私钥及 RPC URL 不进入证据或日志。

| 项目 | 实际结果 |
| --- | ---: |
| V4 本地真实部署 | 5 |
| COOK / 库 / 测试资产部署交易 | 19 |
| 生命周期交易 | 188 |
| 场景步骤 | 17 |
| 角色 / 市场 | 25 / 2 |
| Holder 窗口 / 实际 Holder | 3 / 13 |
| 外部 LP / 成功回购 | 4 / 3 |

本次使用上游真实状态建立 fork，并在本地新部署 V4；不是读取某个已有 PoolManager 后跳过外围部署。100 BNB 由本地 Anvil 注资，所有部署与生命周期交易仅发往 localhost；没有更新公网 V4 部署记录。

## 功能验收

- 5 个 V4 组件均以官方源码真实部署；manifest、receipt、runtime 与构造绑定一致。
- 25 个初始零状态角色、两个共享 mockSPCX 的独立市场；创建与首买分离。
- 多人买入、卖出和转账；13 个实际 Holder 的三个窗口逐人/合计整数分红。
- 四类 PositionManager LP：全区间不同份额、活跃窄区间、非活跃区间；历史费用隔离、比例与绝对收益、NFT 转移和全部退出。
- Creator 的发行仓位双资产收益与固定 Dev 收益独立领取；跨市场账本隔离。
- 发行费和交易费收款人独立换址；未授权、跨角色、旧角色和零地址拒绝；新地址取得历史未领及未来收入。
- 多轮回购预演/实执、销毁量、预算、负债、最大支出门槛、收入 checkpoint 与真实收入刷新后的代际重置。
- 共享股币背书少 1 raw 时，Market B Holder 与 Market A Dev/平台/Creator 领取返回 `InsufficientAssetBacking`；mock 资产经本地交易恢复背书后，原流程继续。
- 终态 Core 余额等于负债、Executor 零留存、外部 LP 清空、成功回购累计销毁量等于总供应下降量。

## 证据边界

所有交易只发生在 localhost。启动时 `anvil_setBalance` 提供 100 BNB 本地测试资金，不能视为部署者的公网余额。亏空测试的 `burnForTest` / `mint` 只属于 mock 资产，不赋予生产 COOK 额外权限。`staticCall` 预期失败证明错误路径可达，失败原子性仍结合 EVM 回归验证。

本轮证据不代替公网部署确认、真实 Stove 资产回归、BSC 主网最终兼容性、正式费用/钱包配置、T05、安全审计和发布门禁。
