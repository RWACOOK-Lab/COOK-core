# I05 交易与收费

状态：P1 已完成；日期：2026-09-17。I05 将 P0 已验证的回滚预演、部分成交收费和累计分账接入正式 `CookCore`，普通用户只调用 Core 的 exact-input 接口。

## 执行边界

- `CookCore.previewExactInput`、`exactInput` 与 `batchExactInput` 是用户交易 seam。PoolKey、费率、token 排序与 hookData 均取自已登记市场，调用者不能替换；不提供 exact-output 或原生币输入入口。
- `CookSwapExecutor` 是 Core 固定的 V4 locker/结算适配器。用户仍调用 Core，但 ERC-20 allowance 必须授予 `core.swapExecutor()`；Executor 只接受 immutable Core 调用，unlock callback 只接受 immutable PoolManager。
- 每笔真实交易先通过独立 unlock 回滚预演。买入预演以扣除最大手续费后的净池输入执行，卖出以 MEME 毛输入执行；真实执行逐项核对实际输入、净输出和执行后价格，状态变化导致不一致则整笔回滚。
- Batch 对每项按当时最新池状态重新预演，使用同一付款人；任一项失败会恢复此前所有池、余额、allowance 和用途账变化。
- 其他 Router 即使能调用 PoolManager，也缺少 Core 的执行 marker，Hook 会拒绝；外部 LP 加减仓回调不收 COOK 交易费。

## 部分成交与费用结算

- 买入的 `actualAmountIn` 是用户总支出，等于实际池输入加 COOK 费用；价格限制导致部分成交时，`unusedAmountIn` 从未离开付款人。
- 卖出的 `actualAmountIn` 是实际 MEME 输入，池的配对资产毛输出拆为用户净输出和 COOK 费用；最小输出校验使用用户净收到数量。
- Hook 在 PoolManager unlock 内先把手续费信用铸成 Core 的 ERC-6909 claim，避免首买结算前 PoolManager 尚无配对资产余额。Executor 精确结算用户实际输入后，买入路径先让受信 CookToken 输出更新真实 holder 供应，再由 Core 销毁 claim、提取配对 ERC-20 并记录负债；卖出路径在 MEME 输入更新供应后先记录费用，再转出不受信的配对资产输出。任一步失败全部回滚。
- 手续费使用累计总额计算五项 entitlement 差量：LP 30%、平台 10%、holder / buyback / Dev 合计 60% 且 buyback 至少 20%，不可分配的 raw unit 保存在 `tradeSplitReserve`。无有效 holder，或同一时间戳刚因供应跌破奖励流首次预算供应基准 1% 清退 holder 预算时，本次 holder 差量转入同市场 buyback；同一配对资产的全部市场负债继续由汇总资产覆盖检查约束。

## 部署与接口注意事项

部署顺序增加一个固定适配器：先预计算 Hook/Core 地址，部署绑定该地址与 PoolManager 的 `CookSwapExecutor`，再以 Executor 地址构造 Core，最后部署 Factory。Factory 构造时会验证 Core、Executor 与 PoolManager 的双向绑定，错误组合不能完成部署。

前端报价后提交交易时，应把配对资产（买入）或 CookToken（卖出）授权给 `core.swapExecutor()`，而不是授权 Core。Executor 不提供任意用户交易入口，也不会保留余额。

## 验收

`test/integration/CookCoreTrading.t.sol` 当前共 13 项真实 PoolManager 集成测试，覆盖：

- 无状态预演与紧随其后的真实结果逐字段一致；
- 首买、买卖双向费用、全额/部分成交、未用输入留在付款人；
- 1% / 2% / 3% 三档费率、两种 token 排序及双向交易；
- 9→10 raw 累计分账反例，储备由 4 raw 恢复为 0；
- 两项 batch 即时重报价、成功执行及后项失败导致全批回滚；
- deadline、零输入、零收款人、最低净输出及非受信 Router 失败；
- 观察初始化、双排序 swap、外部 LP 和发行仓位结算写入，以及零流动性后的完整窗口恢复；
- 固定 Foundry v1.8.3 下，V1.6 holder 供应基准保护后的单笔复核值为 `709,188 gas`，低于校准后的 725,000 门禁；两项 batch 仍低于 1,350,000 门禁。V1.7 不新增状态字段，锁定工具链下最终 gas 留给 T05 重测。

I05 完成时，`forge build --sizes --skip test` 测得 CookCore runtime `22,489 B`，低于 D07 的 `23,000 B` 项目门禁；CookSwapExecutor runtime `9,104 B`。当时全量 Solidity 回归为 124 项通过、2 项因未配置 RPC 跳过。I06 已把 holder collecting 预算接入 O(1) 小时释放、空窗转回购与 holder 权益分发，I07 已继续完成 LP 时间奖励与外部 PositionManager 仓位接入。
