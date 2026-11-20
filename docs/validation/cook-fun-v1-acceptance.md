# Cook.fun V1 验收

## 第三轮 BSC fork 结果

当前正式 PRD 的三池流程在 `temp/cook-v1-run-cDn1y3/` 完成，源链 56、本地链 31337，使用 SPCXB、TSLAB、USDT 和已有官方 V3/V4 池。回执、独立整数模型、RPC 与 GraphQL 在块 `134631611`、`0xde9bfa4d27f85bb14f1bda59094f18c67cf2dd024790a3ca5f81805754de5b71` 一致。两份第二轮档案也在独立副本通过相同的离线门槛。

| 场景 | 第二轮 Full | 第二轮 Resume | 第三轮 Full |
| --- | ---: | ---: | ---: |
| 回执总数 / 成功 / 预期回滚 | 335 / 328 / 7 | 336 / 329 / 7 | 335 / 328 / 7 |
| 原始日志 / 索引业务事件 | 1,266 / 364 | 1,267 / 365 | 1,266 / 364 |
| 单 stock / 双 stock 发行，登记池 | 1 / 1，3 | 1 / 1，3 | 1 / 1，3 |
| 每池普通买 / 卖，全局独立普通哈希 | 12 / 12，72 | 12 / 12，72 | 12 / 12，72 |
| 成功多跳 / 多跳最终 minOut 回滚 | 4 / 4 | 4 / 4 | 4 / 4 |
| 发行池 Swap / harvest 池条目 / 原 NFT 复投 | 80 / 67 / 3 | 80 / 67 / 3 | 80 / 67 / 3 |
| 实际回购销毁 / 回购跳过 / 全部 burn | 4 / 3 / 11 | 4 / 3 / 11 | 4 / 3 / 11 |
| 奖励币周期 / TWAB 检查点 / RPC TWAB 核对 | 63 / 219 / 170 | 63 / 219 / 170 | 63 / 219 / 170 |
| 成熟双币分红事件 / 空期结转事件 | 60 / 2 | 60 / 2 | 60 / 2 |
| 平台领取 / Dev 领取 / 发行费领取 | 4 / 5 / 1 | 4 / 5 / 1 | 4 / 5 / 1 |
| 30 日双币领取实际 gas | 3,488,911 | 3,488,911 | 3,488,899 |
| Graph 重启后同块核对 / 短分叉成功回执 | 通过 / 5 | 通过 / 5 | 通过 / 5 |

第三轮 30 日双币领取交易为 `0x722abff23651c6829558fd8efaf3a46e6ab3f3b4c487d27b05c014fd827fcca9`。第二轮 Full 和第三轮的交易输入同为 1,188 字节，第三轮的 calldata 多一个零字节，对应 12 gas 差值。两轮都支付 `29877757599987` SPCXB 和 `30493890313543` TSLAB 最小单位。逐池买卖各有 12 个独立输入档，见第三轮 `ordinary-summary.json` 与 `trades.jsonl`。凭证 `verification.json` 封存这两份文件，并列出四条成功多跳、实际回购及领取统计。Graph 短分叉替换头为 `0xb2f40d165af705e7a676f009386052da137e76bddec566144542ebc9a6090f28`。五笔回执和五个 GraphQL 块快照见 `graphql-replay.json`。

### P09 独立八池交易

独立 Anvil 从同一 BSC 源块 `134631242` 启动，本地 31337。登记九个不同发行池，先在各池通过官方 Router 买、卖各一次，令两个币种都有可收费用。最后一笔准备交易所在块为 `134631309`。八池批收另起一笔交易。逐池 `FeesHarvested` 同原 NFT 和原生转账核对，逐币资产实物、负债增量相同，未归属余额不变。SPCXB 和 TSLAB 的总负债各增 `4119999999996`、`4159999999996` 最小单位。每个 MEME 的负债增量等于本池实收减即时销毁。

