# 实施 prompt：复用既有 Stove Gateway 并接入 Cook V1 subgraph

将下面整段交给当前仓库的实施 agent。

```text
/goal 将 BSC 主网和测试网上已部署的 CookStoveGateway 作为已有外部合约登记到 deployment，并把股票 mint/redeem 和 Gateway 管理事件接入现有 Cook V1 subgraph。完成实现、测试、Goldsky 离线构建和使用说明。在当前分支使用 Ponytail full。真实广播和 Goldsky 发布由用户执行。

一、先读当前工作区，包括未提交的多链部署脚本、Goldsky 打包工具、src/stove/、abi/CookStoveGateway.json 与恢复的测试。保留已有改动。当前分支起点可用 git rev-parse HEAD 确认；不能仅按 HEAD 的文件清单实施。可以用 git show 3c791e6:subgraph/src/stove-gateway.ts 及同提交的 schema/测试作参考，按新版实体和事件 ID 约定移植。历史 QuickTrade、Registry 和旧市场索引保持退役。

二、将下列两项作为既有部署的唯一手工配置，放在受版本控制的 deployment/stove-gateways.json，按数字 chainId 查找。每项记录 address、router、startBlock、creationTxHash、creationBlockHash、runtimeHash。两笔创建交易已通过 RPC 核对，status=1，receipt.contractAddress 等于 Gateway；回执均包含构造时的 OwnershipTransferred 和 AssetSupportUpdated。

56 / bsc
  address:           0xB168fB11f4293426aCD5079374545D3D1B2F5d8e
  router:            0x3ad52C80582A5af5A2A36D570Bcb2D751329b699
  startBlock:        130029577
  creationTxHash:    0x40456f5f0f985bb2f2119b7156c211b656f9987fa297fe9c8517e592e3659315
  creationBlockHash: 0x4e07ec68fb495e0684095a4c6b10d80c824d832d7694b3d03bbdeaf1f20eb5e9
  runtimeHash:       0x286187d1f3c00521f3d1dfa71dfc3529bff4183186236e1add46401fde833554

97 / chapel
  address:           0xBeFC4f4E5CCeD427d883FFBC9Bec1d0641E5cE69
  router:            0xD1fCC25B80Ec3d7f00ab948c1fFF0Ba75994ac0e
  startBlock:        137170160
  creationTxHash:    0x6ded6926a623b55e741f3a613db8af5743a07a910bbfc093b685721e8b759b10
  creationBlockHash: 0x114a690d8743ecda225a562f22cff81e9299e01bd0233cd559497a8103728a1a
  runtimeHash:       0xcf2e20221243f6def910a84aa1a2ab0188a2ff30bf6908b654e8fe90485c7379

三、接入 deployment 的“引用已有地址”流程。新生成的 deployment/<chainId>/deployment.json 在 externalContracts.stoveGateway 保存该条公开配置的快照。Policy、Factory、Vault 的创建顺序、交易数、nonce 和旧 journal 的 configHash 保持既有语义；Stove 不产生部署、授权或所有权交易。读旧版完成记录时，缺字段则按该记录真实 chainId 从登记表补读，无需改写旧文件或重新部署；若两处都有但不一致，应明确报错。无配置的其他链正常发布 Cook。31337 即使 Graph 网络别名是 bsc 也不继承 56 的 Gateway。两个 startBlock 均属于 Stove 自身，不能用 Cook Factory 区块或上次只读核验块代替。

四、更新 subgraph/v1 的 schema、manifest 模板、渲染器、mapping 和 goldsky.mjs。56、97 的公共发布自动添加一个静态 CookStoveGateway 数据源，使用现存 abi/CookStoveGateway.json；未配置的链保留原有数据源。新旧 release 文件走同一解析逻辑。Goldsky 打包器目前把静态数据源数量固定为四，须改为按本链预期集合逐个校验地址、网络、startBlock、上下文和 ABI/WASM 文件，并保留地址字符串引号。Gateway 数据源可以早于所有 Cook 合约存在；仅从 Gateway 配置和自身事件初始化。渲染与构建须支持离线，检查 Docker release、mapping 和本地 fork 三条路径如何取得公共登记表或测试 fixture。

五、按以下事件和单位索引：
  • TradeExecuted：每次成功执行生成一条不可变 StoveTrade，记录 chainId、Gateway、quoteId、caller、stockToken、isBuy、inputToken、outputToken、amountInSpent、amountOutReceived、amountRefunded、blockNumber、blockHash、txHash、logIndex、timestamp。复用新版 logId；按事件的 caller 识别用户，兼容合约钱包和同一交易多条记录。
  • mint 时结算币是 inputToken，结算额为 amountInSpent，股票量为 amountOutReceived；redeem 时结算币是 outputToken，结算额为 amountOutReceived，股票量为 amountInSpent。退款始终以输入币计。保留 raw BigInt，按地址区分不同结算币及股票。TradeExecuted 没有独立的 Stove 手续费字段，不从退款推算手续费。
  • StoveGateway 维护 router、owner、paused 和双向交易笔数；StoveGatewayAsset 按 gateway × 结算币维护 supported 与该币累计实收付量。处理 AssetSupportUpdated、OwnershipTransferred、Paused、Unpaused，并保留配置变更历史。Stove trade 使用独立实体；同一交易即使还发生 Uniswap Swap，Cook 原有成交量、分红、回购及 LP 台账仍只消费各自的权威事件。

六、加入针对性验收。覆盖两条 BSC 链的渲染与实际 Goldsky 编译包、自定义链和 31337 无 Stove、旧 release 无新增字段、配置冲突、错链/错地址/错起始块，以及重复运行不产生额外部署交易。Matchstick 用例覆盖构造初始 owner 和结算资产、增删资产、暂停恢复和换 owner、一次 mint 和一次 redeem（含退款）、同 tx 多事件、不同精度或同名资产的 raw 统计、Stove 事件对 Cook 成交量和台账的零增量。在本地 Graph Node 或已有回放夹具核验可查询实体、重复回放或短分叉后的计数。可用只读 RPC 对照两笔真实创建回执；若真实签名报价或历史成交样本不可得，使用受控事件验证 trade，并在报告写清证据层次。

七、更新 deployment/README.md、subgraph/v1/README.md 和 src/stove/README.md；给出能直接执行的 GraphQL 示例（按 caller 查 mint/redeem 与退款，按 Gateway 查暂停状态和支持的结算币）。说明 BSC 的新子图版本会从旧 Gateway 创建块回补，Cook 的各数据源仍各用原起始块。运行相关 Node 测试、make abi-check、make subgraph-check、两链子图构建，并复核现有 V1 对账及自定义链渲染无回归。交付变更清单、命令、结果及未验证项。阶段通过可本地 commit，将实施相关 SHA 与验证结果记入已有进度文档，勿带入无关用户改动，禁止 push。
```
