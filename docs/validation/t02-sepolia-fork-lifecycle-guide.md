# T02 Sepolia Anvil Fork 全生命周期演练说明

> 当前流程已同步 [D08 Creator 初始 LP 收益权](../specs/d08-creator-lp-rewards.md)与两类手续费收款地址独立换址。`make t02-fork` 执行下述双市场、多角色、带结构化证据的完整演练；单市场快速 fork 回归使用 `make d08-fork`。

本文定义 T02 的可重现流程、独立数值公式和验收标准。文档不依赖某次运行的区块号、
合约地址或交易 hash；每次运行的实际数据由脚本写入 `deployments/` 下的时间戳目录。

完整 T02 fork 演练：

```bash
make t02-fork
```

默认读取启动时最新 Sepolia 区块。需要复现某个历史运行时，可固定 fork block：

```bash
T02_FORK_BLOCK=<block-number> make t02-fork
```

实现文件：

- `script/run-t02-sepolia-fork.sh`：环境检查、fork 启停、编译与产物归档。
- `script/t02-sepolia-fork-lifecycle.mjs`：双市场、多用户、多 Holder、多 LP、Dev 隔离和多轮回购演练。
- `tools/deploy-cook.mjs`：库、mock 资产、Registry 及 COOK 合约的真实 CREATE/CREATE2 部署。

## 1. 验收目标

T02 要证明以下内容可以在真实 Sepolia V4 状态的本地副本上组合成功：

1. 无 `vm.etch` 的真实链接库与 Executor/Core/Factory 部署。
2. 同一 mockSPCX 下两个市场的独立账本与受益人。
3. 创建与第三方首买分离。
4. 多用户买入、卖出、转账及分红权益结算。
5. 多 Holder 在持仓改变前后的精确整数分红。
6. 多个全区间、活跃窄区间和非活跃区间 LP 的收益、NFT 转移和退出。
7. 固定 Dev、独立发行费/平台交易费地址的精确分配、各自换址、历史未领与未来收入归新地址，以及跨市场隔离。
8. 回购的预演/实执一致、供应销毁、预算/负债变化和多窗口收入刷新规则。
9. Core 资产背书、Executor 零留存及所有失败路径的原子性。

## 2. Fork 与安全边界

Runner 首先读取运行时最新 Sepolia 区块，再使用显式 block number 启动 Anvil。这使单次运行的
fork 基线固定，同时下一次运行仍会使用新的最新区块。显式设置 `T02_FORK_BLOCK` 时，Runner 使用
该区块，以便重放同一链状态。

校验原始 fork 状态后，演练将本地时间推进到下一个整点，每个普通区块固定增加 1 秒。
释放窗口和回购场景使用显式下一块时间戳推进时间，避免 RPC 延迟造成初始交易跨小时而误报。

安全门禁：

- 生命周期 RPC 必须是 `127.0.0.1` 或 `localhost`；任何公网 URL 均在广播前被拒绝。
- `SEPOLIA_RPC_URL` 只用于读取 fork 状态。
- `SEPOLIA_DEPLOYER_PRIVATE_KEY` 只用于签名发送到 localhost 的交易。
- 私钥、远端 RPC URL 和已签名原始交易不写入任何产物。
- Runner 拒绝复用已占用的本地 JSON-RPC 端口。
- 本地角色私钥是公开可重现的测试私钥，不得在任何公网持有有价值资产。
- 每个角色地址在 fork 点必须满足零余额、零 nonce、无 code。
- 生命周期 signer 在 `eth_estimateGas` 结果上增加 20% 或至少 30,000 gas 的广播余量。Holder/LP/
  回购路径依赖出块时间，估算块与实际出块进入不同执行分支时，不允许用零余量 gas limit 造成
  偶发 out-of-gas。
- 生命周期 provider 复用部署器的代理、请求超时和取消处理，并在成功或异常退出时释放连接。

## 3. 环境和产物

必需环境：

```dotenv
SEPOLIA_RPC_URL=<rpc>
SEPOLIA_DEPLOYER_PRIVATE_KEY=<private-key>
```

工具链要求：Foundry 1.8.3、Solc 0.8.26、Cancun EVM、Node.js ≥20.18.1 与锁定的依赖版本。部署者在
fork 点默认至少持有 `0.1 ETH`；可用 `T02_MIN_DEPLOYER_BALANCE_WEI` 调整预检门槛，实际交易仍需足够的 fork 内 gas。

每次运行创建：

```text
deployments/t02-sepolia-fork/<UTC timestamp>/
```

其中包含：

| 文件 | 内容 |
|---|---|
| `build.log` | Foundry 编译完整输出 |
| `anvil.log` | 隔离 fork 节点输出 |
| `lifecycle.log` | 人类可读的逐步、逐交易和逐断言日志 |
| `deployment-manifest.json` | 部署地址、salt、init/runtime hash 和 checkpoint |
| `evidence.json` | 交易、receipt、原始/解析事件、预期失败、状态快照和数值断言 |

## 4. 部署流程

### 4.1 网络预检

脚本校验 chain ID、fork block/hash、PoolManager runtime hash、部署者余额及 25 个本地角色账户的
初始状态。

### 4.2 测试资产与库

部署 Registry、6/8/18 位 mockSPCX，并登记三个资产。递归解析 artifact 的 `linkReferences`，
部署 CookObservation、CookBuyback、CookRewardMath、CookLpRewards、CookPayouts、CookHooks、
CookLaunchSettlement 和 CookMarketValidation。