| 交易 | 状态 | receipt.gasUsed | 交易哈希 |
| --- | --- | ---: | --- |
| 八池独立 harvest | 成功 | 5,948,508 | `0xb386243f237cd922453e73df989705f4b376394d74988f272416ad5f4dc8fa4e` |
| 九个有效池 | `InvalidBatch`，零日志，池/NFT/费用/总供应及币种余额和负债快照一致 | 26,732 | `0xd3be753eb3da29e0a852f114279e050e70d8c7de6eb70a39ffc971f5a1d4efed` |
| 第九池单独 harvest | 成功，两币均有实收 | 783,242 | `0x58da21d91718e47a70c61efb93b03be4ef348d4a5e69675e00c3f4325c52d0a6` |

八池回执位于块 `134631310`、`0xb2f5dee0dd076e0222cfad18532e0eb48cc8fab0ac0b9d07db21fb7defacf1ca`。八个 poolId、八个原 NFT ID、十六项币种实收、即时销毁及净负债增量，以及九池拒绝前后快照，均在 `temp/cook-v1-run-BmVCvA/p09.json`。文件 SHA-256 为 `a1c6cb5f0bb91759a34496147f9d2642e268fda262d5388c9ed4b175a5630293`。三笔回执已逐字段从该节点重读，对账和重读日志见 `temp/cook-v1-round3/p09-{receipt-model,rpc-verification}.log`。8 是测试候选值。

## 早期 BSC fork 结果

主验收证据位于 `temp/cook-v1-run-ziB2XD/`。Anvil 1.8.3 从 BSC 56 的块 134631242 建立 chain ID 31337 的独立链，固定块哈希为 `0xaebfa60ac4db309349e1f54c609d7873eaaa489ddcdc4e5f423d9ff069673b9a`。8 个依赖代码哈希、V4 相互引用、4 个既有上游池和三个业务钱包均在签名前核对。备资回执记录每人实收 0.01 SPCXB、0.01 TSLAB 和 2 USDT，备资后立即结束 impersonation。

在区块 **134631612**（`0xb0a9e3bae9e398980334917b2abe0f12fad5f877c6bb7acddcfe7b95e5ef1dc4`），回执、独立整数模型、RPC 状态及日志查询、GraphQL 四方一致。逐轮用原始 ERC-20 Transfer 和官方 Swap、ModifyLiquidity 核对 harvest 到账、增仓投入及回购支出。Graph Node 索引了 2 个主项目、3 个发行池、80 条发行池 Swap、11 笔实际销毁、63 个奖励币周期及 4 项资产总账。80 条 Swap 由 72 笔普通交易、4 笔多跳在发行池的成交和 4 笔回购组成。Graph Node 重启后再次按相同块哈希核对。详细查询见 [reconcile.graphql](../../subgraph/v1/reconcile.graphql)。

### 普通交易

| 池 | 买 / 卖 | stock 原始成交量 | MEME 原始成交量 | 成交 gas 范围 |
| --- | ---: | ---: | ---: | ---: |
| M1/SPCXB | 12 / 12 | 1406129515903641 | 399264895380478545612 | 172360–213864 |
| M2/SPCXB | 12 / 12 | 1444020900107453 | 19400731379096273756195 | 172256–213824 |
| M2/TSLAB | 12 / 12 | 1486419255966394 | 54712101394284056481130 | 171167–229146 |

逐池的买、卖各有 12 个不同输入量，全局共 72 个成功交易哈希。逐笔输入、实际到账、官方 Swap、价格、tick、活跃 L 和 gas 见 `trades.jsonl`。两种上游市场、正反四条路径分别通过实际到账断言和过高最终 minOut 的真实回滚回执，钱包、Router 中间资产及 V4 池状态均按前后差值核对。

| 既有上游路径 | 输入原始整数 | 输出原始整数 | gas |
| --- | ---: | ---: | ---: |
| USDT → SPCXB V3 → M1 V4 | 10000000000000000 | 20791809337509070196 | 262244 |
| M1 V4 → SPCXB V3 → USDT | 10395904668754535098 | 4895603057860010 | 260113 |
| USDT → TSLAB V4 → M2 V4 | 10000000000000000 | 949922275734890154027 | 172142 |
| M2 V4 → TSLAB V4 → USDT | 316640758578296718009 | 3068488327157466 | 169887 |

