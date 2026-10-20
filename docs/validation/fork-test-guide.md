# BSC Testnet Fork 全生命周期演练说明

唯一入口：

```bash
make fork-test
# 使用其他部署配置：
make fork-test DEPLOY_CONFIG=deploy/config.yaml
```

当前入口从最新 BSC Testnet（chain ID 97）建立隔离 Anvil fork，复用已有 Uniswap V4，按真实部署 YAML 部署 Cook、CookAssetRegistry 和 Gateway，从 Stove API 发现并登记 18 位 ShareToken，取得真实签名报价后买入股票，再运行双市场、25 角色、三窗口 Holder、四类 LP、收益分账、回购与失败场景。所有链上写交易只发送 localhost。

新版运行结果以本次 evidence 为准；旧 Mock/V4 自部署成功记录不能证明本轮真实 Stove 买入通过。

实现文件：

- `script/run-fork-test.sh`：读取部署配置中的上游、最新块、fork 启停、Cook 编译和归档。
- `tools/fork-test-config.mjs`：复用生产配置校验，限制本地输出，并核对既有 V4 清单、链上代码、receipt 和构造绑定。
- `tools/fork-test-stove.mjs`：复用资产发现登记与报价鉴权，执行 Gateway 股票买入和资产核算。
- `script/fork-test-lifecycle.mjs`：运行 Cook 生命周期及原有独立整数参考模型。

## 1. 配置和环境

部署参数直接来自 `DEPLOY_CONFIG`，默认 `deploy/config.yaml`。保留该文件的发行费、两类初始收款人、Gateway Router、初始结算币、owner 和 V4 绑定。仅将交易 RPC 改为本次 localhost、确认数改为 1、输出改为本次运行目录；不改写原配置或公网部署清单。

`forkTest` 配置块指定：

- `uniswapDeployment`：默认 `deployments/uniswap-v4/bsc-testnet.json`，必须与部署配置的 PoolManager 地址/hash 一致。
- `stoveConfig`：默认 `deploy/stove-fork.yaml`，复用报价 API、exchange 和超时配置；Router/结算币以部署 YAML 为准。
- `registrationConfig`：默认 `deploy/stove-assets.json`，仅作为资产同步参数模板，Registry 地址覆盖为本轮新部署地址。
- `ticker`：默认 `TSLAs`。Cook 要求 18 位配对资产，不能使用 0 位整股 `TSLA`。
- `maxStockAmount`：默认 3 股；请求总量、报价输出、发送前模拟与实际到账均检查累计上限。不会为补足场景而自动追加买入。
- `purchaseAssets`：默认 `[initial]`，只使用 USDT 买入；Stove 测试网不支持 USDC 报价。Gateway 的可选第二币白名单不参与买入测试。
- `rpcUrlEnv`：可选的 fork 上游 RPC 环境变量名；未配置时优先使用非空 `BSC_TESTNET_FORK_RPC_URL`，再使用生产部署的 RPC 变量。固定块 fork 需要该节点可持续读取历史状态。
- `nativeBalance`、`roleNativeFunding`、`rolePairedFunding`：默认部署者 100 本地 BNB、每角色 0.05 BNB 和 0.08 股 ShareToken；25 个角色共需 2 股，由 USDT 单笔购买，符合当前 QA 的整股 lot。

`.env` 需要配置部署 YAML 指定的 RPC/部署私钥，以及：

```dotenv
BSC_TESTNET_RPC_URL=<BSC Testnet RPC>
COOK_DEPLOYER_PRIVATE_KEY=<deployment signer>
STOVE_TOKENS_API_URL=<complete chain 97 share-token list URL>
STOVE_API_KEY=<QA API key>
STOVE_API_SECRET=<QA API secret>
# 推荐：支持固定历史块状态的 fork 专用 RPC
BSC_TESTNET_FORK_RPC_URL=<historical-state-capable BSC Testnet RPC>
# 可选：覆盖 Stove API origin
STOVE_API_BASE_URL=
```

完整入口强制要求 Key 和 Secret，不采用匿名报价或 Mock 余额降级。资产列表必须完整且匹配 chain 97，所有拟登记资产在所选源块必须已有代码且 `decimals() == 18`，否则停止。

## 2. Fork、签名与本地资金边界

上游 RPC 仅读取链上状态和初始化 fork。先确认 chain 97、固定最新块，再以 localhost `anvil_reset` 加载；含凭证的上游 URL 不放入 Anvil argv。

