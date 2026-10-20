# Cook-core 合约安全审查（2026-10-13）

- 范围：`src/` 下全部生产合约与库（Core、Factory、Token、SwapExecutor、AssetRegistry、libraries、types、deployment）。不含 `src/experiments`、`src/mocks`、JS 部署器、Subgraph、后端。
- 方法：人工逐行阅读；`forge build` 通过；针对最关键发现写了可运行 PoC（`test/poc/BuybackRefreshBypass.t.sol`）。

## 总结

没有发现可以直接盗取用户或协议资金的漏洞。重入、回调鉴权、预演/执行一致性、分账与负债的会计一致性都做得很扎实。发现 1 个会削弱已文档化经济防线的中危逻辑问题（有 PoC），以及若干设计层面的风险，其中最重要的是对 Stove 股币的单点信任且没有任何应急出口。

## 发现

### F1｜中｜回购"收入刷新"门禁可被一次微量成功回购清零（有 PoC）

位置：`src/libraries/CookBuyback.sol` 62–68、105–107、113–119；`src/libraries/CookBuybackMath.sol` 15–18。

T04 修复后的规则是：同一份收入快照最多连续回购两次，之后必须有不少于"上一笔实际支出"的新增真实收入。缺陷在门禁状态的更新方式：

1. `buybackIncomeRefreshMinimum = actualSpent` 只记最近一笔，不是本轮连续回购中的最大值。
2. 被门禁约束的那次回购一旦成功，`consecutiveBuybacks` 直接重置为 1，下一笔不再受门禁约束。

而按 D07 和产品设计（`d07-resource-economic-thresholds.md` 第 39 行、`COOK-contract-product-design.md` 第 858 行），单次回购的下限是 1 raw，`test_partialSpendBelowOldOnePercentFloorStillBurnsAndReducesBudget` 也证明 1% 下限是刻意去掉的。所以一笔只花几 wei 的回购是合法的"成功"，会把门槛覆盖成几 wei。攻击者只需在调用 `executeBuyback` 前把现价推到略低于 `min(TWAP×1.01, 起始价×1.0025)`，回购就只能成交微量，然后任意一笔小额交易的手续费就能"刷新收入"，下一笔回购又是全额。

PoC 结果（`forge test --match-path 'test/poc/*' -vv`）：

| 步骤 | 支出（paired wei） |
| --- | ---: |
| BB1 正常回购 | 124,607,025,758,686,014 |
| 对照组：BB2 正常回购，再用 0.0001 paired 交易制造收入后 BB3 | revert `BuybackIncomeRefreshRequired` |
| 攻击组：先买 0.406 paired 推价，BB2 | 770,570,487 |
| 攻击组：同样 0.0001 paired 交易（收入 2e12 wei）后 BB3 | 90,181,508,289,725,680 |

影响：T04 文档明确说"仅收紧单次限价会在 10 窗口再次失效"，收入刷新门禁是防止围绕回购做多轮三明治的关键防线；该防线可被绕过后，回购节奏退化为"每 10 分钟一次全额"，经济安全性回到修复前。是否能净盈利取决于手续费档位和池深，需要重跑 T04 仿真。

建议：

- `buybackIncomeRefreshMinimum` 取 `max(旧值, actualSpent)`，直到真正满足刷新条件后再清零；或者直接按本轮连续回购的累计支出计。被门禁约束的那次成功后不要把计数重置为 1。
- 可选加固：恢复一个真实的最低支出（例如预算的 1%），`actualSpent` 低于下限时整笔 revert，不写入任何成功状态。这会改变 D07 的"1 raw"规则，需要产品确认。
- 在 T04 仿真里加入"全额→微量→微量收入→全额"的序列。

### F2｜中（设计）｜报价资产是单点信任，没有任何应急出口

位置：`src/CookCore.sol`（无 owner、无 pause、无 rescue）；`src/CookAssetRegistry.sol`（只影响新建市场）；`src/libraries/CookPayouts.sol` 49；`src/libraries/CookBuyback.sol` 83–88、102–104。

Core 为同一报价资产的所有市场共同托管余额，并用 `balanceOf(core) >= pairedAssetLiability` 做 fail-closed 检查。如果 Stove 股币出现以下任一情况：

- 冻结/黑名单 Core 或 PoolManager（RWA 类代币常见的合规功能）；
- 管理员从 Core 没收/销毁余额；
- 被攻击后快照迁移到新合约，旧合约余额作废；

后果是：该资产配对的所有市场**永久**停摆。每笔交易都要经过 `materializeTradeFee`，余额检查失败就 revert，所以 MEME 在它唯一的池子上无法买卖；分红、Dev、平台、Creator 的领取全部失败；没有人能把负债标记为损失或把市场迁走。Registry 把资产移除也救不了存量市场。

这是"不加管理员任意提款入口"的设计选择，fail-closed 本身是对的，但应作为明确的产品决策记录，而不是默认承受。建议至少：

- 在 D01 接入真实 Stove 代币时，核对其字节码是否有 pause / blacklist / seize / upgrade，并把结论写进 D02 核验；目前仓库只有 `MockSPCX`。
- 评估一个受时间锁和多签约束的"资产退役"路径：允许受影响市场停止计费但继续让持有人卖出，或允许按比例清算。
- 产品层面对用户披露这类资产风险。