### 资金与仓位

| 资产 | 金库实物余额 | 已记账负债 | 未归属 |
| --- | ---: | ---: | ---: |
| SPCXB | 76066870860759 | 76066870860613 | 146 |
| TSLAB | 28981704805522 | 28981704805449 | 73 |
| M1 | 545 | 474 | 71 |
| M2 | 5824 | 5682 | 142 |

| 池 | stock 实收 | MEME 实收 | 原 NFT 初始 L | 原 NFT 最终 L | 复投 / 回购 nonce |
| --- | ---: | ---: | ---: | ---: | ---: |
| M1/SPCXB | 62567122338160 | 1349295359563586548 | 41333315114585629136165 | 41333315645743699662799 | 1 / 2 |
| M2/SPCXB | 74694393999968 | 167985179449568211993 | 199601589453818408488628 | 199601599034030160061404 | 1 / 1 |
| M2/TSLAB | 76234725783858 | 287793656311165485713 | 51678956358763290919279 | 51678966275266057551280 | 1 / 1 |

M1 的累计销毁为 `1482423477592041349`，M2 为 `348610265028074060489`，均等于初始 mint 减同块总供应。原生发行费累计领取 `20000000000000000` wei。M2 30 个真实有预算周期共支付 `29877757599987` SPCXB 和 `30493890313543` TSLAB 最小单位。仓位、本息、角色切换和签名策略变更见 `fund-rounds.jsonl`、`receipts.jsonl`、`rpc-reconciliation.json`。

实测 Factory 部署 9,872,183 gas，M1/ M2 发行 1,981,690 / 2,469,530 gas，harvest 为 160,580–1,459,419 gas，首次回购 259,101 gas，三次原 NFT 复投 542,003–556,617 gas，30 日双币领取 3,488,391 gas。

创建块重放中，USDT 一跳项目的发行和首买在同块 `0x171464c9cf3cb1482aa0bf0de12ce75b092116209aab438c618f6edc5f6f90a6`，供应、粉尘、买方余额和成交数一致。反向一跳也实际成交。Graph Node 丢弃的分支头为 `0x39cdab5a25a890391aa32cd5fd882d784a80307d806cc0e4bbb869898a0ae691`，替换为 `0x0c831245293af4a87fa4403dc678ea6476bc3208eccac5d75c7ce073b6cd180c`，分叉项目与旧分支实体消失，两个主项目的状态保持一致。重放流程耗时 15,753 ms。证据为 `graphql-replay.json` 和 `temp/cook-v1-graph-restart.log`。

Compose 的独立复跑位于 `temp/cook-v1-run-ayLgNR/`，主对账块为 `0x2f64589ae329d7585e8387008abdf20609e4c31809f4bba538c0e11b9343592c`。带有效事件的替换分支在同一个 CREATE2 地址重新发行，并将首买输入加倍为 `20000000000000000` USDT 最小单位。GraphQL 确认旧买卖两条记录均消失、新首买只入账一次，主项目保持一致。替换头为 `0x0a94e6767bc47704dc80662c9d2a74737937df77cab2beeb4527ac8180176c1c`，用时 115,305 ms。原始回执在该目录的 `graphql-replay.json`。

### 参数实测

同块预览扫描 126 个池输入，覆盖三档供应、两种地址排序、最低 1 bps 权重及候选 tick 上下界。最大观测粉尘为 `14838636065` MEME 最小单位，最大价格偏差整数部分 48 bps，最小观测库存 `2100000000000000000000`、最小 L `676566113829122`。另用 2,500、10,000、40,000 USDT 测试 FDV 对三档供应模拟 25%/50%/90% 的原生启动曲线。原始值见 `calibration.json`。这些是测试观察值，生产阈值、许可拒签与行情策略仍待责任方冻结。

## AC01–AC70

证据层次为「fork」真实 BSC 资产和官方合约、「Foundry」本地真实 V4 Core/PositionManager 和受控边界资产、「Graph」同块真实 Graph Node。外部项在矩阵逐行标明。

