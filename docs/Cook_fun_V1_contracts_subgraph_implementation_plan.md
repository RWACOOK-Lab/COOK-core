# Cook.fun V1 合约与 Subgraph 重构实施计划

实施目标是在 BSC 官方 Uniswap 上原子发行单 stock 和双 stock 项目，永久托管原始发行 LP，把实收收益逐池逐币分账，并让任何人都能用合约状态、交易回执和 subgraph 复核资金去向。主验收使用两种真实股票代币、三个发行池、至少 72 笔独立普通买卖，再验证分红、回购、复投和收益领取。

产品基准为 [2026-11-20 PRD](Cook_fun_PRD_v1.0_2026-11-20.md)。计划编写时工作区为 `main`，HEAD 为 `74de1f460878`。本文件交付实施设计、已有的只读链上证据及验收标准。新版部署、交易和 Graph Node 对账结果由实施 agent 实际运行后填写。文末为可直接复制的 Goal prompt。

## 1. 实施边界和旧代码处理

新版使用新的 Factory、托管地址、合约 ABI 和 subgraph 部署，从新版部署块开始索引。已有市场的本金、权限与历史记录由原部署继续承载。当前仓库负责合约、索引、面向前后端的 ABI/查询/签名规范、测试签发器、参数测量和本地联调。生产行情、签发服务、前端、keeper 及官网收录分别由对应交付方验收。

| 现有实现 | 影响 | 实施动作 |
| --- | --- | --- |
| Factory 的 `pairedAsset`、`poolIdOf(token)`、隐式 creator nonce | 一个项目只能登记一个池，创建回滚后旧 nonce 也回滚 | 按项目登记一到两个池。创建者显式指定 salt，可换地址重试。复用发行费精确支付、独立角色和领取测试。旧接口可用 `git show 74de1f4608784293f3fb6e082e2dc42bda7620cd:src/interfaces/ICookFactory.sol` 取回 |
| CookCore Hook、CookSwapExecutor、QuickTrade、Registry、Stove | 旧交易入口、自定义收费和资产身份检查与新版冲突 | 普通交易直接复用官方 Router，移除新版活动路径里的旧依赖。按引用清理合约、旧 ABI、部署脚本、manifest、测试及 Make target |
| CookToken 的旧分红指数、小时释放和旧版回购/发行仓位逻辑 | 权重、预算归属、支出额度及锁仓语义已变化 | 重写经济逻辑。先提取仍适用的整数边界、回滚、偿付、外部 LP 和 ERC-20 行为测试 |
| subgraph 的 Market 单池模型、Core 的交易事件、固定池参数 | 双池会覆盖项目价格、混加 stock 或重复计算成交 | 建立项目和池的一对多关系，只由官方 PoolManager 的 Swap 生成成交 |
| 默认端到端脚本要求 chainId 97，依赖测试网 Stove | 不能作为主网 fork 全流程证据 | 复用 RPC 超时、运行目录隔离和本地节点身份检查，替换旧交易剧本和部署来源 |

开工先记录 branch、HEAD、工作区改动及被当前部署引用的旧 ABI。清理前整理历史部署地址、旧资金查询与领取入口；若旧说明引用将删除的 ABI，留下可用的最小 ABI 或准确的历史 Git 引用。保留原 PRD、历史审计、用户已有改动、`.env`、`deployments/` 和本地资料。清理后从 README、Make、部署配置、脚本和 subgraph manifest 逐项追踪，确保新版的正常入口均可独立运行。全程在当前分支工作。阶段验收通过后可本地 commit，按 §6.3 登记，禁止 push。

## 2. 已核实的 BSC fork 基线

