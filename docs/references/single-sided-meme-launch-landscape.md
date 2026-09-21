# 单边 MEME 发射平台对照

核验日期：2026-09-18。本笔记回答“是否已有类似 COOK 的单边 MEME 发射”这一产品问题；仅使用项目方的官方文档和官方 GitHub 源码。这里的“类似”拆成三个彼此独立的维度：

1. 创建时将待售 MEME 放入曲线，而不是由创建者预先拿出等值配对资产；
2. 由一个起始价格（或等价的曲线参数）决定开盘报价，之后由 AMM 交易移动价格；
3. 真实的交易/流动性如何在发射后继续存在。

## 结论先行

有，但没有一个与 COOK 完全相同。

| 项目 | 与 COOK 最接近的部分 | 关键不相同处 | 判断 |
| --- | --- | --- | --- |
| Pump.fun Bonding Curve | 创建后无需创建者注入真实 SOL/配对资产；首批买入形成真实配对资产余额，买卖沿曲线双向移动价格 | 用**虚拟**两边储备的常数乘积曲线；供应量、初始虚拟储备和开盘价来自平台全局配置，而非每个创建者输入 FDV；售罄后迁移至 PumpSwap | 最接近“零真实配对库存即可开卖”的用户心智，但不是 V4 单边 LP |
| Doppler Multicurve（EVM） | 把待售代币分配到 Uniswap V4 集中流动性区间，以 tick 区间/库存分布表达 AMM 发射曲线 | 多曲线、多仓位、可售数量可小于总供应、可选迁移/归属/费用模块；定价输入是 ticks/曲线或预设窗口，而非 COOK 的 `initialFdv`；不能把所有 Doppler 市场概括为零配对资产 | 架构上最接近 COOK 的 V4 发行仓位，但产品目标和自由度更广 |
| Flaunch | 创建者可设定起始市值、首发供应比例和时间；后续进入 AMM 价格发现 | 先是固定价 Fair Launch，不是从第一笔交易起的连续曲线；结束后把筹得 ETH 放进 bid wall，并把未售/未部署 token 放入全范围仓位 | 有“创建者设开盘市值”的相似性，但不是 COOK 这种即时单边 AMM 发射 |

因此，COOK 可以准确地定位为：**采用 Uniswap v4 集中流动性实现、以单边 MEME 库存起步、并允许创建者在受限范围内选择开盘 FDV 的持续交易曲线。**不要把它说成 Pump.fun 的复制品，也不要把输入的 FDV 说成已注入的配对资产。

## COOK 的比较基准

