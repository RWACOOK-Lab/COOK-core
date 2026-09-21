# COOK 协议参考核验

核验日期：2026-09-15。本文为产品设计文档的依据补充，区分「上游已经提供的能力」「COOK 的设计推论」「进入实现后仍须验证的组合」。只引用协议作者的文档、白皮书、源码或官方提案；不代表 COOK 已完成实现、仿真或审计。

## 1. 参考协议如何使用

| 参考 | 已核验的能力 | COOK 可借鉴的部分 | 不应直接照搬的部分 |
| --- | --- | --- | --- |
| Uniswap V4 | 官方 BNB Smart Chain 部署、共享 PoolManager、集中流动性、Hook、仓位费用账本 | 使用官方交易与资产结算底座；自建 COOK 产品规则 | V4 不自带 COOK 分红、回购规则，也不自带 TWAP 观察历史 |
| Doppler Multicurve | 通过多段集中流动性布置发行库存；具备曲线数学库 | 简化为单条静态宽区间，借鉴库存与价格区间计算 | 多阶段拍卖、迁移、治理及旧版本外部加仓限制 |
| Doppler Rehype | Hook 费用收集、用途分配、回购、LP 再投入等模块 | 费用先记账再执行用途、分账与资金隔离的结构 | Rehype 的费率、受益人、回购目的地址等不是 COOK 默认规则 |
| Doppler FeesManager | 按 PoolId 累计费用与受益人份额计算领取额 | 固定受益人的累积权益及主动领取 | 固定份额受益人不能直接替代动态 MEME 持有人或活跃 LP |
| Synthetix StakingRewards | 奖励速度、奖励期限、每单位份额累计奖励的模式 | 线性释放与累计指数思路 | 质押产品、管理员配置、续期行为不能直接视为 COOK 的免质押分红 |
| OpenZeppelin ERC20 | 标准转账、铸造/销毁基础能力 | CookToken 的标准代币行为及真正减少总供应量的销毁 | ERC20 自身没有分红，需要 COOK 在余额变化前结算权益 |

