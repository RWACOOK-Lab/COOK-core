# I11 联调接口交付记录

> 历史接口记录：本文件描述 V1.8 交付。D08 已移除 `LaunchRevenueRecycled`、改为 `CreatorRewardsAccrued` 与 `CreatorIncomeClaimed`，并新增固定 Creator 的收益查询与领取。当前接口见 [V1 合约联调手册](../integration/v1-contract-integration.md)和 [D08 规则](../specs/d08-creator-lp-rewards.md)。

日期：2026-09-20；状态：已完成，V1.8/T04 ABI 已刷新。

## 交付范围

- 新增 [`docs/integration/v1-contract-integration.md`](../integration/v1-contract-integration.md)，统一说明 raw unit、价格方向、创建/报价/交易/领取/回购流程、查询口径、事件、错误和支持路由。
- 新增 `make abi` 与 `tools/export-abis.sh`，从三个正式 Interface 生成 `abi/ICookFactory.json`、`abi/ICookCore.json`、`abi/ICookToken.json`；内部回调和 Executor 不进入用户交付 ABI。
- Core 正式暴露固定 `platformBeneficiary` 与按配对资产汇总的 `pairedAssetLiability`；Token 正式 Interface 补齐 holder 精细状态查询。
- Factory 构造时额外校验 Core 与 Factory 的平台受益人相同，避免两个固定收入目的在部署时静默错配。
- 移除未被实现使用的 `FeatureNotImplemented`，并把真实可能冒泡的 `InvalidFill`、`ZeroNetOutput` 纳入公开错误 ABI。
- V1.8 将回购收入代际三项状态加入 `MarketView`，并公开 `BuybackIncomeRefreshRequired(required, actual)`，便于执行器区分等待新增收入和普通冷却/价格失败。

## 验收口径

- 创建预览与实际创建结果可由 `CreationPreview`、`MarketCreated`、Factory 映射和 Core 市场/发行仓位查询交叉核对。
- 普通交易以 `SwapPreview`/`SwapExecuted` 表达实际支付、净输出、COOK 费和未用输入；用途余额和累计收入分别读取。
- holder 当前应得可查询，已领累计由领取事件索引；平台/Dev 当前可领和固定收款人均可查询。
- `TradeFeeAllocated` 与 `LaunchRevenueRecycled` 分开表达普通交易新收入和发行仓位回流；`LpRewardsDonated`、销毁和领取另有独立事件。
- 路由表明确 Core 是 COOK 唯一交易/报价入口、Executor 只是授权目标、PositionManager 仅用于外部 LP，并列出不支持能力。

## 验证结果

- `forge fmt --check` 通过；V1.8/T04 修复后的 Solidity 全量回归 243 passed、0 failed、3 个未配置 RPC 的外部链用例按设计跳过。
- Python 独立参考模型 14 passed；Node 部署/ABI 测试 13 passed；ABI 一致性检查通过。锁定 Foundry 1.8.3 的 Anvil smoke 留给 T05 最终门禁。
- `forge build --sizes --skip test` 通过：CookCore runtime 22,829 B，低于项目 23,000 B 门禁 171 B；CookFactory 21,486 B、CookSwapExecutor 12,118 B、CookToken 8,076 B。
- ABI 已在最终 Interface 上重新生成；新增查询、`InvalidFill`、`ZeroNetOutput` 均可解码，废弃的 `FeatureNotImplemented` 不再出现。

I11 关闭代表 I01–I11 正式实现交付完成，不代表 P1/G2 已通过。T03/T04 已另行留证；T02 公共测试网全周期与 T05 攻击面/压力验证仍须完成后才能关闭 G2。