Anvil 固定 chain ID 97、Cancun、无预置账户，监听 `127.0.0.1`。默认端口 8557，端口占用则失败：

```bash
T02_ANVIL_PORT=8558 make fork-test
```

部署私钥只签 localhost 交易。通过 `anvil_setBalance` 给部署者提供本地测试 BNB；USDT 仅使用部署钱包在源块的已有余额，预算不足即失败，不自动 faucet、impersonate 持币人或修改余额。股票必须由真实 Stove Router 验签并执行 Gateway 买入获得，不直接 mint 股票、修改 Token storage 或伪造报价。

配置中的两类初始收款人使用本地 impersonation 执行换址验证，不要求提供它们的私钥。本演练要求两个初始收款人、部署者及其他测试角色地址互不重复，以保留跨角色拒绝检查；其余确定性测试角色仍要求初始零余额、零 nonce、无代码。

Anvil 仍按需读取固定源块的 storage；普通 full node 若剪枝该块，未缓存槽位会报 historical state is not available。本地冻结时间不能解决这一问题；入口会在启动前检查近期历史状态可读性。Stove 买入阶段冻结本地时间，避免短期报价在本地部署和检查中失效；取得股票后才对齐下一个整点，恢复每块 1 秒并按窗口推进 Cook 时间。该冻结不能证明公网报价有效期或钱包确认时延已通过。

## 3. 复用已有 V4 与本轮部署

读取完整 schema 2 / chain 97 / complete 的已有 V4 清单。验证五组件的历史部署 receipt、creation code hash、当前 runtime hash、WBNB、Permit2 签名域和构造绑定；部署区块必须不晚于 fork 源块。未匹配则报错，不自动重新部署 V4。

Cook 使用同一生产部署器，部署真实 `CookAssetRegistry`、链接库、CREATE2/Sequence 部署组件、Executor、Core、Factory 和启用的 Gateway。配置 `stoveGateway.additionalAssetToken` 时，与生产入口相同，构造后放行第二币，再交给配置 owner；本地生命周期还会检查第二币确已支持。校验 Hook 权限 `0x2fcc`、初始费用/收款人及 Gateway 绑定，不部署 MockAssetRegistry 或 MockSPCX。第二币白名单不改变本轮股票买入使用的 `initialAssetToken`。

## 4. 资产登记与 Stove 买入

1. 将资产同步模板复制到本轮目录，替换为本地 RPC、本轮 Registry、部署私钥变量、确认数 1 和空资产列表。
2. 复用 `runRegistration` 从 `STOVE_TOKENS_API_URL` 发现全部 18 位 ShareToken，先保存列表，再批量登记并验证结果。原 `deploy/stove-assets.json` 不被修改。
3. 以配置 ticker 请求 `amount_type=stocktoken` 的真实买入报价，总目标为 `25 * rolePairedFunding`。默认只请求 USDT 买入 2 股 TSLAs，累计不超过 3 股，不请求 USDC 报价。USDT 报价或成交失败则流程失败，不切换资产、不补买。
4. 校验报价 chain、ticker、请求的结算币、18 位股票精度、Registry 登记、签名域/摘要、有效期和未消费状态。`stocktoken_in` 买入的 `amountIn` 是股票数量；预算使用已含手续费的 `amountInUsed`，并核对 API 所需授权，不能把两个 Token 的单位混用。
5. 核对部署钱包已有 USDT 余额，授权 Gateway；广播前模拟并核对累计到账不超过 3 股，再通过 Gateway 调真实 Router 买入。核对股票实际增量与签名报价一致、未超上限，以及 USDT 支出/退款、事件、报价消费和授权归零。
6. 将这次买入的股票通过普通 ERC-20 转账分给 25 个场景角色。后续两个 Cook 市场均使用该真实股票作为配对资产。

此处只买入用于 Cook 的股票；Stove 的双向申赎、资产删除后拒绝和重放专项仍由独立的 `make stove-fork-test-all` 负责。

## 5. 双市场和角色

两市场共享同一 18 位 Stove 股票：

| 项目 | Market A | Market B |
|---|---:|---:|
| 交易费 | 2% | 3% |
| Holder/Buyback/Dev | 30/20/10 | 20/25/15 |
| 创建者 | creator A | creator B |
| Dev | dev A | dev B |
| 用途 | 完整 Holder/LP/回购周期 | Dev/平台/共享资产隔离 |

