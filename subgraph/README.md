# COOK Subgraph

COOK 的独立 Subgraph 项目，服务前端行情、资产列表、市场详情、用户持仓和后端统计。它不依赖仓库根目录的 `package.json`，所有依赖、ABI、schema、mapping 和使用文档均在本目录内。

设计参考了 [Uniswap V3 Subgraph](https://github.com/Uniswap/v3-subgraph) 的市场、交易、小时/日快照模式，并结合 COOK 的 AssetRegistry、分红、Creator 发行仓位收益和回购机制扩展。动态 CookToken 使用 The Graph 的 [data source templates](https://thegraph.com/docs/en/subgraphs/developing/creating/subgraph-manifest/#data-source-templates) 创建。

## 覆盖范围

- `CookAssetRegistry`：当前白名单、资产 ERC-20 元数据、注册/移除历史、批次统计、admin 变更。
- `CookFactory`：市场创建、Token 元数据、初始供应/价格/FDV、发行仓位、发行费账本与领取，以及发行费/平台交易费收款人的独立换址历史。
- `CookCore`：用户成交、COOK 费、holder/LP/Creator/Dev/platform 收益、回购和会计快照。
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

当前锁定的 Graph CLI / Matchstick 原生测试支持 macOS（x64 / Apple Silicon）和 Ubuntu 22/24 x64。
Matchstick 需要 PostgreSQL 的 `libpq` 动态库，首次运行需要从 GitHub 下载对应平台的二进制；
安装说明见 [官方测试文档](https://thegraph.com/docs/en/subgraphs/tooling/unit-testing-framework/)。

实际部署前复制网络配置样例，填写新版本合约地址与各自部署区块：

```bash
cp config/sepolia.example.json config/sepolia.json
npm run prepare:manifest -- --config config/sepolia.json
npm run codegen
npm run build
```

也可以读取已完成、验证通过的 COOK schemaVersion 3 部署报告。`--network` 是 The Graph 的网络标识：

```bash
npm run prepare:manifest -- \
  --deployment ../deployments/core/deployment.json \
  --network sepolia
npm run codegen
npm run build
```

部署报告导入仅接受 `bsc` / `sepolia`，并核对对应 chain ID；使用 `--config` 时网络由 JSON 指定，
不再额外传 `--network`。命令行支持 `--output=...` 等号写法；未知选项、缺失参数和空输出路径会明确失败。
`--output` 的文件必须位于 `subgraph/` 根目录（例如 `subgraph.fixture.yaml`），保证 schema、ABI 和 mapping 的相对引用可被 Graph CLI 加载。

`npm run check` / `npm run test:mappings` 使用独立 fixture，不修改部署用 `subgraph.yaml`。Matchstick 通过 `matchstick.yaml` 读取测试 manifest；正式部署使用实际网络 manifest。

生成的 `subgraph.yaml`、`subgraph.fixture.yaml`、`generated/` 和 `build/` 都是本地产物，已加入本目录 `.gitignore`。应提交模板和网络配置样例，不应提交带临时/错误地址的 manifest。

部署到 Subgraph Studio：

```bash
npx graph auth <DEPLOY_KEY>
npx graph deploy <SUBGRAPH_SLUG> subgraph.yaml --version-label <VERSION>
goldsky subgraph deploy <name>/<version> --path .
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

`npm run check` 已包含 fixture manifest、配置脚本测试、codegen、Matchstick mapping 测试与 WASM build。`npm run test:mappings` 可在安装依赖后直接执行；首次执行需要从 GitHub 下载对应平台的 Matchstick 二进制。

## 重要边界

- 所有金额实体字段默认是链上 raw unit；只有价格与 FDV 是 `BigDecimal` 人类单位。
- 不提供 USD 估值。不同 paired asset 的 raw unit 不能跨资产相加，聚合应使用 `Asset` 或 `Market` 维度。
- `Swap` 是 COOK 用户净结算口径；`PoolSwap` 是 V4 原始池口径，额外包含协议回购。
- `pendingHolderDividends`、`buybackBounds`、TWAP/slot0、执行时会计与负债、allowance 和交易报价必须实时读合约，不能由 Subgraph 代替。
- 图标、简介、官网、社交链接不在合约事件中，应由独立的链下元数据服务维护。
