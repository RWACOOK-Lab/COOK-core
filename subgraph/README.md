# COOK Subgraph

COOK 的独立 Subgraph 项目，服务前端行情、资产列表、市场详情、用户持仓和后端统计。它不依赖仓库根目录的 `package.json`，所有依赖、ABI、schema、mapping 和使用文档均在本目录内。

设计参考了 [Uniswap V3 Subgraph](https://github.com/Uniswap/v3-subgraph) 的市场、交易、小时/日快照模式，并结合 COOK 的 AssetRegistry、分红、Creator 发行仓位收益和回购机制扩展。动态 CookToken 使用 The Graph 的 [data source templates](https://thegraph.com/docs/en/subgraphs/developing/creating/subgraph-manifest/#data-source-templates) 创建。

## 覆盖范围

- `CookAssetRegistry`：当前白名单、资产 ERC-20 元数据、注册/移除历史、批次统计、admin 变更。
- `CookFactory`：市场创建、Token 元数据、初始供应/价格/FDV、发行仓位、原生发行费领取。
- `CookCore`：用户成交、COOK 费、holder/LP/Creator/Dev/platform 收益、回购和会计快照。
- `CookToken`：动态监听每个新 Token 的转账、销毁、余额和有效 holder 数。
- `Uniswap V4 PoolManager`：仅保留已知 COOK `poolId` 的原始 swap 和 liquidity 事件，提供精确 `sqrtPriceX96`、tick、价格与活跃流动性。
- Uniswap 风格的 `MarketHourData`、`MarketDayData` OHLC 与成交量。

## 快速开始

要求 Node.js 20 或 22。

```bash
cd subgraph
npm ci
cp config/sepolia.example.json config/sepolia.json
```

填写 `config/sepolia.json` 中的合约地址及各数据源起始区块（PoolManager 从 Factory 部署块开始），然后运行：

```bash
npm run prepare:manifest -- --config config/sepolia.json
npm run check
```

也可以直接读取 COOK 正式部署报告。`--network` 是 The Graph 的网络标识，不是 chain ID：

```bash
npm run prepare:manifest -- \
  --deployment ../deployments/core/deployment.json \
  --network sepolia
npm run check
```

生成的 `subgraph.yaml`、`generated/` 和 `build/` 都是本地产物，已加入本目录 `.gitignore`。应提交模板和网络配置样例，不应提交带临时/错误地址的 manifest。

部署到 Subgraph Studio：

```bash
npx graph auth <DEPLOY_KEY>
npx graph deploy <SUBGRAPH_SLUG> subgraph.yaml --version-label <VERSION>
```

完整配置、部署和 GraphQL 示例见 [docs/USAGE.md](docs/USAGE.md)，字段口径见 [docs/DATA_MODEL.md](docs/DATA_MODEL.md)。

## 常用命令

```bash
npm run prepare:manifest -- --config config/bsc.json
npm run codegen
npm run build
npm run check
npm run test:mappings
```

`npm run check` 已包含配置脚本测试、codegen、Matchstick mapping 测试与 WASM build。`npm run test:mappings` 会先生成 Graph 类型，因此在干净 checkout 中只需先按上文生成 `subgraph.yaml` 即可单独执行；首次执行需要从 GitHub 下载对应平台的 Matchstick 二进制。

## 重要边界

- 所有金额实体字段默认是链上 raw unit；只有价格与 FDV 是 `BigDecimal` 人类单位。
- 不提供 USD 估值。不同 paired asset 的 raw unit 不能跨资产相加，聚合应使用 `Asset` 或 `Market` 维度。
- `Swap` 是 COOK 用户净结算口径；`PoolSwap` 是 V4 原始池口径，额外包含协议回购。
- `pendingHolderDividends`、`buybackBounds`、TWAP/slot0、执行时会计与负债、allowance 和交易报价必须实时读合约，不能由 Subgraph 代替。
- 图标、简介、官网、社交链接不在合约事件中，应由独立的链下元数据服务维护。
