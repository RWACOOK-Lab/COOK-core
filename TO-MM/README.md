# COOK 做市商接入资料 — Sepolia

日期：2026-10-09（Asia/Shanghai）。本包对应 **2026-10-08 部署的新版 COOK，Ethereum Sepolia，chain ID 11155111**，提供该部署的地址、ABI 与实际交易样例。仅包含测试网资料。

## 1. 交易模型

COOK 使用 **Uniswap V4 集中流动性（CL）池 + CookCore Hook**。创建市场时即初始化 V4 池及单边 MEME 发行仓位，随后即可交易；没有内盘毕业、迁池或毕业后切换交易入口的过程。

### 1.1 初始定价与发行仓位

MEME 在创建时一次性固定供应，几乎全部放入由 Core 持有的发行仓位，极小初始化尾差销毁。创建者不获免费预留代币，创建与首买是两笔操作。目标初始价由 **请求初始 FDV / 初始供应量** 得到，再对齐到 `tickSpacing=60` 的合法 tick；实际初始价以 `MarketCreated.initialSqrtPriceX96` 为准。

发行仓位创建时只存 MEME，配对币本金为 0；区间从实际初始价向 MEME 涨价方向延伸至 V4 最远合法边界。买入会减少仓位里的 MEME、增加配对币本金并推高价格；卖出则沿相反方向换仓、使价格回落。仓位本金永久锁定，但资产组成随交易变化。

初始库存估值是初始边际价乘库存，不等于创建时注入的配对币本金。第 1.2 节数值用于解释曲线，实际样例市场及创建参数见 [sepolia.json](sepolia.json) 和 [supplemental-transactions.json](supplemental-transactions.json)。

### 1.2 发行库存与价格曲线

以下模型只考虑发行仓位，价格仍在其区间内，忽略手续费和整数舍入。令 `Npool` 为实际初始入池 MEME 数量、`P0` 为实际初始价（配对币 / MEME）、`Pmax` 为远端边界价；`u` 为该仓位**当前净库存减少比例**，即 `(Npool-当前仓位MEME库存)/Npool`。

```text
c = 1 - sqrt(P0/Pmax)
当前边际价格 P = P0 / (1-c*u)^2
仓位内配对币本金 Q = P0*Npool*u / (1-c*u)
```

远端边界足够远时，`c≈1`，可直观理解为：

| 发行仓位净库存减少比例 u | 当前边际价 / 初始价 | 配对币本金 Q / 初始库存估值 |
| --- | --- | --- |
| 25% | 约 1.78 倍 | 约 0.33 倍 |
| 50% | 约 4 倍 | 约 1 倍 |
| 75% | 约 16 倍 | 约 3 倍 |

库存越少，继续买入同等数量 MEME 所需的配对币越多。`u` 表示净库存变化，不是累计成交量或毕业进度；表中的价格是成交后的**边际价**，整笔平均成交价还需按该笔成交数量计算。`Q` 是留在发行仓位中的配对币本金，不含 COOK 手续费，也不计入回购预算。

例如，假设初始库存 10 亿枚、初始库存估值 100 配对币且远端边界足够远：从创建状态净买走 50% 库存，需约 100 配对币净进入发行仓位，结束边际价约为初始价的 4 倍，整笔池内平均价约为初始价的 2 倍。若买入费率为 1%，用户毛支付约 `100/0.99=101.010101` 配对币，实际扣费遵循第 6 节的整数规则。

### 1.3 对 MM 报价与 LP 的影响

外部 LP 加入后，池内价格变化和交易深度由**全部活跃区间的流动性共同决定**。新增流动性会改变相同订单的价格冲击；以上单仓位曲线用于理解发行机制，实际订单仍使用 `previewExactInput` 获取含费净结果。MM 的 LP 收益也按成交区间内的流动性份额分配，见第 8 节。