两个 Token 和 Pool ID 不同，任一市场的交易、领取或回购不得修改另一市场用途账。25 个角色中的初始发行费和交易费收款人来自部署 YAML，其余为本地确定性钱包。

固定买入输入按角色资金相对原 500 股预算的比例缩小；默认缩小 6,250 倍，原 20 股输入变为 0.0032 股，原 1 股输入变为 0.00016 股。两市场 FDV 仍为 100 股（协议最低允许 10），因为估值不等于必须注入的股票本金。MEME 发行量、手续费/分配权重、时间窗口、LP 区间和整数断言均保留；LP 本金由实际余额计算，MEME 卖出按持仓比例计算。

部署者向每个角色普通转账配置的 BNB 和股票。创建与首买分离；换址前两市场均产生历史交易费，换址后继续产生新费用，最终由新地址领取，验证历史与未来收入、权限和跨市场隔离。

## 6. 交易费的独立参考计算

脚本不只读取 Core 的结果。它对每笔 swap 保存 `preview.cookFee`，独立累加成 `F`，再按整数公式
计算各用途应得值：

```text
LP       = floor(F * 30 / 100)
Platform = floor(F * 10 / 100)
Holder   = floor(F * holderWeight / 100)
Buyback  = floor(F * buybackWeight / 100)
Dev      = floor(F * devWeight / 100)
Reserve  = F - LP - Platform - Holder - Buyback - Dev
```

每个市场的 `cumulativeTradeFees`、Holder 收集流、buyback budget、Dev/Platform claimable 和 reserve 都必须与独立
参考值精确相等。LP 份额不留在 Core 账本中；脚本汇总各交易的 `LpRewardsDonated` 事件，并与累计 LP 应得值精确对照。

## 7. 多 Holder 分红验证

Market A 同时跟踪创建者、首买者、交易者、五个显式 Holder 和 LP 用户中的所有实际 MEME
持有人。演练包含：

1. 不同账户买入不同数量 MEME。
2. 首买者和交易者向多个 Holder 转账。
3. 在释放窗口中点，旧 Holder 向晚进入 Holder 转账一半持仓。
4. 在窗口结束后由所有实际持有人逐一领取。
5. 在第二和第三个交易收入窗口重复逐人验证。

独立 Holder 参考模型使用 `K = 1e36`：

```text
scaledEarned = balance * (globalIndex - checkpointIndex) + personalRemainder
newlyClaimable = floor(scaledEarned / K)
nextPersonalRemainder = scaledEarned % K
expected = storedClaimable + newlyClaimable
```

前两个窗口还从独立累加的 Holder 预算、小时 bucket 起点、实际时间差、eligible supply
和全局余数计算中点/终点 `indexDelta`，与 Token 的全局 `dividendIndex` 推进精确对照。这使参考模型不仅复算
个人 getter，也能发现释放金额、全局索引或转账时点推进错误。
三个窗口还分别将所有 Holder 实际领取合计与独立交易费预算对照，误差仅允许每个受益人
一次向下取整可能引入的明确 dust 上限。

对每个 Holder 都必须同时满足：

```text
independent expected
== token.pendingDividends(holder)
== core.pendingHolderDividends(token, holder)
== HolderDividendsClaimed.amount
== holder Stove stock balance delta
```

领取后 pending 必须为零。每个窗口还要汇总“所有 Holder 的 expected 之和”与“实际余额增量之和”，
两者必须精确相等。晚进入者不得领取进入之前的收益，转出者仍保留转出前已获得收益。
半窗口转账后还会立即检查晚进入者 pending 为零，并用转账前余额、账户状态和独立计算的
新 index 验证转出者的 claimable、余数及双方 checkpoint，避免参考模型信任错误的转账后状态。

## 8. 多 LP 验证

Market A 在清单中的已有 PositionManager 建立四个新仓位：

| 仓位 | 范围 | 目的 |
|---|---|---|
| fullA | 全区间、较大 liquidity | 收益、NFT 转移、多窗口持有 |
| fullB | 全区间、较小 liquidity | 与 fullA 做比例校验，并中途退出 |
| activeNarrow | 当前 tick 附近的活跃窄区间 | 验证活跃窄区间可获得收益 |
| inactiveBelow | 全程位于当前价格下方 | 验证非活跃仓位收益为零 |

四个仓位铸造后立即执行纯领取，两种资产增量必须均为零，证明新仓位不能获得入场前的
历史收益。D08 的 LP 收益随每笔交易立即归属，不按小时释放。

fullA NFT 在领取前转给新 owner；原 owner 余额不得增加，新 owner 获得未领收益。

