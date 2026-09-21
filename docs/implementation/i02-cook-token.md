# I02 CookToken

状态：P1 已完成；日期：2026-09-16。I02 实现每个市场唯一的固定供应 ERC-20 与 holder 权益状态，不包含链上图标、链接、资料 URI 或可变元数据入口。

## 实现边界

- 构造时只向 CookFactory 铸造一次，并只接受 D03 的三档供应；部署后没有 mint、管理员、暂停、黑名单或动态排除入口。
- 实现标准转账、授权转账、无限授权、普通持有人销毁，以及 Core 只能销毁自身真实余额的 `burnFromCore`。两种销毁都减少 `totalSupply`。
- 固定排除零地址、销毁地址、Token、Core、Factory 和 PoolManager；有效供应用 `uint96` 独立维护，普通 Router、智能钱包与托管地址不穿透。
- 余额组成改变前先调用 Core 推进旧时间状态，再结算转出/转入账户；自转和零额转账仍推进 Core，但不改变有效供应。
- Token 独占全局 `K=1e36` 指数、全局除法余数、隔离 reserve、个人 checkpoint、可领取额和个人余数。个人余数在清仓与重新进入后保留；全局余数在有效余额组成改变前隔离。
- `ICookTokenAccounting` 与 `ICookCoreTokenCallbacks` 是 Core/Token 内部 seam；用户 ABI 仍以 `ICookToken` 的转账、销毁、查询和领取为主。

领取从 Token 的 `claimDividends()` 进入：Core 先要求 Token 消耗指定 holder 已记录权益，再减少 holder 负债并支付配对资产。任一步失败会原子回滚，不存在先付款后记账窗口。

## 验收

`test/unit/CookToken.t.sol` 共 8 项测试，覆盖：

- 名称、符号、18 位精度、单次初始铸造和固定排除集合；
- 普通/授权/无限授权转账、零额、自转和两种真实销毁；
- 转账前旧余额结算、新余额只参与未来分配；
- 清仓再进入不丢个人小数；
- Core-only 分配、消费与销毁权限，以及零地址和余额不足失败路径。

I02 只负责 holder 权利记录。I05 已接入交易预算，I06 已完成配对资产预算的小时归集、释放、holder 空窗转回购与真实领取，I07 已完成独立的 LP 时间奖励与外部仓位接入。