COOK 当前规格固定供应档位，允许创建者在每种配对资产精度下提交 `[10, 10,000]` 个配对资产单位的 `initialFdv`；它被换算为初始 tick。发行区间在初始 tick 的 MEME 涨价方向上铺设，创建时实际消耗 MEME、而不是配对资产；尾差销毁。详见仓库的 [D03 发行规格](../specs/d03-issuance-parameters.md) 和 [产品设计中的单边仓位说明](../COOK-contract-product-design.md#42-单边宽区间发行的实际曲线)。

这意味着 `initialFdv` 是 **起始边际价格乘以总供应量的报价参数**，并非池中已有同额的配对资产。价格随后由 V4 中活跃仓位及外部 LP 的交易共同决定。

## 1. Pump.fun：最接近“零真实配对资产也能开卖”

### 已核验的机制

Pump 的官方 Bonding Curve 文档明确称，新币可以“without having to seed liquidity”而立即可交易。其官方程序说明进一步规定：建币时 `virtual_token_reserves`、`virtual_sol_reserves`、`real_token_reserves` 和总供应从 `Global` 配置初始化，但 `real_sol_reserves` 初始为零；买入同步增加虚拟/真实配对储备并减少虚拟/真实代币储备，卖出反向变化。[官方 Bonding Curve 文档](https://pump.fun/docs/bonding-curve)、[官方 Pump Program 说明](https://github.com/pump-fun/pump-public-docs/blob/main/docs/PUMP_PROGRAM_README.md)

所以，Pump 的真实抵押物层面确实是“先放待售 token、没有真实 SOL，首买才带来真实 SOL”；不过它**不是零价的单边 AMM**：虚拟 SOL 与虚拟 token 储备在一开始就决定常数乘积报价。

其币创建接口没有把供应、虚拟储备、起始价格或 FDV 暴露为每枚币的创建者参数；这些量由 `Global` 提供。创建者可以将创建与一次买入原子组合，这影响首笔成交后的状态，但不是设置 FDV 的参数。[官方 Coin Creation 接口](https://github.com/pump-fun/pump-public-docs/blob/main/docs/instructions/COIN_CREATION.md)、[官方 Pump Program 说明](https://github.com/pump-fun/pump-public-docs/blob/main/docs/PUMP_PROGRAM_README.md)

曲线完成的链上条件是 `real_token_reserves == 0`。此后可由任何人调用迁移，将完成曲线的流动性移到 PumpSwap；该迁移是无许可且幂等的。换言之，Pump 的“发行曲线”是一个毕业前阶段，不是像 COOK 当前设计那样以永久锁定发行仓位作为唯一产品前提。[官方 Pump Program 说明](https://github.com/pump-fun/pump-public-docs/blob/main/docs/PUMP_PROGRAM_README.md)

### 与 COOK 的相同与不同

- 相同：创建者无需按“初始 FDV”存入等值的真实配对资产；首笔及后续买入令真实配对资产累计，卖出可沿曲线反向取回配对资产。
- 不同：Pump 的初始价格来自平台可更新的全局虚拟储备，创建者不能像 COOK 一样按市场提交受限 `initialFdv`。虚拟储备也使其曲线数学是自定义的常数乘积，而不是 V4 集中流动性仓位。
- 产品启示：如果担心创建者任意定开盘价，Pump 的“全局统一曲线参数”是可选治理取舍；代价是失去每个市场独立选择开盘 FDV 的自由度。

## 2. Doppler Multicurve：最接近 V4 单边发行仓位的架构

### 已核验的机制

Doppler 官方 SDK 把 Multicurve 描述为：默认使用 `DopplerHookInitializer`，在**同一个 Uniswap V4 池**中跨多条曲线播种流动性。创建参数包含 `initialSupply`、`numTokensToSell`、`numeraire`、手续费、tick spacing，以及每条曲线的 `tickLower`、`tickUpper`、仓位数和待售份额；官方示例也提供按市值区间的预设曲线桶。[官方 Doppler SDK：Multicurve](https://github.com/whetstoneresearch/doppler-sdk#multicurve-auction-v4-multicurve-initializer)、[官方 SDK 源码/示例](https://github.com/whetstoneresearch/doppler-sdk/blob/main/README.md)

其官方 `Multicurve.sol` 源码要求各曲线待售份额合计为 100%，把 `numTokensToSell` 按份额分给多组集中流动性仓位。代码还只有在 `otherCurrencySupply > 0` 时才额外创建该资产一侧的 head position。这证明它的仓位数学可以表达纯待售资产侧的发行库存；但具体一次部署是否传入零配对资产，需要以该 initializer/部署参数为准，不能由库本身推断所有 Doppler 市场皆为“零配对资产”。[官方 `Multicurve.sol`](https://github.com/whetstoneresearch/doppler/blob/main/src/libraries/Multicurve.sol)

官方 SDK 同时列出 V2、V4、Doppler Hook 与 no-op 等迁移路径，并展示 `numTokensToSell` 小于 `initialSupply` 的配置。因此 Doppler 是一个通用 LBP/发射框架，而不是“全部供应永久锁入一条单边曲线”的单一产品模型。[官方 Doppler SDK](https://github.com/whetstoneresearch/doppler-sdk/blob/main/README.md)

### 与 COOK 的相同与不同

- 相同：两者都可用 Uniswap 集中流动性，将 MEME/asset 库存布置在价格上涨方向的 tick 区间，并让之后的 AMM swap 移动价格；Doppler 是 COOK 当前单边发行数学的直接上游参考之一。
- 不同：COOK V1 是一条静态宽区间、固定三个供应档位、`initialFdv` 直接表示开盘报价、发行本金永久锁定。Doppler 的核心抽象是多曲线/多仓位和可选迁移，`initialSupply` 与 `numTokensToSell` 分离，且开盘形状主要由 ticks、曲线分配或市值预设产生。
- 产品启示：Doppler 说明“单边库存 + V4”并不罕见；COOK 的差异化应落在更简单可解释的定价输入、锁仓承诺，以及其自身的手续费/持有人/回购规则，而不是声称首创单边 V4 发射。

## 3. Flaunch：相似的是开盘市值选择，不是即时曲线

### 已核验的机制

Flaunch 的官方创币文档允许创建者配置 Fair Launch 中可售供应量、持续时间、**Starting Market Cap**、是否创始人预买、以及是否定时开始；在窗口中所有买家以固定价格买入，窗口结束才进入普通 AMM 交易。[官方 Launch a Token 文档](https://github.com/flayerlabs/flaunch-gitbook/blob/main/getting-started/flaunch-a-coin.md)

官方 Fair Launch 文档说明，固定价阶段会提供确定数量的币；其白皮书说明结束时将募集到的 ETH 移入低于现价的 Progressive Bid Wall，未售和未在 Fair Launch 中部署的代币移到从现价开始的全范围仓位，以开启价格发现。[官方 Fixed Price Fair Launch 文档](https://github.com/flayerlabs/flaunch-gitbook/blob/main/core-features/fixed-price-fair-launch.md)、[官方 Flaunch Whitepaper](https://docs.flaunch.gg/community/whitepaper)

### 与 COOK 的相同与不同

- 相同：开盘市值/初始价格是可配置的产品输入，而不是市场已有资金量的证明；创建者也可以配置首发供给。
- 不同：Flaunch 让所有参与者在一段时间内按同一固定价成交，之后才 AMM 价格发现；在切换时会把实际募集 ETH 作为 bid wall 资金。因此它没有 COOK “在创建时仅单边 MEME、第一笔起就在同一条连续 AMM 曲线上报价”的路径。
- 证据边界：现有官方文档足以证明上述 Fair Launch 和后续仓位迁移；但未证明每一个 Flaunch 发射都是一个与 COOK 相同的、零配对资产的单边 V4 LP，所以不应作此宣传。

## 对产品文案和风险披露的建议

1. 将 `initialFdv` 面向用户称作“创建者设定的开盘 FDV / 起始报价”，不要称为“已获得的估值”或“池内初始流动性”。
2. 解释“价格受创建者影响”时，要同时说明约束：COOK 只允许枚举供应档和受限 FDV 区间，且最终 tick 对齐价需由 `previewCreation` 确认；这仍是报价约束，不是外部市场公允价格证明。
3. 如果产品目标是减少人为定价，可采用 Pump 风格的全局固定曲线/FDV 档位，或采用 Flaunch 风格的固定价发现期；二者都会改变 COOK 当前的即时连续 AMM 体验。