源链为 BSC 主网 `56`，固定块 `134631242`，哈希 `0xaebfa60ac4db309349e1f54c609d7873eaaa489ddcdc4e5f423d9ff069673b9a`。本地 Anvil 使用独立 chain ID `31337`。每次运行核验上游链和块哈希、官方合约代码与相互引用，核验本地 Anvil 实例及 fork 来源后才向本地节点签名。使用真实 token 和已有上游市场，测试需要新建的是 Cook 自己的发行池。[源区块](https://bscscan.com/block/134631242)

| 资产或合约 | 固定地址或标识 |
| --- | --- |
| BSC USDT | `0x55d398326f99059fF775485246999027B3197955` |
| SPCXB，18 decimals | `0xbe9D156892E55e7154BcD3cB0FEA677F9D3103E1` |
| TSLAB，18 decimals | `0x5b1910eAaD6450E50f816082Aa078C41F10C292f` |
| V3 Factory / V3 QuoterV2 | `0xdB1d10011AD0Ff90774D0C6Bb92e5C5c8b4461F7` / `0x78D78E420Da98ad378D7799bE8f4AF69033EB077` |
| V4 PoolManager / PositionManager | `0x28e2Ea090877bF75740558f6BFB36A5ffeE9e9dF` / `0x7A4a5c919aE2541AeD11041A1AEeE68f1287f95b` |
| StateView / 新版使用的 V4 Quoter | `0xd13Dd3D6E93f276FAfc9Db9E6BB47C1180aeE0c4` / `0x95C086d7fE28AdD842ee220fef225a777474d781` |
| Universal Router 2.1.1 / Permit2 | `0x8B844f885672f333Bc0042cB669255f93a4C1E6b` / `0x000000000022D473030F116dDEE9F6B43aC78BA3` |

以下报价是固定块上的 `eth_call` 结果，单位均为输出币最小单位。V3 池地址从官方 Factory 获取，V4 PoolKey 经官方 PositionManager 读取后重新计算 PoolId。四个池在该块的活跃 L 均大于零。表中报价用于复核初始 fixture，fork 产生交易后按新的链上状态重新报价。

| 现成上游池 | 地址或 PoolId | fee pips / tick spacing | 输入 1 USDT 的 stock 输出 | 输入 0.001 stock 的 USDT 输出 |
| --- | --- | --- | ---: | ---: |
| SPCXB / USDT V3 | `0x51A45A72Cc96CA3bA615E25e80a6Af2740ae2E2d` | 500 / 由池读取 | 7346237172181391 | 135987978142014154 |
| SPCXB / USDT V4 | `0xa88adfacfff81a5e6e22379dd6c876dcb3ae3738e702d65706b323cdf5312662` | 355 / 4 | 7346072237295841 | 136004744842695224 |
| TSLAB / USDT V3 | `0x53C6291d0A5A02C76CedfA1b8F57A8ac3762F7a9` | 500 / 由池读取 | 2686154904018057 | 371906068031353597 |
| TSLAB / USDT V4 | `0x2d629b3867f1ca502180e88b062ba9b1c030252db62aea85ff682ce8f1bffb62` | 20000 / 200 | 2589451315325674 | 368517829513217876 |

旧版配置的 V4 Quoter 为 `0x9F75dD27D6664c475B90e105573E550ff69437B0`。两者均指向本表 PoolManager，代码哈希不同。新 Quoter 的固定块 runtime hash 为 `0xcb0ac30e40526b34e9cd079d511a75f36f2f91c6e0082d7b391c9576f2cedd8c`，所选 Router 的 hash 为 `0x080335c24226d69ac77599e549142816c09dc99e206a0e7bb977d8ceb4472f31`。按各自版本固定 ABI 和路由命令表，在 fixture 中记录其余依赖的 hash 与源码 revision。[官方 V3 部署](https://developers.uniswap.org/docs/protocols/v3/deployments/v3-bnb-deployments) · [官方 V4 部署](https://developers.uniswap.org/docs/protocols/v4/deployments)

固定块下，`0x5a52e96bacdabb82fd05763e25335261b270efcb` 持有足够的两种 stock，分别模拟转出 0.01 枚均返回成功。实施时仅在隔离 Anvil 上模拟该持币地址，以正常 transfer 向测试钱包备资，记录实际余额差并立即结束模拟。多跳用的 USDT 单独按本地真实余额备资并记录。业务交易由 `COOK_TEST_USER1_PRIVATE_KEY`、`COOK_TEST_USER2_PRIVATE_KEY`、`COOK_TEST_USER3_PRIVATE_KEY` 对应账户或本地测试角色签名。上游 `BSC_RPC_URL` 只读；使用独立本地报价签名者，日志保留地址、nonce、版本、交易哈希和结果。

## 3. 合约改造

### 3.1 Factory、发行数学与仓位身份

1. 以每项目一个不可增发的 CookToken、共享 Factory、不可升级的共享托管与经济控制器起步。业务合约通过固定地址组合。先测 Factory 的 initcode 和各合约的 runtime 大小，受限时优先拆出无状态数学或签名校验。部署测试保留正常代码大小限制。
2. 提供 `predictTokenAddress(creator, …)`、`previewLaunch`、`createLaunch` 和按项目查询全部池的接口。创建参数包含名称、符号、供应量档位、创建者指定 salt、非零 Dev、共同 LP fee、D/B/V 及一或两组 stock、权重、目标初价。salt 绑定创建者，预测与部署使用相同的构造参数。重试时保持原经济输入，按新地址重新排序和预览。
3. 供应三档为 21,000,000、1,000,000,000、10,000,000,000 整枚，实际一次 mint 档位乘以 `10^18`。每个 stock 独立验证有代码、decimals 调用和返回编码有效且等于 18；地址非零、不重复且不同于 MEME。校验非法费率、权重和 D/B/V 单项及总和。名称、符号的长度上限在模板和预览中一致。
4. 原生 LP fee 取 10,000、20,000、30,000 pips，两个池使用相同费率。库存权重分母 10,000，单池必须 100%，双池两个权重均为正且合计 100%。池 A 向下取整，池 B 取剩余库存。表单的 0/100 编码为仅保留 B 的单池输入。
5. 文档和 ABI 明确初价单位及编码。后端把共同 FDV 或手动兑换率换算为各池起价。链上依据排序和不可变模板，按 Uniswap 整数数学转换方向和对齐 ticks，返回实际初始 sqrtPrice、区间、L、预计入仓、正常粉尘和上限。FDV 的分母取整个项目初始供应。两种地址顺序的预览和执行复用计算。
6. 单笔精确收取发行费、部署 Token、一次 mint、建立全部无 Hook 原生池及单边 MEME 仓位、登记 NFT 和经济配置。正式调用能传播失败的初始化入口，明确拒绝已初始化 PoolKey。逐池核验 NFT owner、PoolKey、区间、正数仓位 L、实际零 stock 支出，以及正数 MEME 入仓和逐池粉尘。单池正常取整且不超过本池上限才 burn 余量。任一池失败使两池、发行费、mint 和事件一起回滚。
7. 接受 MEME 为 token1 时在上边界初始活跃 L 为零的情形。仓位有 L 和小额 stock 首买可实际取得 MEME 是两项分别验收的条件。创建者免费预留为零。
8. Factory 部署时显式配置固定 `nativeIssuanceFee`，标准为 0.01 BNB，显式零才免费。发行费收款人与交易收益收款人分别初始化、转让和领取。仅当前角色可将本角色转给非零新地址，一并转移其历史未领与未来收入权。创建时登记的 Dev 永久固定。

### 3.2 永久托管、harvest 与分账

- 托管持有官方 PositionManager 的 NFT，按池固定 tokenId、区间、PoolKey、两币角色和创建时间。只在合约内构造铸造、零 L 收费和正 L 增仓所需的固定动作。仅对固定官方依赖给出必要范围的结算授权。托管可达的所有入口均不能减发行本金、转出 NFT、任意 approve、delegatecall、升级或执行调用方提供的任意 calldata。外部 LP 可以独立管理自己的 NFT。
- `harvest(poolIds)` 公开、有界。对每池原 NFT 以零 L 变化领取两币，核对本次操作的资产余额差及仓位身份再分账。批量失败全回滚，维护端随后拆成单池重试，成功入账当天决定奖励日。复投和普通调用复用同一收费、记账、burn 逻辑。[PositionManager 领取费用](https://developers.uniswap.org/docs/protocols/v4/guides/managing-liquidity/collect-fees)
- 台账主键为 `poolId × asset`。记录累计实收 F、各用途历史累计已分配 Aj、舍入余额和当前用途可用额。每次新增分配为 `floor(F × bps / 10_000) − Aj`。Aj 在下游领取或花费时保持原值。每笔检查 `旧舍入 + 本次实收 = 新增分配总额 + 新舍入`。
- stock 按平台 1,000、LP 2,000、分红 D、回购 B、Dev V 分账，D+B+V=7,000。MEME 按平台、LP、Dev 和合并 D+B 四个分支计算累计应得，合并分支当笔实际 burn。按池判断币种角色，允许另一项目的 Cook MEME 在本池承担 stock 角色。
- LP 预算保留 poolId 和两币，回购预算只保留本池 stock。分红按项目、stock、UTC epoch 记账，Dev 按项目、受益人、资产归属，平台按资产可领并能追溯来源。原生币发行费独立记账。平台与 Dev 可指定单个收益资产领取，先扣权益再向授权受益人付款，失败恢复权益。
- 池捐赠只按原仓位实际收回的份额进入 F。直接转给金库的金额作为未归属余额。对账须显示托管实物、未领权益、LP/回购/分红预算及舍入，检查每币实物覆盖全部未清负债。相同 stock 跨项目共用时仍按池追溯。
- 每次实际 burn 发一条权威 `MemeBurned`，含来源、数量、最新供应量；协议 burn 含来源池，自烧含持有人。回购、分账和 ERC-20 Transfer 事件提供关联资料，累计销毁只从权威记录加总。

### 3.3 持仓时间分红

- 用户自己开启、关闭或重新开启某 MEME 的资格，合约钱包与 EOA 使用同一入口。固定排除 PoolManager、协议金库、发行库存、零/销毁地址等系统持仓。Token 普通转账只做本地权重记账。
- 个人和全局分别累计有效余额乘持续秒数。余额或资格变化先结算旧状态，再更新当前余额及 eligibleSupply。覆盖 mint、burn、transfer、transferFrom、自转、双方均开启、只有一方开启、同时间戳多次变化和长期静止。全局只在有效总供给变化时写检查点。
- 保留永久历史，用二分查找加边界外推计算 UTC 起止累计值之差。同时间戳合并检查点。用最大供应 `10^28` 和声明的时间戳范围推导存储位宽；乘除使用支持大中间值的整数数学。通过 Python 或现有独立整数模型按时间线积分核验个人与全局权重。
- D 日形成的可分配 stock 计入 D+1 日预算，D+2 零点起成熟。奖励为 `floor(epochBudget × userWeight / totalWeight)`，外推到 UTC 零点，无需午夜维护交易。同一份 MEME 权重分别参与两个 stock 奖励，卖光和关闭资格后历史继续有效。
- `claimDividends(meme, assets, epochs)` 接受一或两种已绑定 stock、最多 30 个已结束 epoch，仅向调用者本人支付。按用户、项目、资产、完整 epoch 编号去重，批内重复和已领项跳过。先记录本次应付项、扣负债，再按币汇总转账。任一付款失败使本笔所有新增支付和标记一起回滚。
- `rollEmptyEpoch` 支持有界批量，要求已结束且总权重为零。按奖励币、来源 epoch 幂等地把剩余预算一次结转至调用日之后的下一个完整 UTC 日。正常周期的未领金额和用户取整尾差继续留在原账本。

### 3.4 许可、复投与回购

许可使用 EIP-712 域，绑定本地或部署链实际 chainId、verifyingContract 和版本。回购与复投使用不同 typehash、按池与用途独立递增的 nonce，并共享当前 policyVersion。部署时指定管理地址与 signer。仅管理地址可换 signer 或保留 signer 单独撤销，两者都递增版本并发事件。测试签发器输出字段、单位、固定区块和 digest，提供能够与 Solidity 交叉验证的签名测试向量。[EIP-712](https://eips.ethereum.org/EIPS/eip-712)

| 入口 | 调用与支出约束 | 状态变化 |
| --- | --- | --- |
| `compound(permit, signature)` | 绑定池、原 NFT、两币最大支出、最低新增 L、允许价格区间、有效期、nonce 与版本。验证后先对原 NFT 完整 harvest，再以当前价、区间、分账后两币预算和许可上限计算显式新增 L。检查原区间仍有效和 tick 容量 | 仅因金额不足则保留本次 harvest、分账和相应 burn，nonce 与仓位不变。实际增仓调用失败则整笔回滚。成功时以原 NFT 的实际 L 增量、实际两币支出扣账并消费 nonce，未用资金留在本池 |
| `executeBuyback(permit, signature)` | 任意地址提交。绑定 poolId、MEME、stock、精确 q、正数 minMemeOut、正数最小执行额、validAfter、deadline、nonce、版本。合约固定官方单池路线和收款方。首次从 createdAt、此后从上次成功时起满 21,600 秒 | 执行时要求 `0 < q ≤ floor(本池已分账回购余额/10)`，q 含 swap fee。预算不足或量小可跳过，报价超 cap 或失效拒绝。实际花费必须等于 q，新增 MEME 达标且全部 burn 才消费 nonce、记成功时间。部分成交或 burn 失败全部回滚 |

共享执行地址用 EIP-1153 维持全平台单笔交易的回购成功标记，另设重入保护。A 成功后同一 EVM 交易顺序调用 B，B 返回明确的 Skipped 并保留 A 的结果，B 的预算、nonce、时钟均保持原值。下一笔交易可执行成熟的 B。回购产生的新 LP 收益留待后续 harvest。允许回购后立即按独立 LP 预算和签名复投；复投不重置回购时钟。[EIP-1153](https://eips.ethereum.org/EIPS/eip-1153)

每个外部写入口在实现时逐项核对调用者、可改状态、可支出资产与上限、外部目标、授权持续时间、真实支出/到账口径、重入以及回滚。签名离线只影响新许可签发。普通交易、独立 harvest、成熟 claim 和空周期结转保持可用。

## 4. 事件、索引与查询

新建独立 manifest、部署配置和 ABI，索引起点取新版合约部署块。协议数据按网络分开，实体主键采用合约地址、poolId 或对应复合键。不可变明细保留 chain、block number、block hash、tx hash、log index。历史回放由 Graph Node 处理，固定块交叉检查使用相同 block hash。

| 权威事件来源 | 索引实体与用途 | 对账要求 |
| --- | --- | --- |
| Factory 的 LaunchCreated、PoolRegistered、CreationFeePaid、角色变更与发行费领取 | Launch 与 LaunchPool 一对多，记录实际初价、完整 PoolKey、方向、初始与当前仓位 L、原 NFT、库存、角色和每项目发行费 | 同一创建交易只产生一条发行费事实；所有池均能按 stock 地址查询。注册事件带足够的不可变字段，可重建直接调用 Factory 创建的项目 |
| PoolManager 的 Swap、ModifyLiquidity | 只处理登记池。按地址方向解释 amount0/1。各池累计绝对 stock 成交量，项目汇总绝对 MEME 成交量。当前价格和活跃 L 按池保存 | 池成交只入一次账，包含由回购形成的 swap。donate、harvest 和其他池 swap 的成交增量为零；区分全池活跃 L 与原 NFT 的 L。日志里的 Router sender 按其真实含义展示 |
| FeesHarvested、RevenueAllocated、RewardBudgetFunded、RevenueClaimed | FeeLedger、分红/回购/LP 预算、平台与 Dev 收益、领取明细 | 实收、累计分配、当前可用、实际已支付、舍入分别保留。明确每个字段只由哪个事件更新，防止一次 harvest 在两个 handler 重复记账 |
| Token Transfer、DividendEligibilityChanged、DividendClaimed、EmptyEpochRolled | Holder、RewardAccount、RewardEpoch、逐资产领取项、资格历史 | 资格权重支持按时点复核，查询明确已成熟/预计、截止区块与币种。链上 view 可直接核验历史权益。ERC-20 Transfer 不重复增加业务销毁量 |
| CompoundExecuted、BuybackExecuted、BuybackSkipped、MemeBurned、QuotePolicyChanged | 原仓位变更、回购历史、跳过原因、逐来源 burn 和生效策略 | 成功事件用实际支出和实际产出。总 burn 只汇总 MemeBurned；跳过保持原 nonce 和时钟。失败交易由回执解释 |

**创建块是索引验收的一部分。** 动态 Token 数据源可能晚于静态数据源的 handler 执行。明确构造函数 mint、仓位注册、粉尘 burn、同块首买的事件顺序及各字段初始化边界。若用 Factory 事件播种初始状态，后续重放须精确去掉已经反映的日志。不得用交易所在块的最终 `eth_call` 值初始化后再叠加同块事件。在真实 Graph Node 中重放同块创建和交易、单交易多次 burn，以及末端分叉替换，验证余额、供应和成交均与目标块一致。[The Graph 的 handler 顺序说明](https://thegraph.com/docs/en/subgraphs/developing/developer-faq/)

提供 GraphQL 示例，覆盖项目及其所有池、逐池原币量、两币账本、奖励预算与已领、Dev/平台领取、复投投入、回购和销毁。美元成交额需要成交时点的外部可靠行情；映射提供地址、时间、原币数量与区块，缺少行情的美元值允许为空，部分覆盖只能展示已估值小计。链外发行资料、未签发许可、官网收录和回滚原因由相应前后端提供。

## 5. Docker 与日常入口

- 使用 Docker Compose 提供 Anvil、Graph Node、PostgreSQL、IPFS 和运行合约/索引工具所需的环境，依赖版本固定。普通配置统一通过 `config.yaml`，`.env.example` 只列变量与非敏感示例。将 RPC 和私钥只注入需要的容器；Graph Node 无需业务钱包私钥。
- `make up` 构建并后台拉起本地环境，等待服务健康并完成必要初始化；`make down` 停止容器并保留 named volumes；`make delete` 明确删除该本地项目容器、网络和持久数据。用隔离 Compose project 验证三者语义。持久化索引和 fork 链历史必须属于同一运行实例，切换 fixture 时重新初始化对应索引。
- 提供 `make test`、`make fork-test` 和 `make subgraph-check` 或仓库已有的等价入口，在 README 标明实际命令。fork 流程生成本次独立运行目录，记录公开部署块、地址、hash 和测试结果。脚本按阶段返回明确的非零退出码并报告失败池和步骤；网络超时使用有界重试。重跑时从可验证的基线启动。
- 公开 fork 测试不调用公网签名广播入口。验证 Docker 内 Graph Node 和签名脚本连接到同一条本地链，授权和 EIP-712 使用本地有效 chainId。涉及真实上游池的 fork 交易应检查最终用户到账和中间余额。生产部署必须显式配置手续费、官方合约、角色和已冻结参数。

## 6. 测试和 fork 验收顺序

| Fixture | 成功发行设置 | 独立普通成交最低数量 |
| --- | --- | --- |
| M1 | SPCXB 单池，2,100 万枚，1% LP fee | M1/SPCXB 至少 12 买、12 卖 |
| M2 | SPCXB/TSLAB 双池，10 亿枚，70/30，2% LP fee | M2/SPCXB 与 M2/TSLAB **每池**至少 12 买、12 卖 |
| 补充用例 | 100 亿枚、3% fee、90/10、两种排序、只保留原 B 资产、USDT 直连、另一个 Cook MEME 作为 stock | 单独覆盖对应 AC；回购、失败交易、授权和多跳专项均独立于上述普通交易计数 |

1. **冻结 fixture。** 保存源块、节点版本、依赖版本、官方 runtime hash、上游池配置和各角色初始余额。用只读调用复核第 2 节的市场。准备有限且足够的股票及 USDT，测试账户使用本地 BNB 支付 gas。记录备资收据并结束 impersonation。
2. **发行及首买。** 通过公开 Factory 实际部署 M1 和 M2。双池两个 NFT 必须在同一笔创建回执内。对比预览、PoolManager 初始化、PositionManager owner/L、token 总量、金库余额、逐池粉尘和服务费增量。以 salt 选择覆盖两种币序，分别验证首买。另测第二池失败与更换 salt 后重试。
3. **普通成交。** 每池预定义 12 个不同的正数 stock 输入和 12 个不同的正数 MEME 卖出输入。可按该钱包此前买到的数量换算卖单，生成后先检查无重复且余额足够。三个测试钱包轮换，经官方 Router 提交独立交易。买卖交错并穿插维护。每笔记录 poolId、tx hash、方向、请求输入、实际两币量、最终到账、交易后 tick/价格和 gas。从成功回执重算，要求每个池每个方向至少有 12 个不同输入额和 12 个不同交易哈希，全局至少有 72 个不同的普通成交交易哈希。任何一个池少一笔，即使其他池超额也应使脚本失败。
4. **已有上游路由。** 使用上表的实际 V3/V4 池，例如用 SPCXB 覆盖 USDT→V3→发行 V4，用 TSLAB 覆盖 USDT→既有 V4→发行 V4，并对两条路线反向卖回 USDT。使用版本匹配的 Permit2/Router，验证最终 minOut、无意外中间币残留、任何关键步骤失败时所有步骤一起回滚。另用 USDT 绑定项目验证原生一跳。记录前置授权交易和成交交易各自的作用。
5. **实收收益。** 外部 LP 增仓后独立收取并撤出。分别做池 donate 和直接转金库，执行单池及批量 harvest。主流程用 D/B/V=40%/20%/10% 便于人工复算；另测零项。针对逐池、逐币的真实收入，用独立模型重算累计分配与余额。构造两次 9、1 最小单位输入的专门舍入测试，与有单边买卖费、跨日积累和共享 stock 的真实交易流水分别核验。
6. **持仓时间。** 安排跨 UTC 日的资格开关、持仓转移、卖光、自烧和空周期。验证唯一持仓半日可得整日预算、两账户持仓时长 2:1、同时间戳往返无附加权重、两币混合领取的原子性、故障资产可单独隔离。测 30 个真实有预算 epoch 的双币 claim gas，另测 31 个拒绝、超过 256 日的历史权利及重复结转。
7. **复投与回购。** 逐池触达两侧 LP 预算并至少记录一次成功增原 NFT 的证据。测试本次 harvest 才达到门槛、量小保留 harvest、增仓调用失败全部回滚。回购测试首次及后续 21,599/21,600 秒边界、当前预算 10% 及超出 1 个单位、签名后预算变化、过期/换钥、部分成交和输出不足。用本地批处理调用验证 A 成功后同交易 B 跳过，下一交易 B 可成功。对 A 回购后立即复投，并核对二者各自预算、nonce 和时钟。
8. **领取与总账。** 分别领取发行费、平台两币和 Dev 两币。验证创建者 X 指定 Y 时只有 Y 可领 Dev，两个平台角色同地址后可独立换址。每类支付都校验受益人余额差和台账扣减。末块逐项目断言 `初始 mint − 当前 totalSupply = 各来源实际 burn 总和`，逐池核验 LP 与预算，逐币核对实际托管余额、全部负债和未归属转入。
9. **Graph Node 同步及重放。** 部署本地 subgraph，从本次新部署开始同步。等待达到指定最终 block hash，比较四份独立证据：回执逐日志解析、同块 RPC 状态、独立整数模型、GraphQL 实体。断言 2 个主项目、3 个主发行池、每池买卖数量与原币量、每个 NFT 的 L、预算、领取、销毁及费用账本一致。重启后重跑查询。另以本地短分叉回滚和替换块验证旧分支实体消失且新分支没有重复；留下重放前后的区块哈希。

### 6.1 PRD 验收分工

实施报告为 §19 每个编号各设一行，记录责任方、测试名/命令、输入、整数预期、证据位置和实际结果。下表是分组索引。报价服务离线、换钥、收款失败等异常条件用隔离 fixture；已有真实资产不具备可控故障行为时，用可控测试资产验证合约错误路径，并单独标注测试层。

| PRD 编号 | 最小证据 |
| --- | --- |
| AC01–AC09 | 三档供应、三档费率、双权重、币序、粉尘上限/上限+1、无效 decimals/同名异址、预初始化且换 salt 重试 |
| AC10–AC16 | 外部 LP 自收自退、托管能力边界、真实 V3/V4 路由及回滚、授权明细。AC15 前端提示和 AC16 官网发现另记外部责任及观察条件 |
| AC17–AC23 | 逐币累计实收与分配、D+B burn、跨项目角色、外部仓位、重复 harvest、舍入守恒、donate 与未归属转入 |
| AC24–AC28 | 同笔 harvest 后新增 L、noop/回滚差异、失活与容量、回购后可立即复投 |
| AC29–AC36 | UTC 跨日舍入、午夜无人调用、资格启停、部分时段持有、转账组合、系统排除及历史完整性 |
| AC37–AC42 | 双币混合领取、重复项与失败恢复、空周期幂等、30/31 与超 256 周期、未领尾差、已有许可离线提交 |
| AC43–AC53 | 公开提交、首次与后续冷却、cap、预算变化、重放、单交易单成功和跨池时钟隔离 |
| AC54–AC60 | 实收和全额支出、burn 失败回滚、保护库存中的其他 MEME、费用留待后续 harvest、回购与 claim 独立 |
| AC61–AC65 | 发行费精确付款、零与漏填、角色可分离/共用/独立换址、Dev 固定、旧余额承继 |
| AC66–AC70 | 复投 nonce、burn 来源去重、换钥和仅撤销、批量 harvest 跨日拆单重试 |
| FE01–FE04 | 本仓交付预览编码、真实路由 fixture、项目/池查询、只保留 B 的单池输入；前后端验收估值和页面交互 |
| FE05–FE08 | 本仓交付回执与重试语义、实际建仓参数、原币成交及行情关联字段。前后端负责广播恢复、曲线、USD 覆盖和不可编辑发行资料 |

### 6.2 参数测量与退出标准

| 参数 | 实施产物 |
| --- | --- |
| P01 | 用目标启动深度、不同供应量与订单模拟给出 FDV 候选和曲线输入。产品及报价服务负责生产经济取值 |
| P02、P03、P11 | 扫描支持的目标价格范围、双向地址排序、最低有效权重、三档供应量、两端 tick 容量。对齐偏差、最低库存/L 与每池正常粉尘均以整数记录。给出可复现边界、上限相等及超 1 回归 |
| P04、P05、P06 | 分 stock 记录最小回购量、深度、滑点、历史观察不足时的拒签，复投两币上限、有效价格带、最低新增 L 和短时许可的实测候选。签发服务与链上硬约束分别列明 |
| P07、P08 | 对部署配置的发行费、两个收款人、管理地址、签名者做启动校验；保存角色变更、撤销、旧许可失败及新许可成功证据 |
| P09 | 各批次的 gas、30 日双币 claim、冷启动与后续交易、跨 tick、含外部 LP 的成本，和索引同步/重组时间。据实测选择批次上限及确认策略 |
| P10 | 发行资料由前后端冻结，本仓提供链、项目、创建交易的可靠关联键 |

**通过条件。** 在正常限制下运行 fmt、lint、build/size、ABI 漂移检查、Foundry 单元/集成/fuzz/invariant、subgraph codegen/build/映射测试、Docker 启动与健康检查、主网 fork 和真实 Graph Node。记录完整复现命令、依赖/配置、范围、通过数量和失败退出码。核心资金流程须同时具有成功回执、实际余额/仓位及索引结果。逐项列出仍待冻结的生产参数和外部页面验收状态。

**交付证据。** 每次 fork 运行有独立目录，最少保留脱敏 fixture、部署清单、普通交易逐笔明细、业务操作收据、逐池逐币对账、GraphQL 快照、gas 和 AC/FE/P 验收矩阵。签名测试向量使用公开测试材料；运行日志排除私钥、带凭证的 RPC URL 及仍可提交的许可。失败项记录可复现输入和具体阻塞，修复后重跑受影响场景。最终报告列出阶段提交，附 `git diff --stat <起始SHA>..HEAD` 和 `git status --short --branch`，单独说明残留工作区改动。

### 6.3 阶段提交与进度记录

按 §3.1 发行、§3.2 托管与分账、§3.3 分红、§3.4 复投与回购、§4 索引、§5 本地环境、§6 fork 联调与对账划分可复查的阶段。实现、对应测试和所需 ABI 一起提交。阶段完成以其对应验证实际通过为准；最后一阶段还需核对 §6 的交易回执和 GraphQL 证据。

- 开工时在[实施进度文档](Cook_fun_V1_implementation_progress.md)登记实际分支和起始 HEAD。恢复任务时沿用原始基线，比对进度记录与 `git log --reverse --oneline <起始SHA>..HEAD` 后继续。
- 每阶段通过后可在当前分支创建本地 commit，标题说明可复查的改动。提交前核对暂存 diff，只提交本阶段文件和对应进度，保留用户原有改动。验证失败时记录命令、结果和待办，继续修复；全程禁止 push。
- 提交成功后立即以 `git rev-parse HEAD` 取得完整 SHA，与提交标题、完成内容、验证命令、结果及证据路径一起登记。该条进度随下一次本地提交保存。最后一条登记用一次仅含进度文档的本地提交收尾，让最后一个阶段的 SHA 也进入版本历史。这个收尾提交只需在最终报告列出；已登记的阶段提交保留原 SHA，后续修正另建提交。

## 7. 给实施 agent 的 Goal prompt

将下面整段交给拥有该工作区的实施 agent。

```text
/goal 在 /Users/xxx/Desktop/Codex/Cook-core 当前分支，按 docs/Cook_fun_PRD_v1.0_2026-11-20.md 和 docs/Cook_fun_V1_contracts_subgraph_implementation_plan.md 完整实施 Cook.fun V1 的合约、subgraph 和 BSC 主网 fork 验收。把全流程对账通过作为这个 Goal 的完成条件。使用中文，遵循仓库指令与 engineering-suite-ponytail:ponytail full。阶段验收通过后可在当前分支本地 commit。全程禁止 push、切分支、创建 worktree、向公网发交易或发布 subgraph。

按计划 §6.3 划分阶段，以 docs/Cook_fun_V1_implementation_progress.md 作为进度记录。首次开工填写实际分支与起始 HEAD，接续工作时先核对该基线以来的 git log。每阶段完成并通过对应验证后，仅暂存本阶段的改动并复核 diff。每个阶段 commit 成功后立即用 git rev-parse HEAD 取得完整 SHA，在进度文档登记提交标题、完成内容、实际验证命令、结果和证据路径。失败或阻塞写明原因与待办。进度记录随下一次本地提交纳入历史，最后用一次仅含进度文档的本地提交收尾；该收尾 SHA 在最终报告中列出。后续修正另建提交，保留已登记的 SHA 供复查。

开工先读取两份文档，记录当前 branch、HEAD、git status、已有用户改动和旧系统的公共入口。新版独立部署，从新 Factory 部署块索引。保留 .env、deployments、原 PRD、历史部署记录及必要的旧资金查询和领取说明。允许移除已被替代的旧 Hook、Registry、QuickTrade、Stove、实验代码与对应脚本和测试。先核实调用方、历史兼容责任及可复用测试，完成替代和验证后再清理。

按计划 §3–5 实施。先冻结发行预览、关键 ABI、事件和资金不变量，再做 Factory 单/双池原子发行、标准 MEME 与永久历史 TWAB、原发行 NFT 永久托管、逐池逐币累计分账、分红/回购/LP/Dev/平台账本和独立领取。普通买卖直接用官方无 Hook V4。复投和回购采用不同 EIP-712 类型、独立每池 nonce 和共享 policyVersion。区分成功、跳过和回滚对 harvest、预算、nonce、时钟的影响。同交易全平台最多一个成功回购。每个资金入口核查权限、接收方、外部调用、授权、整数边界、实际到账/支出、重入和状态回滚。

合约、ABI 导出、subgraph schema/manifest/mapping、部署配置、Docker/Make 和测试同步修改。subgraph 成交量只消费已登记池的官方 Swap，累计销毁只消费实际 MemeBurned，双币按各自单位建账。交付签名规范、测试签发器、样例查询和参数实测。生产行情/签发、keeper、网页和官网收录归外部团队；在验收矩阵标出依赖及实际证据。

按 §2 固定 BSC 上游块 134631242 并校验哈希，使用 .env 的 BSC_RPC_URL 只读。向本地 Anvil 签名前核对本地 endpoint、独立 chain ID、fork 来源、官方部署与代码哈希。选 Universal Router 2.1.1 和计划指定 Quoter。只在本地模拟持币地址转入少量现有 SPCXB、TSLAB，备资后停止模拟。用 COOK_TEST_USER1_PRIVATE_KEY、COOK_TEST_USER2_PRIVATE_KEY、COOK_TEST_USER3_PRIVATE_KEY 签名业务交易。日志和报告脱敏。

用真实资产发行 M1/SPCXB 和双池项目 M2/SPCXB、M2/TSLAB。每个池至少 12 买 + 12 卖，每个方向使用不同数量，一共至少 72 笔独立、成功、可查回执的普通用户交易。另走固定块已经存在的 USDT/stock 上游池，验收 V3→发行 V4、既有 V4→发行 V4 及两个反向卖出路径。分别校验最终 minOut、残留和失败时的原子回滚。不要自建上游池、用模拟报价替代回执，或将回购计入 72 笔普通成交。

按 §6 实跑外部 LP、原生池捐赠与直接转金库、两币 harvest、累计舍入、UTC 分红/空日结转/双币领取、原 NFT 自然复投、精确输入回购与 burn、发行费/平台/Dev 领取及角色换址。逐轮记录原始整数、gas、NFT/池状态、钱包和金库余额、nonce、时钟与事件。另补所有 PRD 边界及失败用例。同一最终 block hash 比较独立整数模型、回执、RPC、GraphQL 四份数据。验证动态模板创建块、重启和短分叉重放。

建立 AC01–AC70、FE01–FE08、P01–P11 逐项矩阵。运行并修复 fmt、lint、编译尺寸、ABI 检查、Foundry 单元/集成/fuzz/invariant、subgraph codegen/build/映射测试、Docker 健康检查、fork 全流程与 Graph Node 索引。校准值提供测量依据及部署配置校验，明确测试候选值和生产冻结值。不要靠删断言、放宽限制、换 mock 或省略失败路径通过验收。

遇到可恢复故障先诊断、修复并重跑，外部阻塞须给出复现证据并继续其余独立工作。最终用中文给出修改和清理清单、实际运行命令、逐池成交及资金对账、GraphQL 证据、gas、参数和未验证事项。附进度文档路径、本地提交清单、从起始 SHA 到 HEAD 的 git diff --stat 和 git status --short --branch，核对每个阶段提交都能从进度记录定位。
```