fullA/fullB 的区间和参与时间一致，因此 paired reward 应与 liquidity 成比例。使用交叉乘法和
单位取整上限验证：

```text
abs(rewardA * liquidityB - rewardB * liquidityA)
<= liquidityA + liquidityB
```

除比例校验外，脚本还从 `LpRewardsDonated.amount`、捐赠前 active liquidity 和 V4 `Q128` fee-growth 取整规则
独立计算每个活跃仓位的绝对应得数，并与实际 paired 余额增量精确比较。

第一组交易后 fullB 完全退出并销毁 NFT。后续交易中：

- fullB 不得获得新 LP 收益；
- fullA 和 activeNarrow 必须获得正收益；
- inactiveBelow 的 paired/MEME 收益必须均为零；
- 当前 tick 必须仍位于 activeNarrow 内并位于 inactiveBelow 之上。

最后所有剩余仓位全部退出并销毁 NFT，链上 liquidity 必须归零。

## 9. Creator 发行仓位收益与 Dev/平台

锁定的发行仓位产生的 paired/MEME 费用归固定 Creator。脚本用 `settleLaunchPosition` 预演与
`CreatorRewardsAccrued` 事件核对两种资产，检查累计 paired 发行收入和 Creator claimable 增量；
Holder、回购、Dev 账本不得因这次结算变化。非 Creator 领取必须失败，Creator 领取后两种资产余额
增量须等于 claimable，claimable 清零且 paired 负债相应减少。发行仓位本金保持锁定。

Dev 配对资产领取由无关 Keeper 触发，但资产必须只进入创建时固定的 Dev。验证：

- Keeper 的 paired 余额不变；
- Dev 余额增量等于领取前 claimable；
- 事件 amount 等于 claimable；
- 领取 Market A 不得改变 Market B 的 Dev 账本；
- 两市场分别领取后 claimable 归零；
- 重复领取必须回滚 `NothingToClaim()`。

平台 paired 收益由 Keeper 调用 `claimPlatformTradeFees(token)`，只付给 Factory 当前交易费收款人。两市场到账总和必须等于两个 platform claimable 之和，旧地址及 Keeper 余额不增加。

演练在收费后分别执行 `setIssuanceFeeRecipient` 和 `setTradeFeeRecipient`，验证当前收款人可一步转让、Changed 事件、新地址即时生效、另一个角色不受影响、旧地址失权以及新地址可继续修改。零地址、跨角色或旧角色调用必须得到指定错误。换址保留历史未领账本，换址后再创建/交易产生新费用，并把两类历史和未来费用分别支付给对应新地址。

原生发行费只能由当前发行费收款人调用 `claimIssuanceFees()`：无关或旧地址必须回滚 `Unauthorized()`。领取事件的 beneficiary 必须为新发行费收款人，领取时满足：

```text
native balance delta + transaction gas fee == nativeIssuanceFeesAccrued before claim
```

第 13 步在 Creator 收益结算后、正常领取前验证共享资产亏空。通过本地 Anvil impersonate Core，将 `balance - liability + 1 raw` 股票转出到部署者，令余额恰好比两个市场合计股币负债少 1 raw；不改写 COOK 账本或 Token storage。该步骤明确记录为本地故障注入，不声称公网用户拥有转出 Core 资产的权限。场景先确认四项权益均非零，且单项金额不超过剩余现金。

对这四条实际市场领取入口分别执行 `staticCall`，必须得到 `InsufficientAssetBacking`。每次失败前后的两个市场账本、Creator 收益、Holder 状态/指数/余数、总负债、相关资产余额和供应量必须相同。随后由部署者普通转账归还同额股票，验证 Core 背书恢复、股票总供应始终不变，再继续正常领取。不会调用 Mock mint/burn；故障注入结束后停止 Core impersonation 并恢复其原生币余额。

## 10. 多轮回购验证

每次回购前先推进至少 1800 秒，并通过 LP 纯领取写入稳定观察，不绕过 TWAP/现价限制。

对每次成功回购，先执行 static preview，再执行真实本地交易，并严格验证：

```text
event.spent == preview.spent
event.burned == preview.burned
budgetBefore - budgetAfter == spent
supplyBefore - supplyAfter == burned
caller paired/MEME balances unchanged
executor paired/MEME balances == 0
incomeCheckpointAfter == cumulativeTradeFeesAfter
generationCountAfter == (generationCountBefore >= 2 ? 1 : generationCountBefore + 1)
refreshMinimumAfter == (newGeneration ? spent : max(refreshMinimumBefore, spent))
```

