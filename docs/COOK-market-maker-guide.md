# COOK V1.8 做市商协议与经济机制手册（历史版本）

> 本文中的 LP 小时释放、发行仓位收益三路回流及 MEME 收益销毁属于 V1.8 历史规则。当前 D08 已改为 LP 交易时逐段归属、发行仓位股币/MEME 收益归固定 Creator。请以 [D08 Creator 初始 LP 收益权](specs/d08-creator-lp-rewards.md)和[当前产品设计](COOK-contract-product-design.md)为准；下文历史图表不能作为当前收益预测。

> 本文用于解释 COOK 市场的定价、库存、费用、LP 收益、回购与执行边界，不构成收益承诺、价格保证或审计结论。

COOK V1 是运行在官方 Uniswap V4 `PoolManager` 上的股币报价 MEME 市场。每个市场由一种 MEME 与一种经 COOK Registry 允许的 Stove 股币组成。MEME 一次性固定供应，几乎全部放入由 `CookCore` 永久持有的单边集中流动性发行仓位；外部 LP 可以在同一池中自由建立和撤出自己的仓位。

对做市商而言，COOK 与普通 V4 池最重要的差异是：

1. canonical 池的 V4 原生 LP fee 固定为 `0`；
2. 用户买卖另收 1%、2% 或 3% 的 COOK 股币侧费用；
3. 其中 30% 按“本小时归集、下一小时线性释放”的方式通过 V4 `donate / feeGrowth` 奖励活跃 LP；
4. 所有 COOK 用户交易必须走 `CookCore.exactInput`，外部套利者没有绕过 COOK 费的直接池交易路径；
5. 锁定发行仓位会长期与外部 LP 共同承担库存和价格变化，并分享 LP 奖励；它取得的奖励会再次回流 holder、回购和 Dev，而不是由平台取走；
6. 回购是受 TWAP、单次冲击、冷却和收入代际约束的公开触发买单，不是定时、定额或无条件托底。

## 阅读导航

