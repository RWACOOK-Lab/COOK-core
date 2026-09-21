# I01 公共配置、整数计算与接口

状态：P1 已完成；日期：2026-09-16。I01 把 G1 冻结的数值和接口从实验目录迁入正式代码 seam；`src/experiments` 不再是后续实现的依赖。

## 正式模块

- `src/types/CookTypes.sol`：PoolId 身份、执行状态、用途账本、小时状态、holder 账户和发行预览类型。金额默认使用对应资产 raw unit。
- `src/libraries/CookConstants.sol`：三档供应、三档交易费、固定 30%/10% 与可配置 60%、FDV/精度/tick/tail、小时、指数和回购参数。
- `CookIssuanceMath`：从供应、raw FDV、配对精度和 token 排序直接推导最近 spacing=60 tick、真实价格、单边区间、流动性、入池库存与销毁尾差。调用者不提供已对齐 tick。
- `CookFeeMath`：exact-input 买卖费、部分成交反解、最小单位向上取整和全额整数台阶。
- `CookRewardMath`：累计五项分账、发行收益三项分账、`uint128` 总收入门禁、O(1) 小时累计释放及 `K=1e36` holder 指数。
- `CookBuybackMath`：1 raw/10% 预算边界和双排序 Q64.96 内向限价。
- `ICookFactory`、`ICookCore`、`ICookToken`：D05 的三个外部 seam，并补齐单位、鉴权、错误和基础依赖查询语义。

这些库是正式合约 implementation 的内部 seam，不新增可部署合约，也不扩大前端接口。Factory 以后只调用一次发行预览；Core 以后只调用费用、奖励与回购结果，不要求调用者学习 V4 数学或中间状态。

## 固定失败语义

- 供应不是三档之一、配对精度不是 6/8/18、FDV 不在 10～10,000、用户价格区间非法、31 bps 偏差或 `1e12 raw MEME` 尾差超限时明确回滚。
- 交易费只接受 100/200/300 bps；零成交、超过预演成交量及卖出净输出为零明确回滚。
- holder/回购/Dev 使用整数百分点且合计必须为 60；回购至少 20%，holder 与 Dev 各不超过 40%。
- 每池累计入账超过 `uint128.max`、有效供应超过 `1e28` 或余数状态不满足 D04 上界时明确回滚，不截断。
- 所有窄化转换通过共享检查函数完成；发行价格使用完整精度乘除和有界整数平方根。

## 验收

`test/unit/CookProductionMath.t.sol` 不调用实验库生成期望值，固定并验证：

- 独立模型的 54 组供应 × FDV × 精度 × 排序 tick；
- 初始化库存守恒、31 bps 与 `1e12` 尾差门禁；
- F01 部分成交反例和 51 raw 全额整数台阶；
- 9→10 raw 累计分账、发行收益三路分账、小时边界和 holder 小数；
- 回购预算边界和双排序精确限价；
- 1,000 轮收费守恒 fuzz，以及非法费率、权重和累计范围失败路径。

I01 只交付正式基础，不代表 CookToken、CookCore 或 CookFactory 已实现。下一步按依赖并行进入 I02 与 I03。
