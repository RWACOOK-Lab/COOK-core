# I03 CookCore 基础

状态：模块已实现；2026-10-08 更新手续费收款规则，新增回归结果以本轮验收为准。I03 建立共享 Core 的市场身份、资产托管和调用控制；交易、发行仓位结算与回购执行仍按 I05/I08/I10 分阶段接入。

## 市场与权限

- 只有固定 CookFactory 可登记市场；Token 必须回报同一个 Factory、Core 和 PoolManager。
- 登记固定 PoolId、配对资产、交易费、三项玩法权重、发行 tick/盐、Token 排序和 Dev 收款地址。Token 或 PoolId 均不得重复，Dev 不由创建者身份覆盖。
- PoolManager 回调通过 `executionState + activeExecutionToken` 绑定正在执行的市场和动作；非 PoolManager、错误状态和嵌套执行均拒绝。
- Token 回调只接受已登记 Token。余额变化回调只保留推进 holder 账务的内部钩子，不在回调中付款、donate、swap 或 unlock。

## 资产与用途隔离

- 每市场分别保存 LP、平台、holder、回购、Dev 和 reserve 窄位宽账本；相同配对资产的多个市场也不能读取或支付彼此用途余额。
- 每种配对资产额外汇总未支付负债；新增用途负债前检查 Core 实际余额足额，误转资产不会自动成为任一市场预算。
- holder 预算分配后从 collecting 转为 Token 已记录的 holder liability；领取时先消耗 Token 权利，再减负债，最后转账。
- Dev 支付登记时的固定 `devRecipient`；平台交易费由 `claimPlatformTradeFees(token)` 支付给 Factory 当前 `tradeFeeRecipient`。任意人可触发，但不能传入收款地址。Core 不保存重复收款状态，也没有收款地址构造参数。
- 所有外部付款使用 checks-effects-interactions 和全局重入锁，兼容返回 `true` 或无返回值的 ERC-20，失败整笔回滚。

## 验收

`test/unit/CookCoreBase.t.sol` 及相关集成回归须覆盖：

- 登记身份、排序、权重、Factory 鉴权、Token/PoolId 唯一性和错误 PoolManager；
- 创建者与指定 Dev 分离、当前交易费地址支付、第三方触发，以及全局换址后多市场历史费用支付给新地址；
- 同配对资产双市场用途隔离、汇总负债和无资产垫底时拒绝入账；
- 伪造 Token 回调拒绝；零有效供应时回收的 holder 全局余数转入回购且总负债不变；holder 权利先消费后付款由 I06 的真实领取集成测试覆盖；
- PoolManager 执行 marker 和恶意配对资产付款重入。

当前 Factory-only 的池初始化、正式 exact-input 交易、Creator 发行仓位结算与回购都已接入 Core；相关支付与调用边界须在本轮全量回归及完整 fork 生命周期中组合验证。