来源：[Uniswap V4 架构](https://developers.uniswap.org/docs/protocols/v4/concepts/architecture)、[Doppler Multicurve 白皮书](https://www.doppler.lol/multicurve.pdf)、[Rehype 官方说明](https://github.com/whetstoneresearch/doppler/blob/main/docs/RehypeDopplerHookInitializer.md)、[FeesManager 源码](https://github.com/whetstoneresearch/doppler/blob/main/src/base/FeesManager.sol)、[Synthetix SIP-68](https://sips.synthetix.io/sips/sip-68/)、[OpenZeppelin ERC20 源码](https://github.com/OpenZeppelin/openzeppelin-contracts/blob/master/contracts/token/ERC20/ERC20.sol)。

LONG：本次凭讨论中的简称未能唯一确认具体官方项目、代码仓库与版本，因此不将它列为可核验的合约实现依赖。后续取得官方链接后，可补充具体功能对照；不能由二手文章倒推合约已具备某能力。

Stove：本次没有取得可核验的股币登记合约、正式 ABI、BSC 地址及资产兼容性清单。应将它们列为集成资料，不在设计稿中虚构接口或地址。

2026-09-16 产品确认：用户将在部署阶段提供上述正式资料。前期 Anvil 与测试网使用 mockSPCX，真实来源校验和资产接入回归移到生产发布前；测试资产不构成 Stove 兼容性的证明。当前安排见[产品确认记录](../product-clarifications.md)。

## 2. Uniswap V4：交易底座与合约边界

**已核验。** Uniswap 官方部署表包含 BNB Smart Chain（chain ID 56）的 PoolManager、PositionManager、Quoter、StateView、Universal Router 等地址。部署时应重新匹配网络、地址和具体版本，不能假定跨链同址。[官方 V4 部署表](https://developers.uniswap.org/docs/protocols/v4/deployments#bnb-smart-chain-56)

**2026-09-16 测试网补充核验。** 用户选用 Ethereum Sepolia（chain ID 11155111）作为公共测试网。官方部署表列出的 PoolManager 为 `0xE03A1074c86CFeDd5C142C4F04F1a1536e203543`，PositionManager 为 `0x429ba70129df741B2Ca2a85BC3A2a3328e5c09b4`，并包含该链的 Quoter、StateView、Universal Router 与 Permit2。这是官方页面核对记录，尚未完成 RPC 字节码、源码修订和合约绑定核验；上述后续工作属于 D02。测试使用 mockSPCX，正式 BSC 接入仍须独立回归。[官方 Sepolia 部署表](https://developers.uniswap.org/docs/protocols/v4/deployments#sepolia-11155111)

**已核验。** PoolManager 是多个池共享的管理合约；池以 PoolId 区分。PositionManager 把外部用户的仓位表现为 NFT，并校验所有者/授权者权限。零流动性变化也可用于结算仓位费用。[PoolManager 概念](https://developers.uniswap.org/docs/protocols/v4/concepts/poolmanager)、[PositionManager 源码](https://github.com/Uniswap/v4-periphery/blob/main/src/PositionManager.sol)

**COOK 设计推论。** 可由共享 CookCore 在官方 PoolManager 中持有发行仓位，通过自己的固定入口只领取费用、不减少发行流动性；外部 LP 仍由官方 PositionManager 管理。锁仓安全性来自发行仓位所有权和所有可达入口的约束，不能只依赖前端隐藏撤出按钮。

**已核验。** Hook 的返回差额可以改变交易的结算金额；beforeSwap 可影响指定数量一侧，afterSwap 只能追加非指定侧差额。因此买入在股币输入收费、卖出在股币输出收费有基础机制，但不能先按买入请求额扣费，再指望 afterSwap 退回部分成交多扣的股币。[V4 自定义记账](https://developers.uniswap.org/docs/protocols/v4/concepts/architecture)、[Hooks 源码](https://github.com/Uniswap/v4-core/blob/46c6834698c48bc4a463a86d8420f4eb1d7f3b75/src/libraries/Hooks.sol#L247-L315)

**V1.3 已确认取舍。**保留普通交易部分成交，接受更复杂的执行方案。候选路线是受控回滚预演确定实际输入，再定费并核对外层真实执行；不是已经验证的能力，需优先完成组合验证。官方 Quoter 可作为回滚报价机制参考，不能直接视为完整 Hook 收费实现。[V4Quoter](https://github.com/Uniswap/v4-periphery/blob/dce236d4e2057422d0791d9a973a58765eb46f65/src/lens/V4Quoter.sol)

**产品约束。** 「V1 只支持 exact-input」是 COOK 选择，不是 V4 的限制。若不支持 exact-output，必须由池的产品规则明确拒绝，不能仅从前端移除入口。必须区分 COOK 手续费、V4 LP fee、V4 protocol fee 和路由费用。V4 protocol fee 有独立机制，LP fee 设为零也不能据此永远承诺底层所有费用均为零。[ProtocolFeeLibrary 源码](https://github.com/Uniswap/v4-core/blob/main/src/libraries/ProtocolFeeLibrary.sol)

## 3. 单边静态宽区间的曲线

**数学依据。** 以「每枚 MEME 值多少股币」统一价格口径，设初始价格为 \(P_0\)、发行远端价格为 \(P_b>P_0\)、实际放入发行仓位的库存为 \(N_{pool}\)、固定流动性为 \(L\)。在该区间内，集中流动性资产关系为：

\[
L=\frac{N_{pool}}{1/\sqrt{P_0}-1/\sqrt{P_b}},\qquad
x(P)=L\left(\frac{1}{\sqrt P}-\frac{1}{\sqrt{P_b}}\right),\qquad
y(P)=L\left(\sqrt P-\sqrt{P_0}\right)
\]

其中 \(x\) 是仓位剩余 MEME，\(y\) 是该仓位持有的股币本金。在 \(P=P_0\) 时，\(x=N_{pool},y=0\)，对应单边 MEME 启动。[Uniswap SqrtPriceMath 数量差公式](https://github.com/Uniswap/v3-core/blob/main/contracts/libraries/SqrtPriceMath.sol)、[V4 Pool 仓位计算](https://github.com/Uniswap/v4-core/blob/main/src/libraries/Pool.sol)

**由上述关系整理得到的 COOK 展示公式。** 令 \(\alpha=(N_{pool}-x)/N_{pool}\)、\(\kappa=\sqrt{P_0/P_b}\)，则：

\[
P(\alpha)=\frac{P_0}{[1-\alpha(1-\kappa)]^2},\qquad
Q(\alpha)=\frac{N_{pool}P_0\alpha}{1-\alpha(1-\kappa)}
\]

\(Q\) 为净进入该发行仓位的股币本金。远端足够远时，\(\kappa\approx0\)，得到易读近似：

\[
P(\alpha)\approx\frac{P_0}{(1-\alpha)^2},\qquad
Q(\alpha)\approx N_{pool}P_0\frac{\alpha}{1-\alpha}
\]

需要在主设计稿保留的限制：

- 这是有限区间，\(\alpha\to1\) 时精确价格趋于有限的 \(P_b\)，不能把宽区间近似的发散当作真实边界。
- 这些公式描述发行仓位库存关系；外部 LP 参与后，\(Q\) 不能用作全市场净买入量报价公式。前端交易报价应使用真实池状态。
- \(\alpha\) 是发行仓位净售出比例，不是总供应量销毁比例，也不是简单的钱包流通率。回购也会改变该仓位库存。
- 创建者从 2,100 万、10 亿、100 亿三档中选择供应量 N，再输入初始 FDV；目标初始价格为 V₀ / N，实际 P₀ 需对齐合法边界。舍入销毁后可能有实际入池量小于 N；用输入 FDV 替代实际初始 FDV 时，应注明忽略对齐与尾差。三档不改变曲线结构，但实际价格、流动性与远端价格比需要重算。
- 公式采用人类可读单位。实际 tick 采用 token1/token0 的最小单位比，必须转换精度、处理 Token 排序，并对齐合法 tick；MEME 为 token1 时价格方向相反。[TickMath 源码](https://github.com/Uniswap/v4-core/blob/main/src/libraries/TickMath.sol)

**已核验的参考边界。** Doppler 的 Multicurve 库提供资产份额、区间与仓位计算；但旧 MulticurveInitializerHook 的 beforeAddLiquidity 限制调用者必须是 initializer。这与 COOK 开放外部 LP 冲突。因此只借鉴曲线/初始化数学，不把整套旧 Hook 当作产品底座；当前仓库已将该旧合约移入 legacy 目录。[Multicurve 库](https://github.com/whetstoneresearch/doppler/blob/main/src/libraries/Multicurve.sol)、[旧 MulticurveInitializerHook](https://github.com/whetstoneresearch/doppler/blob/main/legacy/src/initializers/UniswapV4MulticurveInitializerHook.sol)

**边界与反向恢复。** 上边界处 MEME 耗尽意味着该仓位不能继续向买方提供 MEME；它仍持有股币，可以在价格重新进入区间时承接持有人卖回 MEME。下边界的情况相反。原仓位无需迁移或重新注资即可随反向交易恢复双资产状态；实际成交仍需满足可达流动性和用户价格限制。不能将当前有效流动性为零直接解释为永远不可交易。[Uniswap v3 白皮书第 2 节及 2.1 节](https://app.uniswap.org/whitepaper-v3.pdf#page=2)、[V4 跨 tick 交易路径](https://github.com/Uniswap/v4-core/blob/main/src/libraries/Pool.sol)

**全区间 LP。** COOK 允许外部用户选择全区间或任意合法指定区间。“全区间”由同池 tickSpacing 对应的 minUsableTick / maxUsableTick 确定，是有限范围；它不是突破 V4 价格极限的额外流动性承诺。若发行仓位的涨价方向边界已是最远合法 tick，其他 LP 也不能延伸至该边界之外。[V4 TickMath](https://github.com/Uniswap/v4-core/blob/main/src/libraries/TickMath.sol)

**边界阈值推论。** 令 R = P_b / P₀，则发行仓位 MEME 恰好耗尽时，股币本金 Q_end = N_pool × √(P₀ × P_b) = 实际初始 FDV × √R。该式由前述有限区间公式直接代入净库存减少比例为 1 得到，是理论本金阈值，不是成交量或概率估计。应按三档发行量和实际部署参数验证，不能直接断言“几乎不可能售罄”。

## 4. 按小时释放给活跃 LP：成立条件与待验证项

**已核验。** donate 将资产记入调用时有效流动性的费用增长，使用当时的 slot0.tick；有效流动性为零会回滚。官方接口明确提醒 donate 可被临时加仓抢分，且 tick 边界的归属应使用池记录的 tick。[IPoolManager 的 donate 说明](https://github.com/Uniswap/v4-core/blob/main/src/interfaces/IPoolManager.sol)

**COOK 设计推论。** 对第 \(h\) 小时收集的 LP 预算 \(B_h\)，在下一小时线性释放，可先写出应有权益：

\[
dR_j(t)=r_{LP}(t)\frac{L_j^{active}(t)}{L^{active}(t)}dt
\]

也就是按「释放时的有效流动性份额 × 持续时间」分配，而不是按手续费发生时的 LP 快照或钱包余额分配。若两次操作之间价格、流动性不变，可把这段时间到期的总额在下一次操作前 donate，由原有活跃集合获得。

这要求以下完整顺序，仍属于待实现和验证的工程方案：

1. 每次 swap、加仓、减仓之前，先结清上一时点至当前的到期 LP 奖励，再改变价格或仓位。先加仓再 donate 会让新仓位领取加入前的奖励；先成交再 donate 会把旧时间段奖励给成交后的价格区间。
2. COOK 自己触发的回购、初始化、发行仓位费用领取等路径也必须遵循同一时序。V4 Hooks 库会跳过由该 Hook 自己发起操作的对应回调；不能假设自调用会自动再次执行 beforeSwap/beforeModifyLiquidity。[Hooks 自调用规则](https://github.com/Uniswap/v4-core/blob/main/src/libraries/Hooks.sol)
3. 同一时间戳加仓再撤出，理论上没有经过释放时间，但能否彻底阻止闪电份额抢领，仍须对直接调用、批量操作、跨 tick、多个池、内部回购及回调重入组合验证。
4. 到期时没有有效 LP，不可直接 donate。必须保留预算并按明确规则延后释放，不能把这笔钱丢弃或转给第一个恢复 LP 的人作为历史一次性奖励。
5. 跨小时要按各预算原定时间切分；长时间无人交互后，不能逐个空小时无限循环。实现应采用有界状态推进或可证明等价的汇总计算，并覆盖多年闲置后首次操作的 gas 上界。
6. 发行仓位分得的收益在实际领取后再进入三个玩法，不能重新进入 LP 预算，避免循环分配。外部 LP 的费用仍由其仓位权利领取。

因此，「使用 V4 原生费用账本」已经有协议依据；「COOK 下一小时按时间正确分配到所有活跃 LP」还没有现成协议保证，不应在产品文档写成已经验证的能力。

**原生舍入限制。**V4 在 donate 和仓位领取中向下取整；领取后推进费用快照，不保留全部个人小数。V1.3 接受这一规则，限定收益为实际可领取值，COOK 不补足尾差，也不将残留视为平台收入。发行仓位公开领取前先推进奖励，两种资产可领取整数金额都为零时不进行费用 poke；正额领取仍可能产生尾差。[Position.update](https://github.com/Uniswap/v4-core/blob/46c6834698c48bc4a463a86d8420f4eb1d7f3b75/src/libraries/Position.sol)

## 5. 分红指数和手续费分账

**已核验。** Synthetix SIP-68 说明了奖励期限、奖励速度与每单位份额累计奖励，并记录过极端奖励率造成溢出的问题。COOK 可借鉴这个数学模式；此次原 StakingRewards 仓库路径读取失败，所以具体代码版本需在实现选型时重新定位，不声称已读到可直接复用的当前文件。[SIP-68](https://sips.synthetix.io/sips/sip-68/)

**COOK 设计推论。** 若某时间段释放股币 \(\Delta D\)，有效持有量总和为 \(S_{eligible}>0\)，全局每枚 MEME 的奖励指数增加：

\[
\Delta A=\frac{\Delta D}{S_{eligible}},\qquad
\Delta R_i=b_i^{eligible}(A-A_i)
\]

对发送者与接收者先结算旧余额历史权益，再改变余额与各自基准；不能让新买入的 MEME 补领买入前收益。池/PoolManager、协议库存及回购中间持币应按产品定义排除。必须检查大额中间余额、微小分母、尾差、零有效持有量，以及转账不经过交易入口的情况。

**已核验。** Doppler FeesManager 维护每池累计费用和固定受益人份额，并按自上次结算后的增量计算领取额。可参考 Dev/平台以及发行仓位收益再分配的账目结构；它的份额模型不能直接解决转账中的动态持有人权益。[FeesManager 源码](https://github.com/whetstoneresearch/doppler/blob/main/src/base/FeesManager.sol)

**已核验。** Rehype 将费用用途分成回购、受益人和 LP 等部分，也包含特定费率安排、协议份额和转换路径。COOK 只借鉴可组合的分账结构，不继承这些经济参数，也不能将发送到 buybackDestination 自动等同于减少 totalSupply。[Rehype 源码](https://github.com/whetstoneresearch/doppler/blob/main/src/dopplerHooks/RehypeDopplerHookInitializer.sol)

## 6. 回购保护、TWAP 与真正销毁

**已核验。** V4 基础池取消了 V2/V3 内建的预言机，由 Hook 提供可选实现。COOK 若写「按 30 分钟 TWAP 限制回购价格」，架构就必须包含自己记录价格观察的职责，不能只读当前池价冒充 TWAP。[V4 白皮书第 6.3 节](https://app.uniswap.org/whitepaper-v4.pdf)

**参考与推论。** 可参考 V3 Oracle 的累计 tick 和观察环形缓冲区。统一成股币/MEME 价格后，时间加权平均 tick 对应几何平均价格。V3 的累计逻辑本身不排除零流动性，因此不能直接把有累计值当作 COOK 的有效历史。V1.3 明确要求连续 1,800 秒可查询且无持续正时间的零活跃流动性；断档后重新积累，不能即时价兜底。排序和取整方向须统一，TWAP 不自动消除价格操纵。[V3 Oracle 源码](https://github.com/Uniswap/v3-core/blob/main/contracts/libraries/Oracle.sol)

对「每 5 分钟最多一次、每次固定尝试预算 10% 且非零目标最低支出 1 raw、价格偏差阈值、观察窗口、单次输出底线」等数值，上游协议没有替 COOK 证明经济合理性。初版 1% 最低支出在 2026-09-18 经济复核中被证实会与当时 0.5% 限价深度冲突，现已修订；补充反例又促使起始价冲击上限收紧到 0.25%。所有参数仍应在仿真与 BSC fork 验证中检查低深度、低交易量、冷却占用、连续多轮和长期停滞场景。LP 区间的 tickSpacing 不应用于向外放宽回购价格限制。

**已核验。** OpenZeppelin ERC20 的销毁路径会减少账户余额和 totalSupply；单纯转给 dead 地址仍只是转账。CookToken 应在回购交割后使用真正销毁语义，并在销毁导致有效分红供给变化前结算历史权益。[ERC20 源码](https://github.com/OpenZeppelin/openzeppelin-contracts/blob/master/contracts/token/ERC20/ERC20.sol)、[ERC20Burnable 扩展](https://github.com/OpenZeppelin/openzeppelin-contracts/blob/master/contracts/token/ERC20/extensions/ERC20Burnable.sol)

**已核验。** FullMath 提供高精度乘除及明确的向上取整能力，适合比例分账和价格数量换算；其能力不等于可以省略 COOK 的输入上限、预算守恒与尾差归属设计。[V4 FullMath 源码](https://github.com/Uniswap/v4-core/blob/main/src/libraries/FullMath.sol)

## 7. 进入实现前应锁定的证据

本次查阅时，上游主分支快照为 Uniswap v4-core `46c6834698c48bc4a463a86d8420f4eb1d7f3b75`、v4-periphery `dce236d4e2057422d0791d9a973a58765eb46f65`、Doppler `5754c7ee01f1bdbd6f07c62be721e1223b725ecd`。这些是阅读时的源码快照，不等于 BSC 已部署字节码对应的修订。部署集成仍须核验实际版本与地址。

优先验证的组合是：双向股币收费及部分成交；原生 V4 费用与 COOK 费用的展示；所有价格/流动性变化前的 LP 时间结算；Hook 自调用；跨小时和长时间空闲；转账分红结算；发行库存尾差；无有效持有人/LP 时预算处置；回购观察数据与极低深度；跨市场共用同一股币时的账目隔离。

本次只完成资料核验和设计推论，没有写入 Solidity、运行链上仿真、核验 Stove 登记合约或证明 COOK 整体经济模型。

V1.3 的问题、已确认选择、各合约公式和数值检查见[设计复核记录](../reviews/design-final-review.md)；主设计与该记录共同标明仍需验证的执行关卡。
