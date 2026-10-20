# P1 实现复查与优化记录

> 本页保留当时的历史审计/实现结果；旧测试网络入口与地址已撤下。当前 BSC Testnet 全流程以 `make fork-test` 和[本轮验收](../validation/t02-test-asset-lifecycle.md)为准。
日期：2026-09-18。复查基线为 `d682382...5ecb4fe`，覆盖 I01–I11、T02 当前产物及其
正式合约、部署器、测试和文档。规格来源为 TODO 的 P1 清单、产品设计、实施计划、
D03–D05/D07 及 I01–I11 实施记录。

后续说明：同日的[经济与数学专项复核](economic-math-review-2026-09-18.md)及
[补充复查](economic-fix-recheck-2026-09-18.md)已修复首轮三项和补充两项具体反例。本记录形成时
产品设计为 V1.7、实施计划为 V1.4；2026-09-20 已由 V1.8 与
[T04 验收记录](../validation/t04-economic-availability.md)继续修订。下文关于当时 T04“尚缺完整仿真”
的判断仅保留为历史缺口。

## Standards

仓库没有额外的自有编码规范文件；按既有 Foundry 格式、尺寸门禁、模块边界和通用代码
异味复查，未发现硬性规范违例。本轮处理了六处判断性维护风险：

1. Executor 与 Hook 原本分别维护 swap 模式编号和隐式 ABI tuple。现由 `CookTypes` 统一定义
   `SwapMode` 与 `SwapHookData`，避免两端协议静默漂移。
2. 五个资金路径原本分别实现 ERC-20 低级调用，且高层 `abi.decode` 与汇编版本对异常返回值
   的语义不完全一致。现统一由 `CookSafeTransfer` 接受空返回或规范 `true`，并拒绝 EOA 与
   其他异常返回；各调用方继续使用原有业务错误。
3. JS 部署器原本只用链上 runtime hash 判断能否恢复，可能在当前 artifact 已变化时复用旧
   地址，并把当前 init code hash 写入混合版本 manifest。manifest 已升级为 schema v2，逐个
   部署记录并校验 init code hash；确定性部署额外绑定预期地址，未知占位代码不再自动接纳。
4. 二轮复查发现 CREATE2 引导交易可被第三方使用相同 salt/owner 抢先，造成部署交易反复
   失败。`CookCreate2Factory` 现要求调用者就是 owner；脚本也可安全接管已上链但尚未写入
   manifest 的空 SequenceDeployer，并拒绝 owner 不符或已经开始部署子合约的地址。
5. 公开 ABI 现在通过 `abi-check` 从当前接口重新生成到临时目录并比对，已纳入 `make ci`，
   防止已提交 ABI 与合约接口静默偏离。
6. 经济规则与初始化权限发生变化后，产品设计后续已升为 V1.7、实施计划升为 V1.4；TODO、
   产品确认、设计复核和 T02 当前测试统计同步更新，避免实现、验收证据与版本标签漂移。

测试 fixture 的少量重复仍保留。各套件对部署方式、资产排序或 PositionManager 场景有不同
要求，为去除这些重复引入共享继承层反而会隐藏测试前置条件。

## Spec

发现并修复一项高严重度缺口：Token 地址在部署前可预测，而旧 Hook 掩码未启用
`beforeInitialize`，外部账户可以抢先初始化目标 PoolId，使同一创建者 nonce 与参数持续失败。
当前掩码由 `0x0fcc` 迁移为 `0x2fcc`。V4 对 Hook 自身发起的初始化跳过自回调；任何真实
`beforeInitialize` 回调都代表外部初始化，因此 Core fallback 统一拒绝。回归测试现先验证抢占
失败，再验证原参数可以正常完成发行。

I01–I11 的其余正式行为与冻结规格总体一致，未发现实质范围蔓延。但“P1 全部完成”与仓库
证据不一致：TODO 明确只关闭了 I01–I11，T02–T05 和 G2 仍未关闭。T02 尚缺 BSC 固定 fork
与 旧测试网络 广播证据；T03 尚缺正式合约的 stateful handler/invariant suite；T04 尚缺 D07 要求
的深池、正常池、薄池连续预算和完整操纵 P&L 仿真；T05 尚缺最终攻击面与压力验收记录。
这些属于后续验收工作，不能用现有定向单测代替或直接勾选。

## 验证

使用项目固定的 Foundry v1.8.3 在经济修复后再次执行完整 `make ci`：格式、依赖摘要和
production 高严重度 lint 通过；Solidity 209 项通过、0 失败、3 跳过；Python 独立模型 13 项
及 Node 部署/ABI 测试 13 项全部通过；Anvil 真实部署、零新增交易的二次恢复、绑定验证和
市场创建通过。Core runtime 为 22,619 B，低于 23,000 B 项目门禁 381 B；新增初始化权限及
当前链接库图已纳入真实 CREATE/CREATE2 salt 挖掘和部署测试。无 RPC 时固定 BSC/旧测试网络
fork 与 旧测试网络 全周期用例按设计跳过，不构成 T02 的远端验收证据。