| 编号 | 责任与证据层 | 测试及整数边界 | 结果 |
| --- | --- | --- | --- |
| AC01 | 合约 · Foundry/fork | `test_singleLaunchAllSupplyAndFeeTiersAndBothSortOrders`，三档供应，单池入仓加粉尘等于 mint | 通过 |
| AC02 | 合约 · Foundry/fork | `test_dualLaunch70_30And90_10AndFirstBuyBothPools`，两权重和为 10000，M2 同一回执两 NFT | 通过，`launches.json` |
| AC03 | 合约 · Foundry | `test_perPoolDustAtLimitAndOneUnitAbove`、`test_dualLaunchDustLimitIsCheckedIndependentlyForEachPool`、`test_vaultRejectsOneUnitLessThanExpectedEvenWithinDustLimit`、`test_failedSecondPoolRollsBackFirstPoolAndFee` | 等于上限成功，两池分别超 1 或未按预期入仓回滚 |
| AC04 | 合约 · Foundry/fork | 三池预览断言两种原币顺序，MEME 为 currency1 时初始活跃 L 为零；原 NFT L 正，首买有实际到账 | 通过，`launches.json`、`trades.jsonl` |
| AC05 | 合约 · Foundry | `test_rejectInvalidDecimalsInEitherPosition`，两边分别拒绝 6、8、错误编码和 revert | 通过 |
| AC06 | 合约/索引 · Foundry/Graph | `test_sameTickerIsAddressScoped` 验证同名异址；`test_sharedStockAcrossProjectsAndEqualCumulativeReceipts` 核对地址和 poolId 隔离 | 通过，链外行情地址映射归行情方 |
| AC07 | 合约 · Foundry | `test_preinitializedSecondPoolAllowsSameCreatorToChangeSalt`，失败费增量为 0，换 salt 后按预览发行 | 通过 |
| AC08 | 合约 · Foundry/fork | 三档原生费率 10000/20000/30000 pips；双池共用同费率 | 通过 |
| AC09 | 合约 · Foundry | `test_invalidParamsRejectedInPreviewAndCreate`，查非法供给、费率、Dev、分配、权重、重复币和目标 tick | 通过 |
| AC10 | 合约 · Foundry/fork | `test_externalNftAccruesItsOwnFeesAndRedeemsItsPrincipal`，原生收销分开，外部 L 退出归零 | 通过，ExternalLPMint/Collect/Withdraw |
| AC11 | 合约 · Foundry | `test_custodyCannotTransferOrUsePositionByAnotherAccount`、`test_unlockRequiresManagerAndActiveBuyback`，无 LP 本金出口 | 通过，ABI 与独立审核 |
| AC12 | 联调 · fork | `USDT-V3-V4` 和 `MEME-V4-V3-USDT` 使用固定块真实池，钱包只收到末端币 | 通过 |
| AC13 | 联调 · fork | `USDT-V4-V4` 和 `MEME-V4-V4-USDT`，原生两池 Swap 与实际到账闭合 | 通过 |
| AC14 | 联调 · fork | 四种 `FinalMinOutRollback`，精确报价输出加 1 的最低值导致 status 0，钱包、Router、V4 池状态恢复 | 通过，`receipts.jsonl` |
| AC15 | 联调/前端 · fork | `ApproveERC20`、`ApprovePermit2`、成交各有独立回执 | 本仓通过，页面提示待前端 |
| AC16 | 官网 | 新项目在本地链验证标准 Router；公开官网发现需目标链市场和可成交订单 | 外部待验，无公网部署 |
| AC17 | 合约 · Foundry | `test_cumulativeNineAndOneAcrossUtcBoundary`，F=9 舍入 4，F=10 舍入 0，第二轮分出 5 | 通过 |
| AC18 | 合约 · Foundry/fork | `test_burnFailureRevertsFeeTransferAndLedger`，MEME D+B burn，异常恢复供给和台账 | 通过，另有实收及 Graph 证据 |
| AC19 | 合约 · Foundry | `test_sameAssetAsMemeInOneProjectAndStockInAnother`，同一地址在两池按角色分配 | 通过 |
| AC20 | 合约 · Foundry/fork | 按捐赠、活跃 L 及 Q128 独立算两份仓位应收，Cook 只收原仓位份额 | 通过，外部 NFT 独立收款 |
| AC21 | 合约 · Foundry | `test_realBothCurrencyFeesAndUnassignedDirectTransfers`，无新增费用重复收取的 F 增量为 0 | 通过 |
| AC22 | 合约 · Foundry | `test_sharedStockAcrossProjectsAndEqualCumulativeReceipts`，9+1 和一次到账 10 的完整账本相等 | 通过 |
| AC23 | 合约/索引 · fork | `NativePoolDonation`、`UnassignedStock/Meme`，四币未归属 146/73/71/142，成交只由 Swap 增加 | 通过，RPC 与 Graph |
| AC24 | 合约 · Foundry | `test_compoundSameHarvestAndThenOnlyOriginalNftIncreases`，两侧预算先为零，同笔 harvest 后增 L | 通过 |
| AC25 | 合约 · fork | 三条 `CompoundOriginalNft`，owner、tokenId、原区间固定，支出精确扣 LP 预算 | 通过 |
| AC26 | 合约 · Foundry | `test_compoundSkipKeepsHarvestAndSamePermitCanRetry`、`test_compoundRealIncreaseFailureRevertsHarvestThenRecovers`，余额不足保留收账，实际传款失败全笔回滚 | 通过 |
| AC27 | 合约 · Foundry | `test_compoundAtLaunchBoundaryDoesNotTouchLedgersOrNonce`、`test_externalTickCapacityPreventsCompoundAndAllowsHarvest`，外部 NFT 填满端点时拒增仓 | 通过 |
| AC28 | 合约 · Foundry/fork | `test_lpStockSpendCanExceedBuybackCapAfterBuyback`，同交易复投保持回购时间，签名及价格保护 | 通过 |
| AC29 | 合约 · Foundry | 23:59:59 入账周二 3；00:00:00 入账周三 1，周二预算封存 | 通过 |
| AC30 | 合约 · Foundry/fork | `test_halfDaySoleHolderReceivesEntireDayAndNoMidnightCallNeeded`，历史检查点外推到 UTC | 通过 |
| AC31 | 合约 · Foundry/fork | 唯一正权重、半天开启的账户领取 100% 两币当日预算 | 通过 |
| AC32 | 合约 · Foundry/fork | `test_optOutAndReenableRetainsTenHoursAndHistoricalClaim`，4+6 小时权重，余额转光后仍领 | 通过 |
| AC33 | 合约 · Foundry | `test_transfersBurnAndSameTimestampRoundTripIntegrateCorrectly`，双开启、单开启、自转、transferFrom，个人积分和等于全局 | 通过 |
| AC34 | 合约 · Foundry | 同时间戳互转 333 MEME，零附加秒；随机区间模型 1000 样本 | 通过 |
| AC35 | 合约 · Foundry | `testFuzz_permanentWeightAgainstIndependentTimeSlices`，420 日后复查原日权重 | 通过 |
| AC36 | 合约 · Foundry | `test_systemAddressesCannotEnrollAndSmartWalletCan`，零、dead、Factory、Vault 和 PoolManager 排除 | 通过 |
| AC37 | 合约 · Foundry/fork | `test_batchAtomicityDuplicateEpochAndSingleAssetFallback`、`test_transferCannotReenterClaim`，已领项跳过，三项付款失败原子恢复 | 通过 |
| AC38 | 合约 · Foundry | 暂停 B 的转账，A 可单独收，B 恢复后按原预算领取 | 通过 |
| AC39 | 合约 · Foundry/fork | `test_emptyEpochRollsOncePerAssetToNextFullUtcDay`，两币来源期归零，目标仅增加一次 | 通过 |
| AC40 | 合约 · Foundry/fork | 30 期双币的 60 个付款事件，31 项拒绝；431 日和相隔 256 日的真实资助周期可领 | 通过。第二轮实付 3,488,911 gas，第三轮实付 3,488,899 gas |
| AC41 | 合约 · Foundry | `test_timeWeightedTwoToOneLeavesRemainderInEpoch`，2:1 领取，实际 1 个最小单位尾差仍作负债 | 通过 |
| AC42 | 合约/签发 · Foundry/fork | 本地一次签发后由独立钱包提交。过期、撤销、已消费许可拒绝。无许可的 harvest、claim、结转通过 | 本仓通过，生产签发服务待外部验收 |
| AC43 | 合约 · Foundry/fork | 无 MEME 钱包和批处理合约可执行；`test_exact1000UnitBuybackBudgetWithZeroDividend` | 通过 |
| AC44 | 合约 · fork | `RepeatBuybackBeforeCooldown`、`RepeatBuybackAtCooldown`，21599 跳过、21600 成功 | 通过 |
| AC45 | 合约 · fork | `FirstBuybackBeforeCooldown`、`FirstBuybackAtCooldown`，原创建时间与边界精确到秒 | 通过 |
| AC46 | 合约 · Foundry | `test_minimumBudgetSkipAndSignedAmountSurvivesBudgetIncrease`，预算缺口保持 nonce 和时钟，补足后按原 q | 通过 |
| AC47 | 合约 · Foundry | Bp=1000，q=101 拒绝，q=100 交易，实际账本余额 900 | 通过 |
| AC48 | 合约 · Foundry | 预算增大沿用原 q；减少需要先成功消费该池 nonce，旧许可随即拒绝；执行时重算 cap | 通过 |
| AC49 | 合约 · Foundry/fork | 直接转库的股币、LP/Dev/分红不增加 cap，同币跨项目负债被隔离 | 通过 |
| AC50 | 合约 · Foundry | EIP-712 双向量，换 chainId、Vault、池/币、q、minOut、deadline 拒绝 | 通过 |
| AC51 | 合约 · Foundry/fork | 换提交人重放已消费 nonce 拒绝，历史许可最多一次成功 | 通过 |
| AC52 | 合约 · fork | `SingleSuccessAcrossPools`，同 tx B 成功，C 明确 skipped，C 预算/nonce/时钟仍原值 | 通过 |
| AC53 | 合约 · fork | `OtherPoolNextTransaction`，紧随批处理的独立 tx 可成功处理 C | 通过 |
| AC54 | 合约 · Foundry | 不足 minOut、受控 burn 失败均回滚价格、资产、供应和回购状态 | 通过 |
| AC55 | 合约 · Foundry/fork | `test_buybackLeavesConcurrentDirectMemeTransferUnassigned`，付款回调直转 23 单位仍留金库；已有权益币同步核对 | 通过 |
| AC56 | 合约 · Foundry | `test_partialSwapAndOverflowedMinOutRollBack`，真实 V4 区间耗尽造成部分成交，整笔回滚 | 通过 |
| AC57 | 合约 · Foundry | `test_buybackBindsTargetAmountAndTimeAndRejectsMissingMinOut`，minOut=0 和超 deadline 均拒绝 | 通过 |
| AC58 | 合约 · Foundry/fork | 回购当笔 F 不变，后续 harvest 才把买回 LP 收益入账 | 通过 |
| AC59 | 合约 · Foundry | 小额跳过后预算原样留存，cap=100 时 q=101 拒绝 | 通过 |
| AC60 | 合约 · Foundry/fork | 签名入口与领取互相独立，领取回执只出现资产支付事件，无 Swap | 通过 |
| AC61 | 合约 · Foundry/fork | 单、双池各收一次 0.01 BNB；42 wei、自定义角色、差 1 wei 和第二池失败用例 | 通过 |
| AC62 | 合约 · Foundry/fork | 两类平台角色分离与共用，领取原生费后 ERC-20 账本不受影响，反向亦独立 | 通过 |
| AC63 | 合约 · Foundry/fork | 创建者、Dev 分离，拒绝 zero Dev，`CreatorCannotClaimDev` 失败，原 Dev 精确到账 | 通过 |
| AC64 | 合约 · Foundry/fork | 历史及未来发行费换址，`TradeRecipientHandoff` 独立换址，旧角色权限失效 | 通过 |
| AC65 | 部署/合约 · Node/Foundry | `tools/v1-fixture.test.mjs` 漏填/空值拒绝；显式 0，单、双池 0 wei 成功，1 wei 拒绝 | 通过 |
| AC66 | 合约 · Foundry | 同许可不足、增仓失败、到位重试只成功一次。过期或区间不符拒绝，nonce 独立 | 通过 |
| AC67 | 合约/索引 · Foundry/fork/Graph | 持有人自烧与超过余额回滚，11 笔 burn 按事件去重，自初始 mint 到剩余供应守恒 | 通过 |
| AC68 | 合约 · Foundry | `test_policyRotationAndIndependentRevocationApplyToBothTypes`，换 signer、换回旧 signer，版本始终增加 | 通过 |
| AC69 | 合约 · Foundry/fork | `RevokeQuotePermits`、`RevokedQuoteRejected`，保留 signer 仅递增。未授权拒绝，旧复投同样失效 | 通过 |
| AC70 | 合约 · Foundry | `test_batchFailureRecoverNextDayAndIsolateFailedClaim`，第二池失败使首池回滚，A 次日拆单按实际 UTC 日入账 | 通过 |