只有发行仓位时，卖回初始边界后其配对币本金归零，无法继续承接该方向卖单。初始价是发行区间边界，可卖数量仍受当时配对币库存与活跃流动性约束；外部 LP、回购及销毁会影响真实可达路径。

查询当前价格使用 `StateView.getSlot0(poolId)`。令 `r=(sqrtPriceX96/2^96)^2`、`dq=配对币 decimals`，人类价格统一为“配对币 / MEME”：

```text
memeIsToken0=true： P = r * 10^(18-dq)
memeIsToken0=false：P = 10^(18-dq) / r
```

发行仓位区间和流动性读取 `Core.launchPosition(token)`，当前全池活跃流动性读取 `StateView.getLiquidity(poolId)`；不要把发行仓位的 liquidity 当成整个池的实时深度。

### 1.4 接入入口

| 动作 | 接入入口 |
| --- | --- |
| 买入 MEME | `CookCore.exactInput(params)`，`buyMeme=true` |
| 卖出 MEME | 同一函数，`buyMeme=false` |
| 询价 | `CookCore.previewExactInput(params)`，使用 `eth_call` / ethers v6 `.staticCall` |
| 批量买卖 | `CookCore.batchExactInput(params[])`，任一项失败则整批回滚 |
| 外部 LP | 官方 V4 `PositionManager` |

买卖仅支持 **ERC20 exact-input**，不支持原生 ETH 输入、exact-output 或多跳。用户通过 Core 交易，不能使用 V2 Router、Universal Router 或直接 PoolManager 绕过 Core。

## 2. Sepolia 地址与部署状态

COOK 地址来自 `deployments/core/deployment.json` 的 schema 3 部署报告，部署完成区块为 **11870509**。机读清单见 [sepolia.json](sepolia.json)，包含链上核验区块、当前收款地址、样例市场及 ABI 路径。

