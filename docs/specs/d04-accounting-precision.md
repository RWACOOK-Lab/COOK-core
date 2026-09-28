# D04 账务与精度规格

状态：2026-09-28 按 D08 更新；初始日期：2026-09-16。本文固定配对资产手续费和 holder 分红的整数语义。历史 `RewardAccountingModel` 仍覆盖 V1.8 的 LP 小时预算，但它不是当前 CookCore 的存储布局；当前 LP 规则见 [D08](d08-creator-lp-rewards.md)。

## 分账与用途隔离

每池、每种配对资产独立记账。交易手续费固定按 LP 30%、平台 10%、holder/回购/Dev 合计 60% 分配，后三项为创建时固定的整数百分点；回购权重必须至少为 20%，holder 与 Dev 的合计因此不超过 40%。

小额收入使用累计口径，而不是逐笔分配：

```text
entitlement[i] = floor(cumulativeTradeFees * weight[i] / 100)
newAllocation[i] = entitlement[i] - previousEntitlement[i]
splitReserve = cumulativeTradeFees - sum(entitlement[i])
```

因此累计收入从 9 raw 增加到 10 raw 时，默认 `30/10/30/20/10` 分账从 `2/0/2/1/0 + reserve 4` 变为 `3/1/3/2/1 + reserve 0`。拆成小笔不会永久损失任何用途份额。

发行仓位股币及 MEME 费用使用独立的 Creator 待领账本，不进入 holder、回购、Dev、平台或新 LP 预算。零额收益不推进 V4 仓位费用快照；正额收益结算后计入固定 Creator 的可领取余额。

## 小时状态机

holder 奖励流保留三段状态：

1. 当前小时归集预算；
2. 上一归集小时正在释放的预算及其累计已释放量；
3. 没有有效 holder 时需要转入回购的待处理余额。

预算在归集小时的下一小时按累计公式线性释放。新收入只进入它所在的自然小时，不延长旧预算期限。跨越任意数量的空小时都通过一次计算直接完成，不逐小时循环。

LP 的 30% 份额在每笔交易实际成交时按经过的价格段即时归属；没有成交的零活跃流动性空档没有 LP 收益，也不建立待重排储备。

holder 使用更严格的供应坍缩规则：没有有效 holder 时，新产生或到期的 holder 份额直接转入同市场回购预算。流首次形成未释放预算时记录当时的有效供应作为固定基准；余额变化先按旧供应结清已经归属的权益，若变化后供应为零或严格低于基准的 1%，再把当前归集、尚未释放和遗留储备全部转入回购，并在同一时间戳禁止新 holder 分账或凑整余数重新进入流。后续持仓进入和新增预算不得抬高既有基准；达到基准 1% 时保留预算，流清空后基准重置。后来恢复的 holder 只参与后续时间戳仍属于 holder 用途的新预算，不能由尘埃余额取得旧集合尚未赚得的补贴。已经写入 holder 指数的旧持有人权益不被转移。

LP 状态变化不追溯已完成的交易：新仓位不能取得加入前的费用，退出仓位保留退出前已赚得的 V4 费用。每个成交段的股币奖励通过 V4 `donate / feeGrowth` 写入当时活跃的仓位，CookCore 不保存外部 NFT 的份额账本。

## Holder 指数与余数

- 指数尺度 `K = 1e36`，累计指数使用 `uint256`；
- 最大有效 MEME 供应为 `10_000_000_000e18 = 1e28` raw，可放入 `uint96`；
- 每个账户有效余额使用 `uint96`，可领取整数金额使用 `uint128`；
- 个人 `scaledRemainder < K`，使用至少 `uint120`；
- 全局 `numeratorRemainder < eligibleSupply`，使用 `uint96`；
- 隔离后的全局 scaled reserve 在提取完整 raw unit 后仍 `< K`，使用至少 `uint120`。

每次余额改变前先结算旧余额。全局除法余数在有效余额组成改变前从当前指数隔离，不能随新供应分母重新解释并赠送给后来持有人；隔离储备凑满一个 raw 配对资产单位后，从 holder 已归属负债移回当前小时归集预算，等待下一小时重新释放。若该次组成变化使有效供应为零或触发上述 1% 供应坍缩，则这部分完整 raw 单位在余额更新后的回调中直接转入回购，不能在清退后重新形成可由残余供应承接的 holder 预算。个人余数在转账、卖光、零额领取和重复领取后仍保留。

固定排除集合在市场初始化时一次写定：CookCore、对应 PoolManager、CookFactory、CookToken 自身、零地址和销毁地址。没有运行期管理员增删入口；普通 Router、智能钱包和第三方托管地址不穿透排除。

## 位宽与失败语义

每池累计普通交易费与累计 Creator 发行仓位股币收益分别以 `type(uint128).max` 为上限；两者互不占用额度。各自到达上限后的下一笔同类正收入以明确错误整笔回滚，不能截断、饱和或转给平台。单项小时预算、用途余额和 Creator 待领余额也不得溢出各自的 `uint128` 范围。

在此边界下：

```text
maxReward * K < 2^256
```

且每个余额稳定区段的 `balance * indexDelta` 不超过该区段已分配奖励乘 `K`。生产实现必须使用完整精度乘除并在窄化前检查；不能依赖截断 cast。

同一配对资产的系统级不变量为：

```text
CookCore 实际资产 + V4 中已转入的费用资产
>= 所有池的未支付用途余额与已转入 V4 的 LP 权益
```

历史实验模型仍用 V1.8 的 LP 小时流验证当时的等式。当前实现的多池不变量由 `test/invariant/CookStatefulInvariant.t.sol` 验证：Core 的配对资产覆盖共享负债，每个 MEME 余额覆盖 Creator 的 MEME 待领额，Executor 不留资产。

## 验收证据

- `src/experiments/RewardAccountingModel.sol`
- `test/unit/RewardAccountingModel.t.sol`
- `src/experiments/HourlyReleaseMath.sol`
- `src/experiments/HolderIndexMath.sol`
- `test/integration/V4NativeRounding.t.sol`
- `tools/reference_model.py` 与 `test/reference_model_test.py`
