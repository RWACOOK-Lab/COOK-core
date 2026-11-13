# COOK Subgraph

COOK 的独立 Subgraph 项目，服务前端行情、资产列表、市场详情、用户持仓和后端统计。它不依赖仓库根目录的 `package.json`，所有依赖、ABI、schema、mapping 和使用文档均在本目录内。

设计参考了 [Uniswap V3 Subgraph](https://github.com/Uniswap/v3-subgraph) 的市场、交易、小时/日快照模式，并结合 COOK 的 AssetRegistry、分红、Creator 发行仓位收益和回购机制扩展。动态 CookToken 使用 The Graph 的 [data source templates](https://thegraph.com/docs/en/subgraphs/developing/creating/subgraph-manifest/#data-source-templates) 创建。

## 覆盖范围

- `CookAssetRegistry`：当前白名单、资产 ERC-20 元数据、注册/移除历史、批次统计、admin 变更。
- `CookFactory`：市场创建、Token 元数据、初始供应/价格/FDV、发行仓位、发行费账本与领取，以及发行费/平台交易费收款人的独立换址历史。
- `CookCore`：用户成交、COOK 费、holder/LP/Creator/Dev/platform 收益、回购和会计快照。
- 可选 `CookStoveGateway`：独立的 Stove 买卖记录、实际支付/收款/退款、可核验的 Router 手续费、结算资产白名单及增删历史、owner 与暂停状态，不计入 COOK AMM 成交量。
- `CookToken`：动态监听每个新 Token 的转账、销毁、余额和有效 holder 数。
- `Uniswap V4 PoolManager`：仅保留已知 COOK `poolId` 的原始 swap 和 liquidity 事件，提供精确 `sqrtPriceX96`、tick、价格与活跃流动性。
- Uniswap 风格的 `MarketHourData`、`MarketDayData` OHLC 与成交量。

## 快速开始

要求 Node.js `>=20.18.1 <23`。先验证代码与独立 fixture：

```bash
cd subgraph
npm ci
npm run check
```

`check` 使用 `tests/manifest.fixture.json` 生成独立的 `subgraph.fixture.yaml`，执行配置检查、codegen、Matchstick mapping 测试，并构建到 `build/fixture/`；测试地址没有公共链部署含义。
Gateway 映射测试还使用真实 fork 的 TSLA（0 位）和 TSLAs（18 位）成交数值重建事件，核对 raw 支出、到账、退款及按结算资产聚合；不依赖股票精度相同。

当前锁定的 Graph CLI / Matchstick 原生测试支持 macOS（x64 / Apple Silicon）和 Ubuntu 22/24 x64。
Matchstick 需要 PostgreSQL 的 `libpq` 动态库，首次运行需要从 GitHub 下载对应平台的二进制；
安装说明见 [官方测试文档](https://thegraph.com/docs/en/subgraphs/tooling/unit-testing-framework/)。

当前 BSC Testnet（chain ID 97）默认直接读取仓库已核验的 `deployments/core/deployment.json`，包含 Gateway 与各自部署区块：

```bash
npm run prepare:manifest
npm run codegen
npm run build
```

也可显式传入其他已完成、验证通过的 COOK schemaVersion 3 部署报告；手工配置仍可用 `--config` 指定。默认命令不读取旧的手工配置，避免遗漏 Gateway；缺少部署报告时直接失败，不自动回退。[The Graph 官方网络表](https://github.com/graphprotocol/networks-registry/blob/main/docs/networks-table.md)与 [Goldsky Subgraphs 配置](https://docs.goldsky.com/chains/bsc#subgraphs)使用相同标识：chain ID 56 为 `bsc`，chain ID 97 为 `chapel`。

```bash
npm run prepare:manifest -- \
  --deployment ../deployments/core/deployment.json \
  --network chapel
npm run codegen
npm run build
```

报告包含已验证的 `contracts.stoveGateway` 时会自动加入 Gateway 数据源；未启用 Gateway 的原有报告和配置继续使用原有数据源。
当前 chain 97 公网清单已包含 `0xBeFC4f4E5CCeD427d883FFBC9Bec1d0641E5cE69`，Gateway 起始区块为 `137170160`。更新已有部署时优先使用上述 `--deployment` 命令重新渲染，确认生成的 manifest 包含 `CookStoveGateway`；仅更新 schema 或复用不含 Gateway 的旧配置不会开始索引股票申赎。构建不会发布索引服务，发布仍由操作者执行并将新的 `_meta.deployment` CID 更新到后端链配置。
手工配置启用时需同时提供 `stoveGateway` 和 `stoveGatewayStartBlock`，后者必须是 Gateway 自己的部署区块，以覆盖构造函数的初始 ownership 和资产支持事件。只支持提供 `AssetSupportUpdated` 事件的白名单版本。

Gateway 成交 handler 使用官方 `receipt: true` 读取同笔交易回执，关联 immutable Router 的 `BuyExecuted` / `SellExecuted` 手续费。仅在发射地址、quote ID、Gateway caller、用户 recipient、方向及股票实际数量全部匹配，且只有一条有效证据时填写 `StoveTrade.feeAmount/feeToken`；否则两字段保持 `null`。真实零费为 `"0"`。支持智能钱包和同交易多次申赎，不解析顶层 calldata、不保存临时配对实体；graph-node 的链 RPC 需支持交易回执读取，后端无需为历史手续费逐笔查询交易。

部署报告导入接受 `bsc` / `chapel`，并核对对应 chain ID；旧输入 `bsc-testnet` 仅作别名，在生成的 manifest 中统一为 `chapel`。配置文件仍可命名为 `bsc-testnet.json`，文件名不决定网络标识。使用 `--config` 时网络由 JSON 指定，不再额外传 `--network`；它同样归一化该别名，其他自定义网络名保持原样，已知网络若提供 `chainId` 则必须匹配。命令行支持 `--output=...` 等号写法；未知选项、缺失参数和空输出路径会明确失败。
`--output` 的文件必须位于 `subgraph/` 根目录（例如 `subgraph.fixture.yaml`），保证 schema、ABI 和 mapping 的相对引用可被 Graph CLI 加载。

`npm run check` / `npm run test:mappings` 使用独立 fixture，不修改部署用 `subgraph.yaml`。Matchstick 通过 `matchstick.yaml` 读取测试 manifest；正式部署使用实际网络 manifest。

生成的 `subgraph.yaml`、`subgraph.fixture.yaml`、`generated/` 和 `build/` 都是本地产物，已加入本目录 `.gitignore`。应提交模板和网络配置样例，不应提交带临时/错误地址的 manifest。

使用 `--deployment` 时会自动发现该报告同目录的 `quick-trade.json`，校验链和原合约绑定后加入快捷Router。未部署时没有该文件则保持旧清单；已有但错误的文件会报错。显式 `--quick-trade` 仍可指定其他文件。当前项目的测试网和主网源文件分别为 `deployments/bsctest-core/deployment.json`、`deployments/bsc-mainnet/deployment.json`，完整操作见[快捷增量部署](../docs/deployment/quick-trade-incremental.md)。

部署前确认索引服务支持 chain ID 97；自建 graph-node 应将 `chapel` 绑定实际 BSC Testnet RPC，与生成的 manifest 一致。以下是通用发布命令，不能据此推断某托管服务已支持该网络：

```bash
# the graph
npx graph auth <DEPLOY_KEY>
npx graph deploy <SUBGRAPH_SLUG> subgraph.yaml --version-label <VERSION>
# goldsky
goldsky subgraph deploy <name>/<version> --path .
# ormi
graph deploy <your_subgraph> --node https://api.subgraph.ormilabs.com/deploy --ipfs https://api.subgraph.ormilabs.com/ipfs --deploy-key xxx
```

完整配置、部署和 GraphQL 示例见 [docs/USAGE.md](docs/USAGE.md)，字段口径见 [docs/DATA_MODEL.md](docs/DATA_MODEL.md)。当前 Gateway 部署与 USDT-only 流程的复核结果见 [2026-10-17 验收记录](docs/REVIEW-2026-10-17.md)。

## 常用命令

```bash
npm run prepare:manifest
npm run codegen
npm run build
npm run check
npm run test:mappings
```

`npm run check` 已包含 fixture manifest、配置脚本测试、codegen、Matchstick mapping 测试与 WASM build。`npm run test:mappings` 可在安装依赖后直接执行；首次执行需要从 GitHub 下载对应平台的 Matchstick 二进制。

## 重要边界

- 所有金额实体字段默认是链上 raw unit；只有价格与 FDV 是 `BigDecimal` 人类单位。
- 不提供 USD 估值。不同 paired asset 的 raw unit 不能跨资产相加，聚合应使用 `Asset` 或 `Market` 维度。
- `Swap` 是 COOK 用户净结算口径；`PoolSwap` 是 V4 原始池口径，额外包含协议回购。
- `StoveTrade` 是 Gateway 的 Stove mint/redeem，包含实际使用的 `assetToken`；`StoveGatewayAsset.supported` 逐事件记录资产白名单，移除资产保留历史及统计。`cumulativeAssetVolume` 按 Gateway + 资产分别累计 raw 支付/收款，避免混合不同精度，不生成 AMM K 线或 COOK 费用。
- `pendingHolderDividends`、`buybackBounds`、TWAP/slot0、执行时会计与负债、allowance 和交易报价必须实时读合约，不能由 Subgraph 代替。
- 图标、简介、官网、社交链接不在合约事件中，应由独立的链下元数据服务维护。

## CookQuickTradeRouter 数据源

带快捷交易的 manifest 需要 Cook 部署报告和对应链的快捷 Router manifest。

```bash
npm run prepare:manifest -- --deployment /path/to/deployment.json --network chapel --quick-trade /path/to/quick-trade.json
```

匹配同一收据中真实 Router、Core 和 Gateway 的事件后写入 `QuickTrade`。原 `Swap` 保留 payer/recipient 并关联实际 trader，`StoveTrade` 保留 caller 并关联其快捷成交。成交量仍由原 Core 事件统计。缺少可信 Stove 费用证据时，`stoveFee` 为空。