首次成功的计数为 1、门槛为当次实际支出；第二次成功后计数为 2，门槛为该代两次实际支出的最大值。此前已有两次成功时，下一次必须先满足真实收入刷新条件，成功后计数重新为 1、门槛重新取该次实际支出。每次成功均推进收入 checkpoint；Creator 发行收益不计入刷新收入。

一笔回购若在同一 receipt 中触发 LP 捐赠，总负债变化的正确公式是：

```text
liabilityBefore - liabilityAfter == buyback spent + same-receipt LP donation
```

收入代际场景：

1. 第一个 Keeper 执行第一次回购。
2. 等待 cooldown 与稳定观察后，第二个 Keeper 使用同一收入快照执行第二次回购。
3. 验证前两次成功保留最大实际支出，第二次支出较小时不能降低本代门槛；无新增收入时第三次必须回滚 `BuybackIncomeRefreshRequired`。
4. 失败前后的 accounting、liability、total supply、pool price、Executor 余额及回购计数/门槛/checkpoint/成功时间必须等价。
5. 产生大于等于 `buybackIncomeRefreshMinimum` 的新真实交易费。
6. 交易本身不能更改已有代际计数与门槛；重新建立价格历史后，第三个 Keeper 可以成功回购，计数重置为 1、门槛取本次实际支出，checkpoint 更新为当时累计普通交易费。
7. 所有成功回购的 burned 之和必须等于总供应量的下降量。

## 11. 失败场景

脚本至少验证：

- 发行费少 1 wei；
- 发行费多 1 wei；
- 未登记配对资产；
- Dev 零地址；
- 同一收入快照的第三次回购；
- 共享股币背书少 1 raw 时，Market B Holder 与 Market A Dev/平台/Creator 的四条领取路径；
- 已清空 Dev 账本的重复领取；
- 无关或已失权账户试图领取原生发行费；
- 跨角色或旧角色试图更改收款地址；
- 当前角色试图将收款地址设为零。

每个预期失败保存 revert data 和解析后的 custom error；需要验证原子性的场景还必须对比失败前后状态。

## 12. 终态不变量

运行结束时必须满足：

- Factory 识别两个市场 Token。
- Market A/B 的累计交易费分别等于脚本独立累加值。
- Core Stove 股票余额等于两市场合计负债。
- Executor 的 Stove 股票、Market A MEME 和 Market B MEME 余额均为零。
- 两市场 Dev/Platform claimable 在领取后均为零。
- Market A 的 Creator paired/MEME claimable 在领取后均为零；发行仓位本金保持锁定。
- Factory 的未领原生发行费为零。
- 四个外部 LP 的 liquidity 均为零，NFT 全部销毁。
- 成功回购总销毁量等于 total supply 累计下降量。
- `evidence.checks` 中不存在 `passed != true` 的条目。

## 13. 结构化证据

`evidence.json` 每笔交易记录：

```text
label / role / signer
hash / nonce / chainId / transaction type
to / value / calldata（Stove 报价交易仅标记 calldataOmitted，不保存签名）
gasLimit（含广播余量）/ maxFeePerGas / maxPriorityFeePerGas
blockNumber / blockHash / status
gasUsed / gasPrice / feePaid
raw logs / parsed events
```

`checks` 数组对每项精确数值或布尔不变量记录 `actual`、`expected`、`passed` 及必要的上下文。
任一断言失败都会立即停止运行并把当前状态写入 evidence。输出目录包含 `anvil.log`、`build.log`、`lifecycle.log`、既有 V4 清单快照、`deployment-manifest.json`、本轮 `stove-assets.json` 和 `evidence.json`；退出后关闭本次 Anvil，保留文件。

## 14. 通过标准

一次 T02 运行仅在以下条件全部满足时通过：

1. Runner 退出码为零。
2. `evidence.result.status == "passed"`。
3. 所有预期失败均得到指定 custom error。
4. 所有数值断言 `passed == true`。
5. 多 Holder 三个领取窗口的逐人/合计 expected 与 actual 精确一致。
6. 多 LP 的历史收益隔离、比例、活跃性、NFT 转移和退出断言全部成立。
7. Creator 发行仓位收益只归创建者，且两市场的 Dev/平台和用途账本无串账；共享资产亏空时四条领取路径均拒绝且状态不变，恢复背书后正常流程继续；发行费、交易费两个新收款人继承修改权与全部历史未领/未来收入。
8. 回购预演、事件、账本、负债、供应量、本代最大支出门槛、每成功 checkpoint 和真实收入刷新后的代际重置全部一致。
9. 终态资产背书和 Executor 零留存成立。