### F3｜中（设计）｜交易费可以被绕开

位置：`src/CookToken.sol`（普通 ERC20，无转账限制）；`src/libraries/CookHooks.sol` 146（只保护本 hook 池）。

所有费用、分红、回购、TWAP 都只建立在带 Core hook 的那一个 V4 池上。任何人都可以为 (MEME, 股币) 建一个无 hook 的 V4 池、V3 池或其它 DEX 池，在那里交易不交 1～3% 手续费。一旦有人在旁边建池提供流动性，套利会把成交量引走，holder 分红和回购预算随之萎缩，Cook 池的 TWAP 也不再代表真实价格。这是 hook 收费模式相对转账税模式的固有限制，建议在产品文档里明确承认，并评估是否要在 CookToken 转账层面做限制（会牺牲可组合性）。

### F4｜中（设计）｜LP 30% 的 donate 容易被 JIT 流动性截取

位置：`src/CookSwapExecutor.sol` 289–295、318–320；`src/CookCore.sol` 265–283（`beforeAddLiquidity`/`beforeRemoveLiquidity` 无限制）。

每段成交前，30% 手续费 donate 给当前区间内的 LP。发行仓位是超宽区间，资本效率很低；一个在当前 tick 附近 60 tick 窄区间的仓位，用很少资本就能拿到远高于其资金占比的 liquidity 份额。MEV 机器人可以在一笔大单前加仓、后撤仓，拿走该笔 donate 的大部分，Creator 的发行仓位收益和被动 LP 被稀释。hook 里已经有 LP 回调，可以低成本加入"同块加撤不计入"或最短持有时间等限制。T04 有窄区间 LP 仿真，但建议专门覆盖同块 JIT 场景。

### F5｜低｜LP 可以廉价反复让回购失效

位置：`src/libraries/CookObservation.sol` 98–108、120；`src/libraries/CookBuyback.sol` 70。

`consultTwap` 要求当前 tick 活跃流动性非零且连续 30 分钟有效。发行仓位只覆盖初始价一侧，价格在地板（初始 tick）时，攻击者在地板下方放一个小仓位、卖一点 MEME 把价格压进去、再撤仓，活跃流动性归零，`validSince` 清零；下一笔买单把价格带回发行区间后又要重新累计 30 分钟。每轮成本只是一次小额卖出的手续费，可以无限重复让回购永远触发不了。

### F6｜低｜大单最多 16 段，tick 可被填满导致只能部分成交

位置：`src/CookSwapExecutor.sol` 57、177。

对手以极少量流动性在连续的 60-tick 上初始化大量仓位后，一笔跨越超过 16 个已初始化 tick 的买单只能部分成交，用户需要多次下单。不会丢钱，但影响可用性，也是 F4 的一部分攻击面。

### F7｜低｜关键角色一步转移

位置：`src/CookFactory.sol` 178–192；`src/CookAssetRegistry.sol` 82–87。

`setIssuanceFeeRecipient`、`setTradeFeeRecipient`、`transferAdmin` 都是单步覆盖，没有 pending/accept。填错地址即永久失去发行费（发行费只能由收款人自己领取）或 Registry 控制权。建议改为两步转移。

### F8｜信息

- `ledger.reserve` 的分账尾差计入负债但永不可领，永久锁在 Core。
- 误转到 CookToken 合约自身或 SwapExecutor 的 MEME 及其累计分红无法取回（二者不在排除名单里的 Executor 会累计分红）。
- 创建与首买分两笔（已确认 Q11），发射价必然被抢跑。
- `previewExactInput` 不是 `view`，前端必须用 `eth_call`。

## 已核对且未发现问题的部分

- 重入：所有公开入口 `nonReentrant`；hook 回调只接受 PoolManager 且绑定 `sender == swapExecutor`；`materializeTradeFee` 绑定执行状态与 activeToken；Token 回调只接受已注册市场；`CookToken._update` 在改余额前结算、在改余额后回收尾差，顺序正确。团队测试已覆盖报价资产在 `transfer` 中重入的情况。
- 预演与执行在同一笔交易内完成，逐段比对输入/输出/价格，`donated == lpAllocation` 强校验。
- 分账按累计值计算，无舍入漂移；负债变动与各用途账本一一对应；`distribute` 的 `numeratorRemainder < eligibleSupply` 不变量由"组成变化即回收尾差"保证；holder 累计乘法在 `2^256` 内。
- 池初始化不可被抢跑（外部 `beforeInitialize` 走 fallback revert）；发行仓位 owner 是 Core，永久锁定；买回只能买 MEME 且价格受 TWAP×1.01 与起始价×1.0025 双重限制。
- Hook 地址 flag 校验、Executor/Core/Factory 互绑校验、CookToken 的 core/factory/poolManager 绑定校验完整。
- `CookSafeTransfer` 处理无返回值代币且拒绝 EOA；转账扣费代币会在 `settle()` 比对时失败，不会造成账实不符。
