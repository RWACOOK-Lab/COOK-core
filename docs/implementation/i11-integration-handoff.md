# I11 联调接口交付

日期：2026-10-08；状态：接口、文档及本轮规定的全量回归已完成。

## 当前接口

- Factory 提供创建、身份查询、`issuanceFeeRecipient` / `tradeFeeRecipient`、对应 setter、`nativeIssuanceFeesAccrued` 和 `claimIssuanceFees`。
- Core 提供统一交易/询价、用途账本、`claimPlatformTradeFees`、Dev/Holder/Creator 收益、发行仓位结算与回购；收款地址从 Factory 读取，Core 没有独立配置或兼容别名。
- Token 提供 ERC20、销毁和 Holder 查询/领取；其固定 Creator/Dev/Holder 规则不因平台换址改变。
- 两个初始收款地址可相同或不同；各自当前收款人一步更换，零地址拒绝。新地址获得本类修改权及历史未领和未来收入，交易费变更覆盖全部市场。

## 交付一致性

`make abi` 统一生成公开接口 ABI、Subgraph 完整 ABI 及 TO-MM 实现/第三方接口 ABI，`make abi-check` 核对当前编译产物。部署 YAML 使用 schema 2，最终报告与 checkpoint 使用 schema 3，消费者拒绝旧版本。

索引器以 `IssuanceFeeRecipientChanged`、`TradeFeeRecipientChanged` 立即更新全局收款人并保存历史。`IssuanceFeesClaimed.beneficiary`、`PairedIncomeClaimed.beneficiary` 都是领取开始时缓存的实际收款人；回调中换址不能改写已发生的支付。

Creator 收益以 `CreatorRewardsAccrued` / `CreatorIncomeClaimed` 表达；普通交易用 `TradeFeeAllocated` / `LpRewardsDonated` 表达新收入及即时 LP 归属，发行仓位收益不重新分给玩法。

联调流程、查询与错误口径见 [V1 合约联调手册](../integration/v1-contract-integration.md)。TO-MM 仅交付当前源码 ABI 和参数化示例，标为 `not_deployed`；公共网络地址、样例市场与交易证据在实际新版部署后生成。

## 验收要求

本轮格式、lint、构建/尺寸、ABI 检查、部署测试、全量测试、Anvil smoke、`deploy-core-fork-test`、`t02-fork`、`d08-fork` 和 Subgraph 配置/映射/codegen/build 全通过。新增回归覆盖地址独立性、权限交接、历史费用、多市场、收款回调换址、支付失败和重入。

- 全量测试：271 Solidity、14 Python、31 Node，零失败、零跳过；独立 `make deploy-test` 为 31/31。
- Subgraph：16 配置测试、18 映射测试，codegen 和 build 通过。
- Core runtime 24,190 B，低于 24,500 B 门禁；Factory runtime 22,132 B。
- Anvil smoke 验证真实两地址换址后的恢复；部署 fork [证据目录](../../deployments/core-fork-tests/20261008T115029Z-46473)通过，`d08-fork` 1/1 通过。
- T02 本轮 19 笔部署、186 笔生命周期交易、15 个预期失败、336 项数值检查全通过，未预期失败为零，详见 [本轮 T02 验收](../validation/t02-test-asset-lifecycle.md)。

I11 交付不表示公共网络已部署、T05/G2 或发布前审计已经关闭。

## 实现复查（2026-10-08）

标准与资金路径复查未发现需要修改的合约问题；已修复两处配套缺陷：Subgraph 测试 manifest 和构建产物与部署路径隔离，TO-MM 旧样例实测价格改为明确假设的机制示例。新增回归保护独立 manifest 输出与参数校验，以及待部署交付包没有旧地址、交易或市场证据。

部署及 E2E 深查另修复五处边界和验证缺口：发行费在广播前校验 uint256 上限；完整部署恢复允许 Registry 合法转让管理员，报告与索引消费者验证当前 admin；部署 fork 实际演练双收款人/管理员转让和无交易恢复；T02 启动器移除会溢出的 Bash wei 比较，统一按 fork 实际余额使用 BigInt 校验；两个市场均在换址前后产生费用并验证归属。Solidity 无需修改，更新后的 T02、部署 fork、D08 fork 与 Anvil smoke 已全部实际重跑通过。