本地 fork 演练通过不代表公网部署、真实 Stove 接入、BSC 主网最终兼容性、正式部署参数、T05 攻击面验证或 P2 审计/发布门禁已完成。


## 2026-10-16 实际验证

已用真实 API 凭证与部署钱包已有余额执行，所有链上写交易只发送本地 fork，结束后节点已关闭：

| 配置 | 实际结果 | 证据 |
| --- | --- | --- |
| 显式 USDT 单币诊断，2 TSLAs，历史状态可读 RPC | 387 项检查、19 项预期失败、189 笔业务交易、15 笔部署交易全部通过 | [evidence.json](../../deployments/fork-test/20261016T090109Z-34197/evidence.json) |
| 严格 USDT + USDC，各 1 TSLAs | USDT 真实入块买入成功；USDC 报价被服务端拒绝，整体失败，未继续冒充双币通过 | [evidence.json](../../deployments/fork-test/20261016T090256Z-34917/evidence.json) |

当前 QA 对 TSLAs 要求整股 lot：1.25 股请求返回 `not a whole ShareToken (lot size: 1)`。当日双币配置的总量因此从 2.5 调整为 2 股，每角色 0.08 股，两币各请求 1 股，累计上限仍为 3 股；当前 USDT-only 默认见后面的 2026-10-17 记录。

USDC 报价返回 HTTP 400 / code `17010012`，原因明确为该地址与 chain 97 的默认结算资产 USDT 不同。Gateway 白名单不改变这一限制；需要 Stove 支持对应报价，不能改写已签资产、用 USDT 代替后宣称 USDC 通过。

本次修复了 `stocktoken_in` 买入预算单位混用：`amountIn` 是股票数量，`amountInUsed` 才是已含手续费的稳定币支出，且 API `required_approvals.amount` 与它一致。使用真实响应样本补充回归并先红后绿。

RPC 也必须有实际历史状态权限。最初端点在运行约一分钟后返回 `historical state ... is not available`；随后更新的端点虽能读取 chain 97 最新状态，但历史请求返回 HTTP 403 / `-32002`，提示当前套餐未开放 Archive/Debug/Trace。脱敏检查见 [current-rpc-check.json](../../deployments/fork-test/diagnostics/current-rpc-check.json)。不要求创世以来完整 archive，但需持续提供整个测试期间固定源块的状态；入口在启动前检测近期历史 storage，403 时明确提示权限。

以上为 2026-10-16 的验证记录，当时单币仅按诊断模式记录。2026-10-17 起 USDT 是测试网正式路径：所选资产全部真实成交后设置 `requestedSettlementAssetsVerified: true`，官方 Router/默认资产绑定匹配时 `realStoveVerified: true`；`allSettlementAssetsVerified` 仍只表示双币覆盖，USDT 单币时为 false。以上证据不代表公网交易、USDC 成交或主网准入通过。本轮 `make test`（395 Solidity、14 Python、94 Node）与 `make anvil-smoke` 均通过。


## 2026-10-17 USDT 正式路径实测

根据 Stove 测试网当前限制，`purchaseAssets` 在部署 YAML 与所有 helper 默认中统一为 `[initial]`。Gateway 的 USDC 白名单配置仍保留，但本命令不请求 USDC 报价、不授权或成交 USDC。

已实际使用 USDT 买入 2 股 TSLAs，再完成全部 Cook 场景：**387 项检查、19 项预期失败、15 笔部署交易、189 笔生命周期交易通过**，`realStoveVerified: true`。证据见 [evidence.json](../../deployments/fork-test/20261016T173035Z-65893/evidence.json)。所有写交易只发本地 Anvil，结束后节点已关闭。

`.env` 当前 RPC 的历史状态请求仍返回 HTTP 403；本轮显式使用临时 PublicNode RPC 覆盖，未修改 `.env`。因此本轮成功不表示该付费端点的 archive 权限已经开放。

本次实跑还修正了 Anvil 启动参数：`--silent` 是 `--quiet` 的别名，不能重复传入；保留单个 `--quiet` 并将该子进程 `RUST_LOG` 设为 error。`make test` 的 395 项 Solidity、14 项 Python、95 项 Node 回归全部通过。