### 4.3 Hook 地址与循环依赖

Executor/Core/Factory 在构造参数中互相引用，Core 地址还必须包含 V4 Hook 权限 `0x2fcc`。
部署器先部署 CookCreate2Factory，挖掘 SequenceDeployer salt，预测前三个 CREATE 地址，然后依次
部署 Executor、Core 和 Factory。

部署后校验所有 immutable 绑定、Registry、PoolManager、两个独立初始收款地址、发行费及 Hook 权限位。

## 5. 双市场和角色

演练使用同一 18 位 mockSPCX 创建两个市场：

| 项目 | Market A | Market B |
|---|---:|---:|
| 交易费 | 2% | 3% |
| Holder/Buyback/Dev | 30/20/10 | 20/25/15 |
| 创建者 | creator A | creator B |
| Dev | dev A | dev B |
| 用途 | 完整 Holder/LP/回购周期 | Dev/平台/共享资产隔离 |

两个 Token 和 Pool ID 必须不同，任一市场的交易、领取或回购不得修改另一市场的用途账。

25 个本地角色包括两个创建者、两个首买者、多个交易者、五个显式 Holder、四个 LP、
两个 Dev、初始/新发行费收款人、初始/新交易费收款人、三个回购 Keeper 和 observer。部署者向每个角色转账 `0.01 ETH` 和
`500 mockSPCX`。所有分发都是普通本地交易，不直接改写余额 storage。

启动器不使用 Bash 整数比较 wei，也不重复查询最新公共链余额；生命周期脚本以 BigInt 校验所选 fork 区块的真实余额，避免大余额溢出和历史区块余额不一致。

两个市场在交易费地址换址前均已产生非零历史费用；换址不改变它们的账本，换址后两市场继续产生新费用，最后统一由新地址领取。该流程复用既有交易，不增加账户或交易数量。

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
== holder mockSPCX balance delta
```

领取后 pending 必须为零。每个窗口还要汇总“所有 Holder 的 expected 之和”与“实际余额增量之和”，
两者必须精确相等。晚进入者不得领取进入之前的收益，转出者仍保留转出前已获得收益。
半窗口转账后还会立即检查晚进入者 pending 为零，并用转账前余额、账户状态和独立计算的
新 index 验证转出者的 claimable、余数及双方 checkpoint，避免参考模型信任错误的转账后状态。

## 8. 多 LP 验证

Market A 建立四个官方 PositionManager 仓位：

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
```

一笔回购若在同一 receipt 中触发 LP 捐赠，总负债变化的正确公式是：

```text
liabilityBefore - liabilityAfter == buyback spent + same-receipt LP donation
```

收入代际场景：

1. 第一个 Keeper 执行第一次回购。
2. 等待 cooldown 与稳定观察后，第二个 Keeper 使用同一收入快照执行第二次回购。
3. 无新增收入时第三次回购必须回滚 `BuybackIncomeRefreshRequired`。
4. 失败前后的 accounting、liability、total supply、pool price 和 Executor 余额必须逐字节等价。
5. 产生大于等于 `buybackIncomeRefreshMinimum` 的新真实交易费。
6. 重新建立价格历史后，第三个 Keeper 可以成功回购。
7. 所有成功回购的 burned 之和必须等于总供应量的下降量。

## 11. 失败场景

脚本至少验证：

- 发行费少 1 wei；
- 发行费多 1 wei；
- 未登记配对资产；
- Dev 零地址；
- 同一收入快照的第三次回购；
- 已清空 Dev 账本的重复领取；
- 无关或已失权账户试图领取原生发行费；
- 跨角色或旧角色试图更改收款地址；
- 当前角色试图将收款地址设为零。

每个预期失败保存 revert data 和解析后的 custom error；需要验证原子性的场景还必须对比失败前后状态。

## 12. 终态不变量

运行结束时必须满足：

- Factory 识别两个市场 Token。
- Market A/B 的累计交易费分别等于脚本独立累加值。
- Core mockSPCX 余额等于两市场合计负债。
- Executor 的 mockSPCX、Market A MEME 和 Market B MEME 余额均为零。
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
to / value / calldata
gasLimit（含广播余量）/ maxFeePerGas / maxPriorityFeePerGas
blockNumber / blockHash / status
gasUsed / gasPrice / feePaid
raw logs / parsed events
```

`checks` 数组对每项精确数值或布尔不变量记录 `actual`、`expected`、`passed` 及必要的上下文。
任一断言失败都会立即停止运行并把当前状态写入 evidence。

## 14. 通过标准

一次 T02 运行仅在以下条件全部满足时通过：

1. Runner 退出码为零。
2. `evidence.result.status == "passed"`。
3. 所有预期失败均得到指定 custom error。
4. 所有数值断言 `passed == true`。
5. 多 Holder 三个领取窗口的逐人/合计 expected 与 actual 精确一致。
6. 多 LP 的历史收益隔离、比例、活跃性、NFT 转移和退出断言全部成立。
7. Creator 发行仓位收益只归创建者，且两市场的 Dev/平台和用途账本无串账；发行费、交易费两个新收款人继承修改权与全部历史未领/未来收入。
8. 回购预演、事件、账本、负债、供应量及收入刷新门禁全部一致。
9. 终态资产背书和 Executor 零留存成立。

T02 通过不代表真实 Stove、BSC 最终兼容性、正式部署参数、T05 攻击面验证或 P2 审计/发布门禁已完成。