| COOK 合约 | Sepolia 地址 / 浏览器 |
| --- | --- |
| CookCore：买卖、询价及市场查询 | [`0x22C069BcDfad9C77ceA3aB2A881556e570432FcC`](https://sepolia.etherscan.io/address/0x22C069BcDfad9C77ceA3aB2A881556e570432FcC#code) |
| CookSwapExecutor：买卖 ERC20 授权对象 | [`0x00C30056F75151326CB2Ad5730cD29602ecd2C6b`](https://sepolia.etherscan.io/address/0x00C30056F75151326CB2Ad5730cD29602ecd2C6b#code) |
| CookFactory：创建、池查询及平台收款配置 | [`0xD860986532bF6a86886769a8535712fd7FDD709f`](https://sepolia.etherscan.io/address/0xD860986532bF6a86886769a8535712fd7FDD709f#code) |
| CookAssetRegistry：配对资产登记 | [`0xA65D804D41c036B30BD0F170f4dF51cDAB9979F5`](https://sepolia.etherscan.io/address/0xA65D804D41c036B30BD0F170f4dF51cDAB9979F5#code) |

| 官方 Sepolia 外围 | 地址 |
| --- | --- |
| PoolManager | `0xE03A1074c86CFeDd5C142C4F04F1a1536e203543` |
| PositionManager | `0x429ba70129df741B2Ca2a85BC3A2a3328e5c09b4` |
| StateView | `0xE1Dd9c3fA50EDB962E442f60DfBc432e24537E4C` |
| Permit2 | `0x000000000022D473030F116dDEE9F6B43aC78BA3` |
| WETH | `0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14` |

官方外围地址可对照 [Uniswap Sepolia 部署表](https://developers.uniswap.org/docs/protocols/v4/deployments#sepolia-11155111)。Sepolia 原生币为 ETH，普通买卖只接受市场配对 ERC20；WETH 不是默认配对资产，ETH 只用于 gas 和 Factory 原生发行费。MEME 为 18 decimals，配对资产精度读取 `market(token).pairedAsset` 对应 ERC20。

### 本包实际样例市场

| 项目 | 链上核验结果 |
| --- | --- |
| MEME | **COOKEA**，[`0x18f77EBb80e0C79de46c9c930BD47E86F0709C6F`](https://sepolia.etherscan.io/address/0x18f77EBb80e0C79de46c9c930BD47E86F0709C6F#code)，18 decimals |
| 配对资产 | 测试 **SPCXs**，[`0xaBB9873Be59Fd615f2CCAEdB8cb268ef10Dec65c`](https://sepolia.etherscan.io/address/0xaBB9873Be59Fd615f2CCAEdB8cb268ef10Dec65c#code)，18 decimals |
| poolId | `0x34457d3ce8f713fec43c6a3385956b67fae709c7368e654097b3e64d53869512` |
| 创建交易 | [`0x6570db612876aa1611a3c8ffc3fa849aaa16fa8382f51044267dd85558643350`](https://sepolia.etherscan.io/tx/0x6570db612876aa1611a3c8ffc3fa849aaa16fa8382f51044267dd85558643350) |
| 交易费 / 收益权重 | 买卖各 **1%**；LP 30%、平台 10%、Holder 30%、回购 20%、Dev 10%（均为已收取交易费的分账比例） |
| 外部 LP 样例 NFT | **40314**；已有新建、增仓、领费、减仓和关闭样例，现已销毁，仅用于对照参数 |

地址与市场查询使用同一快照区块 **11878024**。PoolManager、PositionManager、Permit2 和 WETH 的浏览器页面已核到源码验证标志；StateView 本次未核验浏览器源码状态。完整检查时间和运行字节码哈希见 [sepolia.json](sepolia.json)。

## 3. 完整 ABI 与买卖参数

ABI 附件及用途见 [abi/README.md](abi/README.md)。交易接入使用完整 [CookCore.json](abi/CookCore.json)，授权和持币分红使用 [CookToken.json](abi/CookToken.json)。完整 ABI 中的 Hook / 内部回调不是用户入口。

`exactInput` 和 `previewExactInput` 使用同一个 Tuple，按以下顺序编码：

| 字段 | Solidity 类型 | 含义 |
| --- | --- | --- |
| `token` | `address` | MEME 地址，不是配对币地址 |
| `grossAmountIn` | `uint128` | 最多支付的输入 raw units；买入为配对 ERC20，卖出为 MEME |
| `minimumAmountOut` | `uint128` | 最低净到手 raw units；买入为 MEME，卖出为配对 ERC20 |
| `sqrtPriceLimitX96` | `uint160` | V4 原始 `token1/token0` 方向的平方根价格边界 |
| `deadline` | `uint40` | Unix 秒，不是毫秒 |
| `recipient` | `address` | 非零输出接收地址，可与付款人不同 |
| `buyMeme` | `bool` | `true` 买入，`false` 卖出 |

完整函数签名：`exactInput((address,uint128,uint128,uint160,uint40,address,bool))`，selector **`0x987a7a8b`**；询价同样参数，selector **`0x75adb519`**。

金额均为对应币的整数最小单位，建议 SDK 使用 BigInt / BigNumber，JSON 使用十进制字符串。付款人固定是调用 Core 的 `msg.sender`，`recipient` 只指定谁收输出。

## 4. 询价及净输出

给定支付金额，设 `buyMeme=true`、`grossAmountIn=配对 ERC20 支付上限`；给定要卖的代币数量，设 `buyMeme=false`、`grossAmountIn=MEME 数量`。均调用 `previewExactInput(params)`。

函数在 ABI 中是 **nonpayable、非 view**，客户端应使用 `eth_call` 或 `core.previewExactInput.staticCall(params)` 询价，不发送询价交易；询价不需先授权。询价参数可先设 `minimumAmountOut=0`，再根据返回净输出填入成交下限。

| 返回字段（按顺序） | 含义 |
| --- | --- |
| `actualAmountIn : uint128` | 实际输入；买入包含买入手续费，卖出为实际 MEME 输入 |
| `amountOut : uint128` | 收款人净到手量，已计入 COOK 费用，无需再扣手续费 |
| `cookFee : uint128` | 手续费数量，买卖都以配对 ERC20 为单位 |
| `unusedAmountIn : uint128` | `grossAmountIn-actualAmountIn`，未被扣走的输入 |
| `sqrtPriceAfterX96 : uint160` | 模拟成交后的原始 V4 平方根价格 |

`minimumAmountOut` 保护净输出，`sqrtPriceLimitX96` 保护边际价格。提交前重新询价、更新 `deadline`；授权后可用 `exactInput.staticCall(params)` 模拟完整执行。报价与之后的交易可能因池状态变化而不同。

先读取 `Core.market(token).memeIsToken0`，计算：

```text
买入 zeroForOne = !memeIsToken0；卖出 zeroForOne = memeIsToken0
zeroForOne=true：sqrtPriceLimitX96 必须低于当前价格
zeroForOne=false：sqrtPriceLimitX96 必须高于当前价格
```

`sqrtPriceLimitX96=0` 不代表默认无限制。接近 V4 数值极限的宽边界参数为：`true → 4295128740`，`false → 1461446703485210103287273052203988822378723970341`；MM 实际交易应使用策略自己的价格边界。

exact-input 可能**部分成交**：限价、流动性范围或最多 16 个执行段都可能使输入未用完。只扣实际消耗量，未用输入一直留在付款钱包。应读取 `actualAmountIn` 与 `unusedAmountIn`，不能把输入预算当作实付。

## 5. 授权

交易发送至 **Core**，ERC20 授权对象通过 **`Core.swapExecutor()`** 读取。本次部署的 Executor 为 **`0x00C30056F75151326CB2Ad5730cD29602ecd2C6b`**。原部署上的 ERC20 allowance 不会转移到新 Executor，需要对新地址单独授权。

| 动作 | 在哪个 ERC20 上调用 approve | spender |
| --- | --- | --- |
| 买 MEME | `market(token).pairedAsset` | CookSwapExecutor |
| 卖 MEME | 该 MEME Token | CookSwapExecutor |

同一 Core 的各市场共用同一个 Executor，但每个 ERC20 各自记录 allowance；可按本次 `grossAmountIn` 授权。无需给 Core、Factory 或每币单独的 Router 授权，也不要直接调用 Executor 执行交易。

普通买卖不使用 Permit2。买卖函数不接受原生币，`msg.value=0`，因此“原生币买入免授权”在当前接口不适用；ETH 仅用于 gas。

## 6. 手续费与最小交易单位

费率读取 `market(token).tradeFeeBps`，允许 **100 / 200 / 300 bps（1% / 2% / 3%）**，创建后固定。V4 PoolKey 的 `fee=0`，COOK 费用由 Core 路径收取。

令 `D=10000`、`f=tradeFeeBps`，`ceil` 表示向上取整到 raw unit。

**买入：从配对 ERC20 输入预算内扣费。**预算为 `G`：

```text
F_request = ceil(G*f/D)
Q_max = G-F_request                       // 最多进入 AMM 的配对币
全额成交：actualAmountIn=G，cookFee=F_request
部分成交，实际入池 Q<Q_max：
  actualAmountIn=ceil(Q*D/(D-f))
  cookFee=actualAmountIn-Q
unusedAmountIn=G-actualAmountIn
```

**卖出：从配对 ERC20 输出内扣费。**池毛输出为 `Y`：`cookFee=ceil(Y*f/D)`，`amountOut=Y-cookFee`。买卖均不额外加费到 `msg.value`，`amountOut` 已经是净到手量；gas 独立计算。

没有另设整枚币或固定金额的最低交易门槛；有效输入范围为 **1 至 2^127−1 raw units**，且必须能产生非零成交和净输出。买入 1 raw unit 会全部被费用取整吃掉而失败；2 raw units 也不保证成交。实际最小可交易量需通过询价确定。

创建市场的原生发行费与买卖费独立：本次部署为 **0.01 Sepolia ETH（`10000000000000000 wei`）**，`Factory.createMarket` 必须精确支付，可通过 `Factory.nativeIssuanceFee()` 核对。

平台只有以下两类全局收款角色，地址都保存在 Factory：

| 收入 | 当前收款人查询 | 领取 | 改址 |
| --- | --- | --- | --- |
| 全部原生发行费 | `issuanceFeeRecipient()` | 当前收款人调用 `claimIssuanceFees()` | 当前收款人调用 `setIssuanceFeeRecipient(newRecipient)` |
| 股票交易费的平台 10% 分成 | `tradeFeeRecipient()` | 任何人调用 `Core.claimPlatformTradeFees(token)`，支付给当前收款人 | 当前收款人调用 `setTradeFeeRecipient(newRecipient)` |

两个地址可以相同或不同，各自修改互不影响。新地址必须非零，一笔交易立即生效，无需接收方确认；新地址接管本类修改权及全部历史未领取、未来收入，旧地址立即失权。交易费换址覆盖全部市场。Dev、Holder、Creator 和 LP 的收益不因平台换址改变，也没有任意第三方的覆盖或救援权限。

核验区块的发行费收款人为 **`0x9a8bC2e91fbC6C96d17c7Deb391F42bcf6Ef466E`**，平台交易费收款人为 **`0x7889Ea484DD5ea1ba65eb4f8668839c7ddaB217c`**。这些是可变角色地址，接入应读取 Factory 当前 getter，不能按固定地址缓存。

发行费未领取总额查询 `nativeIssuanceFeesAccrued()`，平台交易费仍按市场查询 `Core.accounting(token).platformClaimable`。换址不转账或清空账本。领取时缓存实际收款地址，转账及领取事件使用同一快照；回调中换址只影响后续支付。索引器通过 `IssuanceFeeRecipientChanged` / `TradeFeeRecipientChanged` 及时更新地址，实际到账按 `IssuanceFeesClaimed` / `PairedIncomeClaimed` 核对。

## 7. 池发现与毕业问题

没有毕业条件、毕业状态或迁移后的第二个池。`settleLaunchPosition` 是发行 LP 收益结算，不是毕业或提取发行本金。

池标识读取 `Core.market(token).poolId` 或 `Factory.poolIdOf(token)`；`Factory.isCookToken(token)` 校验发行身份。V4 使用单例 PoolManager，**没有独立 Pair 合约地址**，池由 PoolManager 地址与 `bytes32 poolId` 标识。

PoolKey 为两币按地址排序、`fee=0`、`tickSpacing=60`、`hooks=CookCore`；`Core.computePoolId(token, pairedAsset)` 可交叉核验。

## 8. MM 的 LP 操作与收益

外部 LP 使用 [PositionManager ABI](abi/PositionManager.json)，LP 仓位表示为 NFT。添加流动性的授权路径与买卖不同：**两种 ERC20 approve 给 Permit2，再在 Permit2 中授权 PositionManager**。

资金授权与 NFT 管理权限分开：管理已有仓位需要 NFT owner 或已授权 operator（ERC721 `approve` / `setApprovalForAll`）。新增仓位可指定 NFT owner；NFT 转让后，尚未领取的仓位费用权益也随 NFT 转移。

普通 COOK 手续费的 **30%** 按成交经过的活跃流动性区间即时分配至 V4 仓位费用账本。LP 仅取得自己参与成交区间对应的份额，新仓位不取得加入前的奖励；通过 PositionManager 领取，不是调用 Core 领取 LP 奖励。

| 操作 | PositionManager 接口 / action |
| --- | --- |
| 新建 LP NFT | `modifyLiquidities(unlockData, deadline)`，`MINT_POSITION (0x02)`；本包实测后接 `SETTLE_PAIR (0x0d)` 结算两币，动作串 `0x020d` |
| 增加 / 减少流动性 | 同一入口，`INCREASE_LIQUIDITY (0x00)` / `DECREASE_LIQUIDITY (0x01)`，后接资金结算动作 |
| 领取费用 | 本包实测动作 `0x0111`：`DECREASE_LIQUIDITY` 且 liquidity=0，再以 `TAKE_PAIR` 将费用转给指定收款人 |
| 转让仓位 | ERC721 `transferFrom(from, to, tokenId)` |
| 关闭并销毁 LP NFT | `modifyLiquidities` 的 `BURN_POSITION`；与 MEME 代币销毁不同 |

`unlockData` 为 `abi.encode(bytes actions, bytes[] params)`。以下为 ethers v6 参数化示例，使用两次 `CLOSE_CURRENCY` 处理币种 delta；所有地址、tokenId、金额、区间、liquidity 和 deadline 均由当前部署与策略提供。实际交易附件还示范了 `SETTLE_PAIR` 和 `TAKE_PAIR` 两种处理方式。

```js
// 资金已完成 ERC20 -> Permit2 -> PositionManager 授权。
const abi = ethers.AbiCoder.defaultAbiCoder();
const poolKeyType = "tuple(address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks)";
const close0 = abi.encode(["address"], [poolKey.currency0]);
const close1 = abi.encode(["address"], [poolKey.currency1]);

// 新建仓位，金额上限必须来自策略与当前状态，不使用无限上限。
const mintParams = abi.encode(
  [poolKeyType, "int24", "int24", "uint256", "uint128", "uint128", "address", "bytes"],
  [poolKey, tickLower, tickUpper, liquidity, amount0Max, amount1Max, nftOwner, "0x"]
);
const mintData = abi.encode(["bytes", "bytes[]"], ["0x021212", [mintParams, close0, close1]]);
await positionManager.modifyLiquidities(mintData, deadline);

// 纯领取：liquidity=0，不撤出本金，两种资产付给调用者。
const collectParams = abi.encode(
  ["uint256", "uint256", "uint128", "uint128", "bytes"],
  [tokenId, 0n, 0n, 0n, "0x"]
);
const collectData = abi.encode(["bytes", "bytes[]"], ["0x011212", [collectParams, close0, close1]]);
await positionManager.modifyLiquidities(collectData, deadline);
```

减仓使用相同 `DECREASE_LIQUIDITY` 参数，但填入实际移除的 liquidity 和策略最低两币输出。关闭仓位用 `BURN_POSITION (0x03)`，可自动撤出剩余流动性、结算本金并销毁 NFT；后接两次 `CLOSE_CURRENCY` 时动作串为 `0x031212`。这与 MEME 销毁不同。

指定 LP 费用收款人可用 `DECREASE_LIQUIDITY(liquidity=0)` 后接 `TAKE_PAIR (0x11)`，动作串 `0x0111`；`TAKE_PAIR` 参数是 `(address currency0,address currency1,address recipient)`。有 NFT 操作权限的 owner/operator 才能管理该仓位。查询使用 `ownerOf(tokenId)`、`getPositionLiquidity(tokenId)`、`getPoolAndPositionInfo(tokenId)`，池状态读取 StateView。

初始发行仓位由 Core 持有，本金永久锁定，其费用收益固定归市场 Creator；外部 MM 的 LP NFT 是独立仓位，可转让和撤出。

本次 NFT **40314** 的已成功操作如下，逐项动作参数在补充交易附件中：

| 操作 | 交易 | actions |
| --- | --- | --- |
| 新建 | [`0xd8dc27aea51c874f60a8c2e8839deecd6fbe08c2bbf392346a44007a5675c92c`](https://sepolia.etherscan.io/tx/0xd8dc27aea51c874f60a8c2e8839deecd6fbe08c2bbf392346a44007a5675c92c) | `0x020d` |
| 增仓 | [`0x1440c417af8bbf9a314eefb8258cc4db414e6b1dfa1c6e83cd74836553ac9a75`](https://sepolia.etherscan.io/tx/0x1440c417af8bbf9a314eefb8258cc4db414e6b1dfa1c6e83cd74836553ac9a75) | `0x000d` |
| 只领费用 | [`0xe129968155b572e52153bd2d6b2d02fe5efb7d16cdf6ae22822e3a8a43435ea9`](https://sepolia.etherscan.io/tx/0xe129968155b572e52153bd2d6b2d02fe5efb7d16cdf6ae22822e3a8a43435ea9) | `0x0111`，liquidity=0 |
| 减仓 | [`0x76a4047db14f0ba876fa9df3622916213fce9d9a39f4d69957b6c53dbfa7b29b`](https://sepolia.etherscan.io/tx/0x76a4047db14f0ba876fa9df3622916213fce9d9a39f4d69957b6c53dbfa7b29b) | `0x0111` |
| 撤余仓并销毁 NFT | [`0xa67595a7462027f4e0d9189ce60d0464c33cbc99330cdf67eb5d22014278499f`](https://sepolia.etherscan.io/tx/0xa67595a7462027f4e0d9189ce60d0464c33cbc99330cdf67eb5d22014278499f) | `0x0311` |

该次 LP 领费实收 **`70446301554734` raw SPCXs**。样例 NFT 已销毁，当前对其 `ownerOf` 等存续性查询可能回滚；新操作应使用 MM 自己的有效 NFT。当前附件没有该 NFT 的转让交易，转让入口仅提供接口说明。

## 9. 持币分红与 Creator 收益

MM 钱包自持 MEME 可按有效持仓参与 Holder 分红。若市场 `holderWeight=30`，则普通 COOK 手续费的 **30%** 进入 Holder 预算；这与 LP 的 30% 是不同份额，不会向交易者重复收费。投入池中的 MEME 不再属于该钱包自持余额，LP NFT 本身不计作 MEME 持币量。

| 行为 | 查询 / 操作 | 收款 |
| --- | --- | --- |
| Holder 可领分红 | `Core.pendingHolderDividends(token, holder)` | 返回配对 ERC20 raw 数量 |
| Holder 领取 | 持币人调用 `Token.claimDividends()` | 配对 ERC20 付给调用持币人 |
| Creator 发行 LP 可领收益 | `Core.creatorClaimable(token)` | 已结算的配对币 / MEME 数量 |
| 发行 LP 收益结算 | `Core.settleLaunchPosition(token)`，任何人可触发 | 记入固定 Creator 待领取账本，不提取本金 |
| Creator 领取 | 固定 Creator 调用 `Core.claimCreatorIncome(token)` | 两种资产付给固定 Creator |

Holder 分红每小时归集、下小时线性释放，按释放时的合资格余额累积。`Core.pendingHolderDividends` 会计入当前时间已释放而尚未推进记账的收益；Token 的 `pendingDividends` 只看已记账指数，可能低估，所以接入优先读取 Core。领取不需要 approve，不能另指定 recipient；卖完 MEME 仍可领取先前已累积的收益。Creator 领取不会自动结算发行仓位费用，应先结算再查询、领取。

Creator 收益领取与 Holder 分红领取是两类独立操作，不能把 `claimCreatorIncome` 的事件当作 `claimDividends()` 证据。普通 Holder 不需要 Creator 身份；MM 自己创建市场时可分别查询自身两类收益。

| 本次成功样例 | 交易 | 实际收到 |
| --- | --- | --- |
| Holder 分红领取 | [`0x1133ef7c04f377b446bd742ad11263cbbf2e9841f0eb90aa078da039b41f5fd9`](https://sepolia.etherscan.io/tx/0x1133ef7c04f377b446bd742ad11263cbbf2e9841f0eb90aa078da039b41f5fd9) | `13045138282935031` raw SPCXs |
| Creator 发行仓位收益领取 | [`0xa3fda22d5be5205b1822f2d2dc0c33c84bd8870e166bc3c712ad4a152b1cd03d`](https://sepolia.etherscan.io/tx/0xa3fda22d5be5205b1822f2d2dc0c33c84bd8870e166bc3c712ad4a152b1cd03d) | `62140819484440557` raw SPCXs；该次 MEME 为 0 |

## 10. 买卖示例与实际交易

以下示例中的 `core` 应绑定第 2 节的新 Core 地址、附包 ABI 与 signer，`tokenAddress` 应使用本包实际样例或该 Factory 创建的其他市场；金额和价格边界由策略输入。

```js
const market = await core.market(tokenAddress);
const paired = new ethers.Contract(market.pairedAsset, erc20Abi, signer);
const grossAmountIn = ethers.parseUnits(inputAmount, await paired.decimals());
const recipient = await signer.getAddress();
const deadline = BigInt((await provider.getBlock("latest")).timestamp + 300);
const quotedParams = {
  token: tokenAddress, grossAmountIn, minimumAmountOut: 0n,
  sqrtPriceLimitX96: strategyPriceLimitX96, deadline, recipient, buyMeme: true
};
const quote = await core.previewExactInput.staticCall(quotedParams);
const params = { ...quotedParams, minimumAmountOut: quote.amountOut * 9950n / 10000n };
await (await paired.approve(await core.swapExecutor(), grossAmountIn)).wait();
await core.exactInput.staticCall(params);
const receipt = await (await core.exactInput(params, { value: 0n })).wait();
```

示例选择 50 bps 的净输出容忍范围和 300 秒 deadline，仅用于说明参数化调用；策略须自行确定边界，提交前重新询价。卖出设置 `buyMeme=false`，`grossAmountIn` 为 MEME raw 数量，改在 MEME ERC20 上授权 Executor。

实际成交以 Core `SwapExecuted` 事件为准；receipt 不包含 Solidity 返回值。未用输入可能非零，历史 quote 不能当作下一笔成交承诺。

[transactions.json](transactions.json) 已包含本次部署同一 COOKEA/SPCXs 市场的两笔成功交易，receipt 均为 **status=1**，目标地址均为新 Core，`msg.value=0`：

| 方向 | 交易哈希 / 区块 | 实际支付 | 净收到 | COOK 费 |
| --- | --- | --- | --- | --- |
| 买入 | [`0x192585bee2c5adc864fe212789e3dfae6f3e1aa985e38274604d092b936dc4dc`](https://sepolia.etherscan.io/tx/0x192585bee2c5adc864fe212789e3dfae6f3e1aa985e38274604d092b936dc4dc)，11872319 | `5000000000000000000` raw SPCXs（5 枚） | `47035097031309401788789795` raw COOKEA | `50000000000000000` raw SPCXs（0.05 枚） |
| 卖出 | [`0x908b6ca8510da786b752b523526b758b716c28633cdd07d8bad11c223496e868`](https://sepolia.etherscan.io/tx/0x908b6ca8510da786b752b523526b758b716c28633cdd07d8bad11c223496e868)，11872363 | `11758774257827350447197448` raw COOKEA | `1391396910523277429` raw SPCXs | `14054514247709874` raw SPCXs |

两笔均 `unusedAmountIn=0`。附件含 Tuple 调用参数、关键成交事件与实际资产转账；历史 `deadline` 已过期，不能原样重放 calldata。两笔在各自交易前一区块的 `previewExactInput` 历史询价均已成功复核，实际输入、净输出、手续费和未用输入四个金额字段均与 `SwapExecuted` 一致。

[supplemental-transactions.json](supplemental-transactions.json) 提供本次新市场的创建、LP、Holder 分红、Creator 结算和领取、Dev / 平台交易费领取及回购成功样例，均与当前 Core / Factory / poolId 关联。Holder 分红领取和 Creator 发行仓位收益分别解码，不能混作同一类收入。

附件：[机读部署清单](sepolia.json)、[ABI 清单](abi/README.md)、[买卖交易样例](transactions.json)、[创建 / LP / 收益交易样例](supplemental-transactions.json)。
