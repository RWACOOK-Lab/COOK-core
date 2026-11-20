# 部署 Cook V1 与 Goldsky 子图

以下命令在仓库根目录执行。每条链先部署 Policy，再部署 Factory，Factory 的构造函数创建 Vault。每个 MEME 之后通过此 Factory 单独发行。公网广播使用显式的 `make deploy`；依赖检查和预览均只读。部署与测试交易使用不同用途的签名配置。

## 1. 选择网络，填写角色

已有 `.env` 时保留原文件，按 [.env.example](../.env.example) 增补变量。先复制一份该链自己的公开配置：

```sh
cp deployment/settings.example.yaml deployment/chapel.local.yaml
```

在 YAML 中设置 `chainId: 97`、部署钱包地址、两个收款地址、报价管理地址和 ECDSA 签名地址。请使用实际生成报价许可的 signer。发行费以 wei 表示，显式填 `0` 才免费。模板里是**测试候选值**，主网使用单独的 `deployment/mainnet.local.yaml`，填写 `chainId: 56` 和已经确认的角色、费额及经济参数。

| 目标 | `.env` 的 `COOK_CHAIN_ID` | 默认 Goldsky 网络名 | RPC 变量 |
| --- | ---: | --- | --- |
| BSC Testnet | 97 | `chapel` | `BSC_TESTNET_RPC_URL` |
| BSC Mainnet | 56 | `bsc` | `BSC_RPC_URL` |
| 其他兼容 EVM 链 | 实际 ID | 显式填写 `COOK_GRAPH_NETWORK` | `COOK_RPC_URL` |

经常部署的其他链也可以在根目录 `config.yaml` 的 `deploymentNetworks` 中登记一次：使用新的名称，配置 `chainId`、`graphNetwork`、`rpcEnv` 和三个 V4 依赖。随后按 chain ID 自动选用该预设。Docker 通用入口为自定义链传入 `COOK_RPC_URL`。