- [1. 做市决策摘要](#1-做市决策摘要)
- [2. 市场身份与不可变参数](#2-市场身份与不可变参数)
- [3. 价格、tick 与精度换算](#3-价格tick-与精度换算)
- [4. 发行机制与库存曲线](#4-发行机制与库存曲线)
- [5. 用户交易、费用与套利摩擦](#5-用户交易费用与套利摩擦)
- [6. LP 收益如何形成](#6-lp-收益如何形成)
- [7. Holder 分红与做市库存的机会成本](#7-holder-分红与做市库存的机会成本)
- [8. 回购流：可观察买盘，但不是托底](#8-回购流可观察买盘但不是托底)
- [9. 外部 LP 的区间与策略选择](#9-外部-lp-的区间与策略选择)

## 1. 做市决策摘要

| 问题 | COOK V1 的答案 | 对做市的含义 |
|---|---|---|
| 初始发行 | 一次性固定供应，三档可选；无团队代币预留 | 初始可售库存来自锁定发行仓位，不存在管理员后续增发稀释 |
| 初始价格 | 由初始 FDV / 供应量得到，再对齐 tickSpacing = 60 | 必须使用预览后的实际 tick、价格与库存，不能只用创建者输入值 |
| 发行曲线 | 单边 MEME、从初始价格向 MEME 涨价方向延伸至最远合法边界 | 早期发行仓位类似静态连续卖单；越接近远端，边际深度的经济表现越极端 |
| 发行本金 | 仓位由 Core 持有，正式 ABI 不提供减仓或撤本入口 | 买入后进入发行仓位的股币本金也被锁定，不是回购资金或协议可领取收入 |
| 外部 LP | 无许可，可用官方 V4 PositionManager 自选合法区间，可撤本 | 外部 LP 与发行仓位共享当前活跃流动性、库存变化和 LP 奖励 |
| 原生池费 | `fee = 0` | 外部 LP 不获得普通 swap fee；主要协议化 LP 收益是 COOK 费用的 30% |
| COOK 交易费 | 买卖均在股币侧收取 1% / 2% / 3% | 套利、再平衡和库存对冲的成本高于零费 V4 池，且买卖口径不对称 |
| LP 奖励 | 本小时归集，下一小时线性释放给当时活跃流动性 | 收益有延迟；价外仓位不参与；不能只看累计成交量估算当期可领费用 |
| LP/holder 二选一 | LP 中的 MEME 由系统地址持有，不参加 holder 分红 | 同一份 MEME 不能同时获得钱包 holder 分红和 LP 奖励 |
| 回购 | 任何人可触发，目标为预算的 10%，受价格和时间门禁约束 | 存在可观察但不保证发生的协议买流；不能按固定日程计入基础收益 |
| 路由 | 仅支持 Core exact-input；授权给 `swapExecutor()` | 原始 V4 Quoter 不含 COOK 费；直接 PoolManager/其他 Router 不可作为正式交易路径 |
| 参数治理 | 旧市场无改费率、改玩法、改 Dev、增发、解锁发行本金或管理员暂停入口 | 参数风险在创建时固化；错误配置无法通过运营角色事后修复 |

### 1.1 一个最容易误判的资金关系

做市模型必须把以下三类资金分开：

- **发行仓位本金**：初始化 MEME，以及交易后留在仓位中的 MEME/股币组合。它随 AMM 交易换仓，但没有撤出路径。
- **发行仓位收益**：该仓位从 V4 `feeGrowth` 获得的可领取奖励。只有这部分能通过 `settleLaunchPosition` 回流玩法。
- **Core 用途预算**：COOK 交易费分账形成的 holder、LP、回购、Dev、平台负债。它们按池隔离，并由实际配对资产背书。

例如在只有发行仓位的简化场景中，用户净向池投入 100 股币买走 MEME，这 100 股币是锁定仓位的本金变化，不会自动成为 100 股币回购预算。只有这笔用户交易另行产生的 COOK 费，及发行仓位后来实际取得并结算的 LP 奖励，才进入用途账本。

## 2. 市场身份与不可变参数

每个 canonical 市场固定为：

```text
currency0      = min(MEME address, pairedAsset address)
currency1      = max(MEME address, pairedAsset address)
fee            = 0
tickSpacing    = 60
hooks          = CookCore
poolId         = keccak256(canonical PoolKey encoding)
```

创建后以下参数不可修改：

- MEME、配对股币与 PoolId；
- COOK 交易费率：100 / 200 / 300 bps；
- holder、buyback、Dev 权重；其中三者之和为 60，buyback 至少为 20；
- Dev 收款地址；
- 发行仓位 ticks、salt 与初始 liquidity；
- MEME 初始供应档位和初始实际价格。

固定份额为 LP 30%、平台 10%；剩余 60% 由创建者配置：

$$
w_{L}=30\%,\quad w_{P}=10\%,\quad
w_{H}+w_{B}+w_{D}=60\%,\quad w_{B}\ge20\%.
$$

做市前至少交叉核验：

1. `Factory.isCookToken(token) == true`；
2. `Factory.poolIdOf(token) == Core.market(token).poolId`；
3. `Core.computePoolId(token, pairedAsset)` 与上述 PoolId 相同；
4. `Core.launchPosition(token).initialized == true`；
5. PoolKey 的 `fee`、`tickSpacing`、`hooks` 与 canonical 配置完全相同；
6. `Core.poolManager()`、`Core.swapExecutor()`、Factory/Core 的相互绑定与正式部署清单一致；
7. 配对资产 decimals 是本版允许的 6、8 或 18，并通过正式资产接入清单核验。

同一对资产可以在外部建立其他池，但其他池不自动继承 COOK 费用、分红、回购和标准市场身份。跨池做市时必须把 canonical COOK 池与外部池分别建模。

Asset Registry 是**创建时**的配对资产准入门槛，不是旧市场的实时暂停开关。当前 Core 的交易路径不会在每次 swap 时重新查询 Registry；资产后来被移出 Registry 会阻止它继续作为新市场的合法创建参数，但不会自动停止已经登记的市场。底层股币自身的暂停或转账限制仍可能使旧市场无法正常结算。

## 3. 价格、tick 与精度换算

### 3.1 原始 V4 价格

V4 的原始平方根价格始终表示 `token1 raw / token0 raw`：

$$
s=\mathrm{sqrtPriceX96},\qquad
r=\frac{\mathrm{token1}_{raw}}{\mathrm{token0}_{raw}}
=\left(\frac{s}{2^{96}}\right)^2
\approx1.0001^{tick}.
$$

设 MEME decimals 为 <var>d</var><sub>m</sub> = 18，配对股币 decimals 为 <var>d</var><sub>q</sub>。统一的人类报价方向定义为：

$$
P=\frac{\text{配对股币}}{\text{MEME}}.
$$

则：

$$
\boxed{
P=
\begin{cases}
r\cdot10^{18-d_{q}}, & \text{MEME 是 token0},\\[4pt]
\dfrac{10^{18-d_{q}}}{r}, & \text{MEME 是 token1}.
\end{cases}}
$$

这也是处理 `consultTwap`、价格限制和跨市场估值时必须采用的换向。`market(token).memeIsToken0` 是唯一可靠的分支依据。不能把原始 tick 直接当作“股币 / MEME”价格，也不能把所有金额先统一成 18 decimals 再提交链上。

### 3.2 区间仓位的资产数量

设原始价格的平方根为 √<var>p</var>，区间边界为 √<var>p</var><sub>a</sub> &lt; √<var>p</var><sub>b</sub>，仓位流动性为 <var>L</var>。忽略链上定点数缩放和整数舍入时：

$$
(x_{0},x_{1})=
\begin{cases}
\left(L\left(\dfrac1{\sqrt p_{a}}-\dfrac1{\sqrt p_{b}}\right),0\right),
& \sqrt p\le\sqrt p_{a},\\[10pt]
\left(L\left(\dfrac1{\sqrt p}-\dfrac1{\sqrt p_{b}}\right),
L(\sqrt p-\sqrt p_{a})\right),
& \sqrt p_{a}<\sqrt p<\sqrt p_{b},\\[10pt]
\left(0,L(\sqrt p_{b}-\sqrt p_{a})\right),
& \sqrt p\ge\sqrt p_{b}.
\end{cases}
$$

链上 `sqrtPriceX96` 需要带入 2<sup>96</sup> 缩放，并遵循 V4 `SqrtPriceMath` 的方向性舍入。该公式适合风险和库存模型；实际建仓数量必须使用与已部署 V4 版本一致的 periphery/数学库计算。

### 3.3 活跃流动性不是 TVL

在当前 tick <var>t</var>，只有满足 `tickLower <= t < tickUpper` 的仓位贡献活跃流动性。定义：

$$
L_{\mathrm{active}}(t)=\sum_{j} L_{j}\mathbf{1}_{t\in[t_{l,j},t_{u,j})}.
$$

相同名义价值的窄区间和宽区间仓位拥有不同的 <var>L</var>；奖励权重按 <var>L</var>，不是按美元价值、存入 MEME 数量或 NFT 数量。风险系统应分别记录：总 TVL、当前活跃 <var>L</var>、上下一个 initialized tick 的净流动性变化，以及本团队仓位的有效区间。

## 4. 发行机制与库存曲线

### 4.1 一次性固定供应

MEME 只允许以下初始铸造量：

$$
N\in\{21{,}000{,}000;\ 1{,}000{,}000{,}000;\ 10{,}000{,}000{,}000\}.
$$

Token 构造时一次性把全量铸给 Factory，此后没有 mint 入口。Factory 将实际可入池的 `pooledMeme` 转入 Core 建立单边发行仓位，极小的 `burnedTail` 真正销毁。创建者不获得免费 Token，创建交易也不包含首买。

初始目标价格由创建者输入的 FDV 决定：

$$
P_{\mathrm{request}}=\frac{V_{0}}{N},\qquad 10\le V_{0}\le10{,}000
\quad\text{枚配对股币}.
$$

合约将目标价格对齐到最近的合法 tick，等距时选择数值较大的 tick。实际结果满足：

- 实际 FDV 相对请求 FDV 的绝对偏差不超过 31 bps；
- 初始化尾差不超过 `1e12 raw MEME`，且不超过用户提交的 `maximumTail`；
- 实际价格同时落在用户提交的最小/最大 `sqrtPriceX96` 内；
- PoolManager 实际只消耗预览计算的 MEME 库存。

因此创建前应保存同一 creator、nonce 和参数对应的 `previewCreation` 结果，其中包含 `pooledMeme` 与 `actualInitialFdv`；创建后再用 `MarketCreated` 的 `initialSupply`、`initialSqrtPriceX96`、`initialTick`、`liquidity`、`burnedTail` 交叉核验。事件本身不直接包含 `pooledMeme` 或 `actualInitialFdv`。创建时还可按下式重建实际初始库存：

$$
\boxed{N_{\mathrm{pool}}=\mathrm{initialSupply}-\mathrm{burnedTail}
=\text{Token.totalSupply at launch}}.
$$

同一 creator 创建成功后 nonce 会递增，此时再次用相同参数调用 `previewCreation` 预览的是下一个预测 Token，不能用它替代已经保存的创建前预览。做市基准不能以 <var>V</var><sub>0</sub> / <var>N</var> 代替最终链上价格。

`CreationPreview.actualInitialFdv` 按所选初始供应 <var>N</var> 与对齐价格计算，用于检查相对用户请求 FDV 的 31 bps 偏差；初始化尾差销毁后的发行仓位库存估值则是 <var>P</var><sub>0</sub><var>N</var><sub>pool</sub>。两者相差 <var>P</var><sub>0</sub> × <code>burnedTail</code>，数值通常极小，但索引器不应把两个口径命名成同一个字段。

### 4.2 单边宽区间推演

以下统一使用人类单位“股币 / MEME”，只描述发行仓位、价格仍在发行区间内、忽略手续费与整数舍入的情形。

设：

- <var>N</var><sub>pool</sub>：实际入池 MEME；
- <var>P</var><sub>0</sub>：对齐后的初始价格；
- <var>P</var><sub>H</sub>：MEME 涨价方向的远端合法价格；
- <var>x</var>(<var>P</var>)：发行仓位剩余 MEME；
- <var>y</var>(<var>P</var>)：发行仓位内股币本金；
- <var>L</var>：归一化后的发行仓位流动性。

集中流动性关系为：

$$
L=\frac{N_{\mathrm{pool}}}{1/\sqrt{P_{0}}-1/\sqrt{P_{H}}},
$$

$$
\boxed{x(P)=L\left(\frac1{\sqrt P}-\frac1{\sqrt{P_{H}}}\right)},
\qquad
\boxed{y(P)=L\left(\sqrt P-\sqrt{P_{0}}\right)}.
$$

创建时 <var>x</var> = <var>N</var><sub>pool</sub>，<var>y</var> = 0。用户买入使 MEME 库存下降、股币本金上升；用户卖出则反向换仓。锁定的是撤出本金的权限，不是把资产组成冻结不动。

定义发行仓位净库存减少比例、有限远端修正项和实际初始 FDV：

$$
\alpha=\frac{N_{\mathrm{pool}}-x}{N_{\mathrm{pool}}},\qquad
c=1-\sqrt{\frac{P_{0}}{P_{H}}},\qquad
\widehat V_{0}=P_{0}N_{\mathrm{pool}}.
$$

代入并整理：

$$
\frac{x}{N_{\mathrm{pool}}}
=\frac{1/\sqrt P-1/\sqrt{P_{H}}}
{1/\sqrt{P_{0}}-1/\sqrt{P_{H}}}
=1-\alpha,
$$

$$
\frac1{\sqrt P}
=\frac{1-c\alpha}{\sqrt{P_{0}}},
$$

从而得到：

$$
\boxed{P(\alpha)=\frac{P_{0}}{(1-c\alpha)^2}},
\qquad
\boxed{Q(\alpha)=y(P)=\widehat V_{0}\frac{\alpha}{1-c\alpha}}.
$$

这里 <var>Q</var> 是**净进入发行仓位的股币本金**，不含 COOK 费；α 是当前净库存变化，不是累计买入量、累计成交量或毕业进度。

当远端足够远，<var>P</var><sub>H</sub> ≫ <var>P</var><sub>0</sub>，有 <var>c</var> ≈ 1：

$$
P(\alpha)\approx\frac{P_{0}}{(1-\alpha)^2},
\qquad
Q(\alpha)\approx\widehat V_{0}\frac{\alpha}{1-\alpha}.
$$

库存敏感度为：

$$
\boxed{\frac{d\ln P}{d\alpha}=\frac{2c}{1-c\alpha}},
\qquad
\boxed{\frac{dQ}{d\alpha}=\frac{\widehat V_{0}}{(1-c\alpha)^2}=N_{\mathrm{pool}}P(\alpha)}.
$$

经济意义：在只有发行仓位时，库存越接近远端耗尽，相同库存比例变化对应的价格倍数越敏感；但相同**绝对 MEME 数量**所需的边际股币也随价格上升。外部 LP 加入后，价格由所有活跃流动性共同决定，上述 α 曲线不再代表整个池。

![发行仓位净库存减少比例对应的价格倍数与资金需求](assets/issuance-curves.png)

*读图方式：左图显示发行仓位库存越少，边际价格上升越快；右图显示越靠后买入，新增同等库存比例需要的股币越多。图使用远端足够远的近似式，90% 库存减少约对应 100 倍现价和 9 倍初始 FDV 的净入池股币。外部 LP 加入后不能继续用这条曲线替代全池实时报价。*

### 4.3 一笔区间成交的平均价格

若净库存比例从 α<sub>1</sub> 变到 α<sub>2</sub>：

$$
\Delta Q=\widehat V_{0}\left(
\frac{\alpha_{2}}{1-c\alpha_{2}}
-\frac{\alpha_{1}}{1-c\alpha_{1}}\right),
$$

$$
\Delta M=N_{\mathrm{pool}}(\alpha_{2}-\alpha_{1}).
$$

使用 <var>P</var><sub>i</sub> = <var>P</var>(α<sub>i</sub>) 可得：

$$
\boxed{P_{\mathrm{avg}}=\frac{\Delta Q}{\Delta M}
=\frac{P_{0}}{(1-c\alpha_{1})(1-c\alpha_{2})}
=\sqrt{P_{1}P_{2}}}.
$$

最后边际价格不等于整笔平均成交价。做市成交归因至少应同时保存起始价、结束价、池内平均价、用户含费平均价和未成交输入。

### 4.4 远端、反向恢复与锁定本金

设 <var>R</var> = <var>P</var><sub>H</sub> / <var>P</var><sub>0</sub>，发行仓位的 MEME 全部换成股币时：

$$
\boxed{Q_{\mathrm{end}}=N_{\mathrm{pool}}\sqrt{P_{0}P_{H}}=\widehat V_{0}\sqrt R}.
$$

当前模板把区间延伸至 V4 涨价方向的最远合法 tick，理论售罄所需股币可能远超配对资产的现实可用量。但“很难达到”不是无限流动性承诺。

到上边界后，发行仓位只剩股币，无法继续向买方提供 MEME；持有人卖回 MEME 可使价格重新进入区间并恢复库存。到下边界后则相反。其他活跃仓位可以在边界附近继续提供深度。当前方向活跃流动性为零不等于池永久失效，但该方向当下可能无法成交。

由于 V4 边界归属和 token 排序，个别市场在初始化边界处可能暂时显示发行仓位不活跃，首笔使价格进入区间的交易后才开始连续有效的观察窗口。做市系统不能简单以“市场创建时间 + 1,800 秒”判断 TWAP 已可用于回购。

发行仓位的流动性参数不随交易减少，仓位资产组成会变化。`settleLaunchPosition` 使用 `liquidityDelta = 0` 只领取已赚费用，不移除本金。

### 4.5 数值例子：10 亿供应、初始 FDV 100

忽略 tick 对齐、有限远端、整数舍入和外部 LP：

$$
N_{\mathrm{pool}}=10^9,\quad \widehat V_{0}=100,\quad P_{0}=10^{-7}.
$$

当净买走 50% 发行库存时：

$$
\alpha=0.5,\quad P\approx4P_{0}=4\times10^{-7},\quad Q\approx100.
$$

池内平均成交价为：

$$
P_{\mathrm{avg}}=\frac{100}{5\times10^8}=2\times10^{-7}=\sqrt{P_{0}\cdot4P_{0}}.
$$

若 COOK 费率为 2%，为了让 100 股币实际进入池，忽略 raw-unit 向上取整，用户毛支出约为：

$$
G=\frac{100}{0.98}\approx102.040816,
\qquad F\approx2.040816.
$$

这说明“初始 FDV 100”既不是初始 TVL，也不是买走一半库存时用户的含费总成本。

### 4.6 销毁后的可逆库存边界

回购和用户主动销毁会减少可卖回发行仓位的 MEME。假设只有发行仓位、没有外部 LP 和额外 MEME 收益，累计真实销毁量为 <var>D</var>，定义：

$$
d=\frac{D}{N_{\mathrm{pool}}}.
$$

即使剩余 MEME 全部卖回，发行仓位的净库存减少比例也至少为 <var>d</var>。由发行曲线可得：

$$
\boxed{P_{\min,\text{after burn}}=\frac{P_{0}}{(1-cd)^2}},
\qquad
\boxed{Q_{\mathrm{remaining}}=\widehat V_{0}\frac{d}{1-cd}}.
$$

例如 <var>c</var> ≈ 1、V̂<sub>0</sub> = 100，累计销毁初始实际供应的 10% 后，即使其余 MEME 全部卖回，简化模型中仍约有 11.11 股币留在发行仓位。

该结果来自“可卖回数量减少”，不表示销毁发生时 spot 自动跳涨，也不构成持有人保本价、可赎回底价或协议可领取收入。外部 LP、额外 MEME 来源、价格区间和整数舍入都会改变真实可达路径。

## 5. 用户交易、费用与套利摩擦

### 5.1 唯一支持路径

普通交易者和做市商只应使用：

- `CookCore.previewExactInput(params)`：通过 `eth_call` / simulate 获取 canonical 净结果；
- `CookCore.exactInput(params)`：单笔 exact-input；
- `CookCore.batchExactInput(params[])`：逐项按即时状态重新预演，任一失败则整批回滚。

输入 Token 的 allowance 必须授予 `Core.swapExecutor()`，不是 Core。V1 不支持 exact-output、原生币输入、多跳、用户自定义 Hook 数据或 Permit2 结算。

底层执行先回滚预演，再真实成交并逐字段核对。状态在预演与真实执行之间不一致会触发 `PreviewMismatch`。生产策略应同时设置：

- `minimumAmountOut`：用户净输出下限；
- `sqrtPriceLimitX96`：V4 原始 `token1/token0` 方向的精确边际价格限制；
- 较短但可执行的 `deadline`；
- 交易前尽可能靠近提交时点的重新模拟。

原始 V4 Quoter 不包含 COOK 费，也不代表该报价可通过 Core 执行，只能用于诊断池数学。

### 5.2 买入费用

设用户请求的股币毛输入为 <var>G</var>，费率 bps 为 <var>f</var>，<var>D</var> = 10,000。链上先按请求额计算最大费用：

$$
F_{\mathrm{request}}=\left\lceil\frac{Gf}{D}\right\rceil,
\qquad Q_{\max}=G-F_{\mathrm{request}}.
$$

若全额成交，用户实付 <var>G</var>，进入池的股币为 <var>Q</var><sub>max</sub>。若价格限制使实际池输入为 <var>Q</var><sub>actual</sub> &lt; <var>Q</var><sub>max</sub>：

$$
G_{\mathrm{spent}}=\left\lceil\frac{Q_{\mathrm{actual}}D}{D-f}\right\rceil,
\qquad F_{\mathrm{buy}}=G_{\mathrm{spent}}-Q_{\mathrm{actual}},
\qquad G_{\mathrm{unused}}=G-G_{\mathrm{spent}}.
$$

未使用输入从未离开付款人。极小额交易因费用向上取整，实际费率可能高于名义费率。

### 5.3 卖出费用

卖出时，MEME 毛输入进入池。若池产生股币毛输出 <var>Y</var>：

$$
F_{\mathrm{sell}}=\left\lceil\frac{Yf}{D}\right\rceil,
\qquad Y_{\mathrm{user}}=Y-F_{\mathrm{sell}}.
$$

`minimumAmountOut` 校验的是 <var>Y</var><sub>user</sub>。若费用大于等于毛输出，交易以 `ZeroNetOutput` 失败。

### 5.4 套利与再平衡阈值

假设忽略价格冲击、外部费用和取整，同一池价完成一次买入再反向卖出。为了向池投入 <var>Q</var> 股币，买入毛成本为 <var>Q</var> / (1 − τ)；反向卖出从池得到 <var>Q</var> 毛股币后，用户净得 (1 − τ)<var>Q</var>。回收/投入毛成本之比为：

$$
\frac{(1-\tau)Q}{Q/(1-\tau)}=(1-\tau)^2.
$$

因此仅 COOK 双边费用造成的往返毛损失率为：

$$
\boxed{1-(1-\tau)^2=2\tau-\tau^2}.
$$

| 单边 COOK 费率 | 忽略其他成本的双边往返损失 |
|---:|---:|
| 1% | 1.99% |
| 2% | 3.96% |
| 3% | 5.91% |

跨场套利通常只在 COOK 池承担其中一边费用，但仍需叠加两个市场的价格冲击、对手市场费用、gas、排序风险和库存对冲成本。外部做市商没有 Core 回购使用的免 COOK 费权限。

经济上，高 COOK 费扩大了可持续跨市场价差带，并降低高频再平衡的净收益。LP 收益评估不能只使用成交量乘 30% 费率份额，还要减去为维持目标库存实际发生的 COOK 交易费。

## 6. LP 收益如何形成

### 6.1 普通交易费分账

设累计实收 COOK 交易费为 <var>C</var>，第 <var>i</var> 项权重为 <var>w</var><sub>i</sub>（整数百分点）：

$$
A_{i}(C)=\left\lfloor\frac{C\,w_{i}}{100}\right\rfloor,
\qquad
\Delta A_{i}=A_{i}(C_{\mathrm{new}})-A_{i}(C_{\mathrm{old}}).
$$

未归属余数为：

$$
U=C-\sum_{i} A_{i}(C).
$$

使用累计口径意味着把交易拆成许多小笔不会永久吞掉某一用途的份额。`tradeSplitReserve` 是尚未归属的整数余数，不是平台或任意 LP 的可领取额。

### 6.2 小时归集与释放

设自然小时长度 <var>T</var> = 3600 秒，第 <var>k</var> 小时收到的 LP 预算为 <var>B</var><sub>k</sub>。它从下一小时开始线性释放：

$$
R_{k}(t)=B_{k}\frac{t-(k+1)T}{T},
\qquad t\in[(k+1)T,(k+2)T].
$$

链上以累计到期额计算：

$$
U_{k}(t)=\left\lfloor
\frac{B_{k}\cdot\min(T,\max(0,t-(k+1)T))}{T}
\right\rfloor,
$$

$$
\Delta U_{k}=U_{k}(t_{\mathrm{now}})-U_{k}(t_{\mathrm{last}}).
$$

这种算法避免先除以 3600 导致小预算整小时释放为零。时间连续流逝，但链上状态只在 swap、流动性变化、费用领取、发行仓位结算或其他相关触点推进。

![LP 和 holder 小时预算的归集与释放过程](assets/reward-release.png)

*读图方式：一批预算只在自己的下一小时释放；后一小时产生的新预算不会延长或重置旧预算。左图是每分钟释放速率，右图是两批预算叠加后的累计释放，因此“待释放预算”不能直接当作当前仓位已赚收益。*

### 6.3 活跃份额

连续经济目标为：

$$
\boxed{E_{j}=\int r_{L}(t)
\frac{L_{j}(t)\mathbf{1}_{j\text{ active}}}
{L_{\mathrm{active}}(t)}dt}.
$$

实际实现把每次到期金额通过 V4 `donate` 写入 fee growth。对于离散的第 <var>k</var> 次捐赠 <var>D</var><sub>k</sub>，可用以下近似核算：

$$
\boxed{E_{j}\approx\sum_{k} D_{k}
\frac{L_{j,k}\mathbf{1}_{j,k\text{ active}}}{L_{active,k}}},
$$

最终以 V4 fee growth 与仓位可领取整数为准。加减仓之前先按旧流动性推进旧时间奖励，因此新仓位不能追溯取得加入前的释放额；减仓前已经过去的权益仍归旧仓位。

COOK 的正式 LP 奖励只在 PoolKey 中对应**配对股币**的一侧执行 `donate`，另一侧数量为零；因此本节的 <var>D</var><sub>k</sub> 与 <var>E</var><sub>j</sub> 都使用配对股币单位。外部主动捐赠或非标准资产流不属于协议承诺的 LP 收益。

若当前活跃流动性为零，到期 LP 预算进入 `lpRescheduleReserve`。活跃流动性恢复后，该余额先回到当前小时归集，最早从下一小时开始释放，不会立即全部奖给恢复流动性的第一笔仓位。

### 6.4 发行仓位与外部 LP 的二阶分配

设一段期间产生 COOK 交易费 <var>F</var>，发行仓位在对应 LP 奖励释放期间的加权活跃份额为 ρ。忽略舍入与空窗：

$$
R_{\mathrm{externalLP}}=0.30F(1-\rho),
\qquad R_{\mathrm{launchLP}}=0.30F\rho.
$$

发行仓位获得的股币收益结算后，不再分给 LP 或平台，而按三个玩法在 60% 内的相对权重再次分配：

$$
\boxed{R_{i}=R_{\mathrm{launchLP}}\frac{w_{i}}{60}},
\qquad i\in\{H,B,D\}.
$$

Fee growth 的产生不等于三玩法账本已经收到回流。任何地址都可以调用 `settleLaunchPosition(token)`，但调用者没有奖励且不能修改收款人、ticks、salt 或 liquidity；只有实际结算后，配对股币才增加 `cumulativeLaunchRevenue`，其中 holder 份额进入当小时归集，buyback 份额立即进入回购预算，Dev 份额增加固定受益人的可领取额。在此之前，它只是发行仓位尚未领取的 fee revenue。

因此在忽略舍入、holder 重定向等条件下，最终边际归属为：

$$
\begin{aligned}
\text{外部 LP} &= 0.30F(1-\rho),\\
\text{平台} &= 0.10F,\\
\text{holder} &= w_{H}F+0.30F\rho\frac{w_{H}}{0.60},\\
\text{buyback} &= w_{B}F+0.30F\rho\frac{w_{B}}{0.60},\\
\text{Dev} &= w_{D}F+0.30F\rho\frac{w_{D}}{0.60}.
\end{aligned}
$$

其中 <var>w</var><sub>H</sub>、<var>w</var><sub>B</sub>、<var>w</var><sub>D</sub> 在该组公式中用小数比例，例如默认配置分别为 0.30、0.20、0.10。

默认配置下，若发行仓位占奖励释放期间活跃流动性的 60%，100 股币 COOK 费最终近似归属为：

| 最终归属 | 数量 |
|---|---:|
| 外部 LP | 12 |
| 平台 | 10 |
| holder | 39 |
| buyback | 26 |
| Dev | 13 |
| 合计 | 100 |

该闭环没有创造第二笔收入。发行仓位取得的 18 股币原本就是 30 股币 LP 预算的一部分。

![外部 LP 与发行仓位的奖励竞争及默认玩法最终归属](assets/market-maker-reward-share.png)

*读图方式：横轴 ρ 是发行仓位在奖励释放期间的加权活跃流动性份额。ρ 越高，外部 LP 从 30% LP 预算中直接获得的比例越低；发行仓位获得的部分会按 holder、回购、Dev 的相对权重继续回流。右图显示默认配置下最终归属始终合计为 100%，不是把发行仓位收益重复记账。*

如果发行仓位因外部捐赠等原因取得 MEME fee revenue，该 MEME 在结算时由 Core 真正销毁，不进入股币三玩法分账。两侧整数可领取额都为零时，公开结算返回零且不推进发行仓位 fee-growth 快照，避免第三方用反复零额结算磨损小数权益。

对外部 LP 来说，增加窄区间流动性会提高本团队在区间内的奖励份额，也会降低发行仓位的 ρ，从而减少未来回流 holder/buyback/Dev 的比例。协议和外部 LP 之间存在明确的奖励竞争，但不存在外部 LP 准入优先级。

### 6.5 LP 收益率口径

在观察期 [<var>t</var><sub>0</sub>, <var>t</var><sub>1</sub>]，建议至少报告三种口径：

$$
\text{Reward APR}=
\frac{\text{已赚股币 LP 奖励的期末价值}}
{\text{时间加权投入资本}}
\cdot\frac{365\text{ days}}{t_{1}-t_{0}},
$$

$$
\text{Inventory PnL}=
V_{\mathrm{position}}(t_{1})-V_{\mathrm{position}}(t_{0})-\text{净追加资本},
$$

$$
\text{Net MM PnL}=
\text{Inventory PnL}+\text{LP 奖励}
-\text{再平衡费用}-\text{gas}-\text{外部对冲成本}.
$$

只用 `累计交易量 × 费率 × 30%` 会高估收益，因为：

- LP 预算延迟到下一小时释放；
- 只有活跃流动性参与；
- 锁定发行仓位分享奖励；
- V4 fee growth 与领取存在向下取整；
- 空窗预算会推迟；
- 本团队为调整库存进行的 swap 仍支付 COOK 费。

### 6.6 V4 原生舍入

COOK 不另建外部 LP 所有权或补偿账本。V4 fee growth 和仓位领取均有整数向下取整，微小尾差可能长期留在 PoolManager。频繁领取、低 decimals 配对资产和很小的奖励释放会放大相对舍入影响。对账必须以仓位实际 `tokensOwed` / fee growth 和领取事件为准，不得把连续公式的小数结果强行记为协议负债。

## 7. Holder 分红与做市库存的机会成本

holder 收益无需质押，但只按有效钱包余额参与。以下地址固定排除：零地址、销毁地址、CookToken 自身、Factory、Core、PoolManager。

外部 LP 中的 MEME 由 PoolManager 托管，因此不作为 LP 所有者的钱包余额参加 holder 分红。做市商需要在以下两种收益之间配置库存：

- 留在有效钱包中的 MEME：获得 holder 分红，但不提供深度；
- 放入 LP 的 MEME：参与 LP 奖励和做市 PnL，但不再获得 holder 分红。

设某段释放额为 Δ<var>D</var>，有效总供应为 <var>S</var>，用户余额为 <var>b</var><sub>u</sub>：

$$
\Delta I=\frac{\Delta D}{S},
\qquad \Delta E_{u}=b_{u}\Delta I.
$$

实现使用 <var>K</var> = 10<sup>36</sup> 的累积指数，并在余额变化前结算旧余额。卖光、转账或加入 LP 不会抹掉已经赚得的权益。

若 holder 奖励流形成时的有效供应基准为 <var>S</var><sub>0</sub>，后来余额变化使有效供应为零或严格低于 1% <var>S</var><sub>0</sub>，未释放 holder 预算转入 buyback；已经归属的个人权益不受影响。一个规模很小的做市库存不能假定会继续承接大型 holder cohort 遗留的未释放预算。

## 8. 回购流：可观察买盘，但不是托底

### 8.1 预算来源

回购预算来自：

- 普通 COOK 交易费的 buyback 权重；
- 发行仓位股币收益按 <var>w</var><sub>B</sub> / 60 的回流；
- 没有有效 holder 或 holder 供应坍缩时重定向的未释放预算；
- holder 全局余数在特定清退场景中的重定向。

发行仓位中的股币本金不属于回购预算。

### 8.2 单次规模

调用开始时回购预算为 <var>B</var><sub>raw</sub>：

$$
q_{\mathrm{target}}=\left\lfloor\frac{B_{\mathrm{raw}}}{10}\right\rfloor.
$$

预算为 0～9 raw 时没有非零目标。目标非零时：

$$
1\ raw\le q_{\mathrm{spent}}\le q_{\mathrm{target}}.
$$

价格限制导致部分成交时，只扣实际支出，未使用预算恢复。回购输出进入 Core 并在同一交易中真实销毁，`totalSupply` 相应下降。回购路径免 COOK 交易费，外部交易者不能获得这一豁免。

![回购预算按 10% 目标递减及真实销毁后的供应变化示意](assets/buyback-curves.png)

*读图方式：左图只展示“每次成功支出剩余预算 10%”时的数学衰减形状，右图展示真实销毁造成的阶梯式供应下降。它不是可执行时间表：V1.8 同一收入快照最多连续成功回购两次，之后必须有足够新增真实收入；价格上限还可能让实际支出低于 10% 目标。*

### 8.3 时间和价格限制

成功回购之间至少间隔 300 秒，并要求连续有效的 1,800 秒价格观察。持续正时间的零活跃流动性会使观察窗口失效；恢复流动性后需要重新累计完整窗口。

统一为“股币 / MEME”后，时间加权几何均价为：

$$
P_{\mathrm{TWAP}}=\exp\left(
\frac1{1800}\int_{t-1800}^t\ln P(s)ds
\right).
$$

链上实际使用 V4 原始方向的累计 tick，并根据 token 排序进行保守换向。回购边际价格上限为：

$$
\boxed{P_{\mathrm{cap}}=\min(1.01P_{\mathrm{TWAP}},\ 1.0025P_{\mathrm{start}})}.
$$

同时检查平均净输出：

$$
m_{\mathrm{received}}>0,
\qquad \frac{q_{\mathrm{spent}}}{m_{\mathrm{received}}}\le P_{\mathrm{cap}}.
$$

边际价格和平均成交价必须同时合格。限价不向外对齐到 tickSpacing；60 ticks 约等于 0.6018% 的价格变化，已经大于 0.25% 单次冲击上限。

### 8.4 收入代际门禁

定义累计真实收入：

$$
I=C_{\mathrm{trade}}+C_{\mathrm{launch}}.
$$

同一收入快照最多连续成功回购两次。两次后，如上一笔实际支出为 <var>q</var><sub>last</sub>，下一代开始前必须满足：

$$
I_{\mathrm{now}}-I_{\mathrm{checkpoint}}\ge q_{\mathrm{last}}.
$$

该规则限制同一旧预算被跨多个 TWAP 窗口反复利用。做市模型不应使用“每五分钟自动花掉剩余预算 10%”的假设。实际回购取决于：有效历史、冷却、价格空间、可成交 MEME、预算 raw-unit 下限及收入刷新。

### 8.5 做市含义

- 回购是公开触发、无调用奖励的潜在 order flow，不是计划订单；
- 当现价已高于 TWAP 的 101% 上限时，回购直接失败，不会追价；
- 0.25% 起始价冲击上限使薄池中的实际支出可能远低于目标 10%；
- 小额成功也会占用 300 秒冷却；
- 成功回购减少可流通 MEME，并可能使发行仓位难以通过卖回全部剩余 MEME 回到初始下边界；
- 回购事件可以用于事后归因，但不应被提前记为确定收益或价格下限。

## 9. 外部 LP 的区间与策略选择

### 9.1 全区间

优点：更长时间保持活跃、较少主动调整、较低的出区间概率。缺点：单位资本形成的 <var>L</var> 较低，LP 奖励份额通常低于窄区间，并长期承担双边库存转换。

适合：被动覆盖、希望持续参与延迟奖励、无法高频维护区间的账户。

### 9.2 窄区间

优点：单位资本形成更高 <var>L</var>，区间内可取得更高奖励份额和更强局部深度。缺点：更容易出区间，出区间期间不获得 LP 奖励，且需要支付再平衡交易费和 gas。

适合：具备链上监控、库存对冲与及时重建仓能力的专业团队。

### 9.3 单边等待区间

以“股币 / MEME”方向理解：

- 区间完全高于现价，可用单边 MEME 等待价格上涨进入；
- 区间完全低于现价，可用单边股币等待价格下跌进入；
- 现价位于区间内，需要按池价提供两种资产。

实际 token0/token1 的加币方向应使用官方 periphery 计算，不能只凭人类价格方向填数量。

### 9.4 发行仓位竞争

发行仓位是一条从初始 tick 延伸至远端边界的固定宽区间。只要当前价格仍在其有效范围，它就提供恒定的发行 <var>L</var> 并分享 LP 奖励。外部 LP 评估区间时，应把以下项目纳入基线：

- `launchPosition.liquidity`；
- 当前 tick 是否使发行仓位活跃；
- 当前 tick 附近其他外部仓位的 liquidity net；
- 目标区间跨 tick 后的活跃 <var>L</var> 变化；
- 本团队进入后对奖励份额、价格冲击和发行仓位回流的反身影响。

### 9.5 JIT 与时序

COOK 在 add/remove liquidity 之前先按旧状态推进已过去的 LP 奖励，因此同笔临时加入不能获得加入前的时间奖励。只在预期 `donate` 前瞬时加仓的策略不应把历史释放额计为可捕获收入。

未来释放仍属于当时活跃流动性，区间管理和交易排序风险依然存在。做市商应以真实 fee growth 变化验证收益，不以整点或待释放预算推断某笔交易必然取得的金额。