## FE01–FE08

| 编号 | 本仓交付及证据 | 外部负责与状态 |
| --- | --- | --- |
| FE01 | 预览输出 stock/MEME Q96、两边目标和对齐结果，规范给出 0.002×10=0.02 | 创建者估值 UI 及后端换算待验 |
| FE02 | 四条真实多跳及最小到账失败回执，分叉补充 USDT 直连双向成交 | 钱包引导、无报价时提示待前端验 |
| FE03 | Graph 从直接 Factory 交易还原 Launch 与两个池及实际初价 | 链外估值缺失文案和页面仍待验 |
| FE04 | `test_singleBUsesItsOwnTarget`，只保留 10000 bps 的 B 池并保持其起价 | 0/100 表单与缺失起价 UI 待验 |
| FE05 | `PoolAlreadyInitialized` 回执失败与更换 salt 的真实恢复语义 | 刷新页面恢复已广播事务待验 |
| FE06 | 正粉尘、对齐起点、原始区间/L/入仓均有预览实测，`calibration.json` 提供曲线整数 | 曲线确认页待前端验 |
| FE07 | 两币不混价，双池映射例验证 10 A、20 B、300 MEME，Graph 实际 USD 为 null | 交易时点行情和全/部分覆盖展示待验 |
| FE08 | Factory/Token 只固定名称、符号和每次创建关联键，ABI 审阅 | 链外非编辑约束和所有角色写入拒绝待验 |