`COOK_RPC_URL` 优先于预设 RPC，切换网络时一并检查或清空。BSC 的 Goldsky 名称可留空采用上表默认值。自定义链在其 settings YAML 里填写 `dependencies.poolManager`、`positionManager` 和 `permit2` 的地址与可信 runtime hash，格式见[配置示例](settings.example.yaml)。该链须支持 EIP-1153 并已有兼容的 V4 Core/PositionManager/Permit2；Goldsky 须支持所填的 Subgraphs 网络名。[Goldsky 网络支持](https://docs.goldsky.com/chains/supported-networks) · [Graph 网络注册表](https://networks-registry.thegraph.com/TheGraphNetworksRegistry.json)

**BSC Testnet 的依赖来源。** Uniswap 官方清单列出 BSC 主网。测试网预设使用本项目历史部署脚本对应的一套非官方部署。已在 chain 97 块 `143845413` 查到实际代码，核对了 PoolManager 历史代码哈希、PositionManager 的绑定地址、非零 NFT 计数和 WETH9。每次运行还会重新验证三个 runtime hash、Permit2 签名域、RPC chain ID 和 EIP-1153。公开检索中没有确认第二套可独立归属于其他团队且适用于本项目的完整部署。[官方 V4 清单](https://developers.uniswap.org/docs/protocols/v4/deployments) · [历史部署脚本](https://github.com/ZemWang1230/Cook-core/blob/74de1f4608784293f3fb6e082e2dc42bda7620cd/script/deploy-uni.mjs)

| Chapel 组件 | 地址 |
| --- | --- |
| PoolManager | [0x987673f627Fd09CC231bFDbC9eE191052BF3196F](https://testnet.bscscan.com/address/0x987673f627Fd09CC231bFDbC9eE191052BF3196F) |
| PositionManager | [0x634edEEC1D426D7a4beD6B207d86cA9DEAd8eE0E](https://testnet.bscscan.com/address/0x634edEEC1D426D7a4beD6B207d86cA9DEAd8eE0E) |
| Permit2 | [0xBAEa50AF2cE416cE26FE037085d4b281B763C19b](https://testnet.bscscan.com/address/0xBAEa50AF2cE416cE26FE037085d4b281B763C19b) |

## 2. 检查、预览和广播

```sh
make deploy-check RELEASE_CONFIG=deployment/chapel.local.yaml
make deploy-preview RELEASE_CONFIG=deployment/chapel.local.yaml
make deploy RELEASE_CONFIG=deployment/chapel.local.yaml
```

前两个命令无需私钥。最后一个命令需要 `.env` 的 `COOK_DEPLOYER_PRIVATE_KEY` 与 YAML 的 `deployer` 匹配，账户须持有目标链 gas 币。使用专用部署账户，保持 Policy 与 Factory 连续两个 nonce。每笔先估算 gas，签名前后核对链和交易信息，等待配置的确认数。切换主网时改为 56、主网 RPC、主网配置和相应签名账户，先重复只读检查和预览。

成功后保存 `deployment/97/deployment.json` 或对应链 ID 的文件。包含 PoolManager、PositionManager、Permit2、Policy、Factory、Vault、收据和部署块哈希、各合约 runtime hash、公开设置和 `graphNetwork`。可把公开完成记录纳入版本控制。发生 RPC 超时，保留同目录的 `policy.tx.json` / `factory.tx.json`，使用原配置、同一版本代码及同一私钥重跑；脚本复原同一已签交易的哈希，先检查收据。已完成时重跑会核验旧记录并退出。若提示 nonce 冲突、回滚或重组，先查日志给出的 tx hash。删除 journal 后重跑可能创建新合约。

[Stove 公共登记表](stove-gateways.json)按 chain ID 维护已有 Gateway 的地址、Router、创建块、创建交易、块哈希和 runtime hash。链 56 和 97 的新完成记录会在 `externalContracts.stoveGateway` 保存这六项。旧完成记录重跑或构建时从登记表补读，保留磁盘原件。快照和登记表冲突时操作会失败。部署仍使用原来的两个 nonce 和 journal `configHash`，Gateway 在此流程中仅作地址引用。

如果冷构建下载 Git 子模块中断，而工作区已有完整 `lib/`，可使用本地依赖缓存构建同一发布镜像。以下设置仅影响此 shell，构建会重新检查四个依赖的锁定指纹：

```sh
mkdir -p temp/release-libs
rsync -a --exclude=.git --include=.env.example --exclude='.env*' --exclude=.DS_Store lib/ temp/release-libs/
export COOK_VERIFIED_LIBS="$PWD/temp/release-libs"
export COMPOSE_FILE="compose.yaml:deployment/compose.verified.yaml"
make deploy-check RELEASE_CONFIG=deployment/chapel.local.yaml
```

宿主机已有依赖时也可直接运行 JS：

```sh
make build
node --env-file=.env script/v1-deploy.mjs --config deployment/chapel.local.yaml
node --env-file=.env script/v1-deploy.mjs --config deployment/chapel.local.yaml --broadcast
```

## 3. 用部署文件生成、发布 Goldsky 子图

```sh
make subgraph-render
make subgraph-release-build
goldsky login
goldsky subgraph deploy cook-v1-chapel/1.0.0 --path deployment/97/subgraph
```

render 使用 `.env` 的 `COOK_CHAIN_ID` 选择完成记录，在工作区生成可检查的 `subgraph/v1/subgraph.yaml`。build 在独立容器内按所选链重新生成 bindings 和 WASM，输出到该链专用目录，包含编译后的 manifest、schema、ABI 和映射。主网示例为 `goldsky subgraph deploy cook-v1-bsc/1.0.0 --path deployment/56/subgraph`。Goldsky 登录和最后的发布命令由你在自己的项目下执行。若使用 JS 手动渲染，可执行 `node subgraph/v1/render.mjs 97`。保持每条链的部署记录、子图名称和版本相对应。[Goldsky 发布指南](https://docs.goldsky.com/subgraphs/deploying-subgraphs)

为含 Stove 的版本选择新的 Goldsky 版本号。新版本从各链的旧 Gateway 创建块回补，主网从 `130029577` 开始，测试网从 `137170160` 开始。Cook 各数据源继续使用部署记录中的原起始块。其他链（含本地 31337）只生成 Cook 数据源。准备好 Docker 镜像后，渲染和编译容器可断网运行。[Stove 查询示例](../subgraph/v1/README.md#stove-股票申购与赎回)

## 4. 在 BSC Testnet 实测 USDT 双向多跳

此流程只接受 chain ID 97 和完成的 Cook 测试网部署。测试路径有两个独立的无 Hook **V4** 池。一次买入执行 `测试 USDT → stock → MEME`，一次卖出执行 `MEME → stock → 测试 USDT`。授权交易在 swap 之前独立发送。

1. 复制下方配置，将 `trader` 填为专用测试钱包，并在 `.env` 中配置对应的 `COOK_TEST_USER1_PRIVATE_KEY`。准备 tBNB 和所选地址的测试 USDT。默认使用历史 Chapel 测试 USDT `0x09671802Cc9Bbf6402f2e7a07b220Aa7b43D8c91`，18 位；同名代币按地址区分。默认自建 LP 每币投入上限 0.35，买单 0.001，测试钱包至少准备 **0.351 测试 USDT** 和部署/交易 gas。该测试 USDT 的 `faucet(uint256)` 在本地测试网 fork 验证可用，公网发放规则以该合约实际执行为准。
2. 有已有项目时填写其 `stock`、`meme` 和上游池的 fee、tickSpacing，设置 `seedAtParity: false` 即只使用已有活跃市场。已有 Router 或 Quoter 时按示例填入地址和可信 hash。Router 需要兼容 Universal Router 2.1.1 的 V4 命令、同一 PoolManager 和 Permit2。新发行池起点只有 MEME，因此测试先买入，再按实际买到的 MEME 的一半卖出。
3. 默认 setup 可为专用测试补齐基础设施：部署同源 Router 的 V4 模块配置及固定版本 V4Quoter；未指定 stock 时部署可 mint 的测试股票。按配置在固定 PositionManager 上以 1:1 初价、区间 [-600,600] 注入测试上游 LP，NFT 归测试钱包。未指定 MEME 时通过刚部署的 Cook Factory 创建一个测试 MEME。1:1 仅为该测试场景的明确初价；不要用来替真实股票定价。

```sh
cp deployment/route-testnet.example.yaml deployment/route.local.yaml
# 填好 trader、资产和资金上限后：
make testnet-router-prepare
make testnet-route-setup
make testnet-route-quote
make testnet-route-trade
```

`prepare` 仅下载 Sourcify 中的 Universal Router 创建字节码并校验固定 keccak256。该字节码已与官方 BSC 主网 Router 2.1.1 的创建交易输入核对，部署时重新编码 Chapel 的 Permit2/WBNB/PoolManager/PositionManager，其余本场景不用的协议模块参数置零。记录第三方 Router 地址时可跳过下载。本流程没有要求测试网已有撮合界面或公网聚合器收录新 MEME。[经验证的字节码](https://sourcify.dev/server/v2/contract/56/0x8B844f885672f333Bc0042cB669255f93a4C1E6b?fields=creationBytecode) · [BSC 原始创建交易](https://bscscan.com/tx/0x95fbb29e567bcc5fce31638269a75c5536db5e3f1b931dfc4320e2413be6a21a)

setup 和 trade 会在测试网花费 gas。quote 在同一块读取两个方向；新发行池没有 stock 时会报告卖出暂不可成交。实际交易在买入后重新报价，再按 bps 设置正数最终 minOut 和 deadline；成功后核对回执中的两个 PoolId、方向顺序、钱包实际投入/到账与中间 stock 的余额变化。买卖是两笔独立交易，卖出失败时买入仍有效。保留 `deployment/97/routes/demo/` 的配置快照与交易记录，按原 `ROUTE_FIXTURE` / `ROUTE_ROUND` 重跑；只有确实要再买卖一次时才指定新的 `ROUTE_ROUND=round-2`。最终明细在 `deployment/97/routes/demo/round-1/result.json`。独立的测试 LP 和可 mint 股票只用于 Chapel。

### 本地验证记录

2026-11-20 在 BSC Testnet 区块 `143847578` 的隔离 Anvil fork 上，使用上述既有 PoolManager、PositionManager、Permit2 和测试 USDT 走通了部署、补建上游池和两跳买卖。示例买入支出 0.001 测试 USDT，实际收到 988.664053810212085937 测试 MEME；将其中一半卖回，收到 0.000487149951243210 测试 USDT。两笔回执各包含两个顺序正确的原生 Swap。重复执行复用了原交易；模拟卖出报价过期后，原买入回执仍可复用。另在自定义 chain ID 31337 上用显式依赖完成部署，对 97 和 31337 的 Goldsky 构建包核对了地址字符串、每个起始块、WASM、schema、ABI 和动态数据源网络。公网 56/97 执行了只读依赖检查。