## P01–P11

| 编号 | 实测或已确认项 | 状态 |
| --- | --- | --- |
| P01 | 三档供应及 2,500 / 10,000 / 40,000 USDT 的预览曲线，净售出 25% / 50% / 90% 原币量 | 测试候选，经济取值待产品 |
| P02 | spacing 60、宽度 60000，起点 tick 候选 [-300000,120000]，允许偏差 61 bps。第二轮 252 个在界池输入的观测偏差向下取整最大 59 bps，12 个越界输入均拒绝。用合约的 Q96 向下取整规则穷举 7,001 个离散起点和两种币序， 1 Q96 单位低于各自下一网格时最大需要 60 bps。 | 测试候选，生产范围及偏差上限待冻结 |
| P03 | 两种地址排序、1 bps 库存权重及三档供应，最小观测库存 2100000000000000000000，最小 L 676566113829122。局部故障测试核对满 tick 容量 | 测试候选，部署参数仍待冻结 |
| P04 | `permits.jsonl` 记录各 stock 的 q、预期输出、实际支出与 gas；门槛最小取 1 用于测试 | 生产最小量和经济阈值待签发团队 |
| P05 | 测试 TTL 180 秒、报价输出的 99% 最低值、固定块实际报价和部分成交回滚 | 生产行情历史、薄深度拒签与异常阈值待签发团队 |
| P06 | 实测原 NFT 两币支出、±0.1% sqrt 许可带、最小新增 L=1、超范围和低量跳过 | 测试候选，生产许可区间与最低量待冻结 |
| P07 | 明确 fee 值存在并检查零，标准 10000000000000000 wei，两个角色分别配置并可独立转让 | 链上规则通过，生产地址待填 |
| P08 | 独立报价管理和测试 signer，版本递增、换钥、保留 signer 独立撤销 | 链上规则通过，生产多签与 signer 待填 |
| P09 | 官方 BSC 部署 fork 的独立八池 harvest 为 **5,948,508 gas**，九个有效池拒绝且账本不变。Foundry 串行准备并在同一测试读取 `gasleft()` 差值为 5,366,748。早期实现 30 日双币回执 3,488,391 gas，第二轮 3,488,911，第三轮 3,488,899。Graph Node 重启、同块创建和短分叉通过。详见[第三轮结果](#第三轮-bsc-fork-结果)。 | 8 池为测试候选。生产 gas 余量、批量参数、索引确认策略与 keeper 轮次待冻结 |
| P10 | 每个项目的链、地址、创建交易哈希、区块哈希和不可变参数可查询 | 链外资料固定归前后端 |
| P11 | 第二轮 252 个池输入的最大观测粉尘为 14838636065。候选上限 100000000000000，等于上限及超 1 回滚已测。 | 测试候选，生产粉尘上限待冻结 |

## 复现与验证清单

| 实际命令 | 结果与日志 |
| --- | --- |
| `make verify-deps`；`make fmt lint build abi-check` | 通过，`temp/cook-v1-final-static.log`。Vault runtime 24,526 B，离 EIP-170 上限还有 50 B |
| `make test` | 470 个 Foundry 测试、14 个 Python 模型测试。含 V1 invariant 的 64 runs、4096 calls、0 revert。见 `temp/cook-v1-final-tests.log`、`temp/cook-v1-invariant.log` |
| `npm run test:deploy`；`node --test tools/rpc-provider.test.mjs tools/v1-fixture.test.mjs` | Node 部署与 RPC 边界测试通过。签名传输拒绝重定向和环境代理，例示少量数据留在 loopback |
| `make subgraph-check` | codegen、WASM build、3 项 Matchstick 映射测试通过，`temp/cook-v1-final-subgraph-check.log` |
| `COMPOSE_PROJECT_NAME=cook-v1-verify make up` / `make down` / `make up` / `make delete` | 在隔离 Compose 项目核对健康、链余额、数据库行、IPFS CID 与三个 named volume 的保留/删除，`temp/cook-v1-docker-volume-test.log` |
| `COMPOSE_PROJECT_NAME=cook-v1-final make up`、`COMPOSE_PROJECT_NAME=cook-v1-final make fork-test` | 独立全流程通过，`temp/cook-v1-final-{up,fork}.log` |
| `COOK_V1_RPC_PORT=18645 node --env-file=.env script/v1-preflight.mjs` | 核对本地 31337、BSC 固定块、8 个代码哈希和 V4 引用，并复测 4 个既有上游池的 8 个原始整数报价，`temp/cook-v1-final-preflight.json`、`temp/cook-v1-fixed-upstream-quotes.json` |
| `node script/v1-reconcile.mjs temp/cook-v1-run-ayLgNR` | 相同块哈希下重新拉取 RPC 日志和 GraphQL，逐轮四方核对，`temp/cook-v1-final-docker-four-way.log` |
| `node --env-file=.env script/v1-replay.mjs temp/cook-v1-run-ayLgNR` | 有效替换分支的发行、首买和动态模板重放通过，`temp/cook-v1-eventful-replay.log` |
| `COOK_V1_RPC_PORT=18645 node script/v1-calibrate.mjs temp/cook-v1-run-ziB2XD` | 固定主验收块的 126 个发行池输入和 9 条 FDV 曲线出具整数证据 |
