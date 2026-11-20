# Cook.fun V1 集成规范

## 发行与预览

`predictTokenAddress(creator, params)` 使用 Factory 地址、`keccak256(abi.encode(creator, params.salt))` 和实际 MEME initcode 计算 CREATE2 地址。`previewLaunch(creator, params)` 校验参数并返回预计 MEME 地址、精确发行费和按输入顺序排列的 1–2 个池。`createLaunch(params)` 以调用者为 creator，要求 `msg.value` 等于发行费。只保留原 B 池时，提交一个 `weightBps=10000` 的 B 项。

每池 `targetSqrtStockPerMemeX96` 一律为 `floor(sqrt(stock 最小单位 / MEME 最小单位) × 2^96)`，两币均为 18 位小数。前后端先用完整初始供应量计算定价，随后对有理数执行整数平方根。手填 `0.002 A/MEME`、`10 B/A` 时，B 池目标为 `0.02 B/MEME`。链上以此固定方向算 tick，并向下对齐至 spacing，远端为起点加模板宽度。实际池发生反向排序时反射两端 tick。`sqrtPriceX96` 是官方的 currency1/currency0 方向，`alignedSqrtStockPerMemeX96` 固定为 stock/MEME 方向供展示。最大初价偏差以对齐后价格与目标价格的比例校验，单位为 bps。

`PoolPreview` 同时携带完整 PoolKey、PoolId、库存、区间、仓位 L、预计入仓、逐池正常粉尘和粉尘上限。L 由官方 `LiquidityAmounts` 向下计算，预计入仓由核心 `SqrtPriceMath` 正向增加 L 时的整数规则向上取整。执行校验官方 NFT 的 owner、PoolKey、区间、L 和实际两币余额差。`minInventory`、`minLiquidity`、区间和粉尘上限是部署时冻结的模板参数，测试向量的取值仅用于验证代码路径。名称和符号按原始 UTF-8 字节计，长度分别为 1–64、1–16，须为有效 UTF-8，禁用 ASCII 控制字符。

`LaunchCreated` 记录已确定的经济配置、一次 mint 量和按 `params.pools` 输入顺序排列的 `stocks`。单池包含一个地址，双池包含两个。同一笔创建回执内依次发出对应的 `PoolRegistered`，保留逐池原 NFT、初价和库存。`CreationFeePaid` 每个成功项目发一次，零费也有对应记录。注册已初始化的池会以 `PoolAlreadyInitialized` 回滚，可保留经济输入更换 salt 并重新预览。初始仓位存入等于库存减正常粉尘，stock 支出为零，原 NFT 永久由固定金库持有。费率单位是 V4 pips，库存和分账单位是 bps。

MEME 的 `MemeBurned` 按真实销毁逐条记录，来源 `0` 为持有人，`1` 为发行粉尘，`2` 为费用分账，`3` 为回购。普通 `Transfer` 记录余额变化。事件消费方以 `(blockHash, transactionHash, logIndex)` 定位事实，以官方 PoolManager `Swap` 为成交事实。

确认页应展示完整 Dev 收款地址、创建后永久固定，以及领取时需要该地址主动调用 `claimDev`。可对已知无法发起该调用的系统合约做提示。支持可以主动执行该调用的合约钱包。

## 原生路由交付

报价和单池编码按地址值校验输入、输出与完整 PoolKey。应用应按 chainId 和合约地址选定官方部署和交易池，并展示最终用户实收币种及最低输出。

`forkV3ThenV4` 和 `forkV4ThenV3` 仅用于单写入者的隔离 fork。两条路线都要求报价及建单时 Router 的中间 stock 余额为零。第一跳把本次输出提供给 Router，第二跳消耗 Router 该币余额，最后一跳保留用户 `minOut`。历史库存与本次新增量的归属不同，链下读取只能证明观测时点的余额。

前端对上述两条生产路线交付前，应验证固定版本官方路由能在同一交易内限定第二跳只使用本次第一跳归属用户的产出，保护最终用户到账下限，并把属于用户的残留退回用户。应以两向、报价过期、最终输出不足及 Router 已有中间币的情况验收。原生 V4→V4 路径通过单个 V4 exact-input 路径衔接同笔中间量。

## 资金不变量

- 每池独立计算两币累计实收与累计分配。每笔 `旧舍入 + 实收 = 新增分配 + 新舍入`。单位始终为该资产最小单位。资产承担的角色由当前池决定。
- 每币实物余额覆盖全部未清负债。直接转金库的余额保留原归属状态，平台和 Dev 的支付只扣授权账本，LP 和回购只扣本池指定预算。发行费单独记账。
- 奖励按 UTC `timestamp / 86400` 的完整日编号，同项目两种奖励币复用同一份 TWAB。历史权重与资格和余额的随后变化独立。
- 复投只读取原 NFT 并增加正 L。回购只允许登记池精确 stock 输入和达标的实际 MEME 输出，真实新增产出全部销毁。两个许可用途 nonce 各自单调递增并共享撤销版本。回购成功才占用交易级标记和本池冷却。

## 收益归集与领取

`harvest(poolIds)` 支持 1 至 `maxHarvestBatch` 个登记池，一次收原 NFT 的两币费用。`FeesHarvested` 按 PoolKey 的 currency0、currency1 记录实际到账。`RevenueAllocated` 的六项顺序是平台、LP、分红、回购、Dev、即时销毁。其数组存本次新增的整数份额，`feeLedger` 的同序数组保存历史累计分配，支付和投入只扣相应用途余额。

Policy 的 `assetBacking(vault, asset)` 返回实物余额、总负债、未归属余额。`claimPlatform(asset)` 仅由 Factory 的当前交易收益收款人调用，`claimDev(meme, asset)` 仅由项目固定 Dev 调用。`RevenueClaimed` 的 `meme` 为零地址时表示平台跨池聚合领取，逐池来源可由 `RevenueAllocated` 原始记录追溯。发行费领取与角色变更使用 Factory 独立事件。

## 持仓时间分红

持有人在 MEME 合约自行调用 `setDividendEligibility(enabled)`。`dividendWeights(holder, epoch)` 返回个人、全体的原始最小单位·秒。未结束周期只计算截至当前块的已发生时间，未来周期返回零。TWAB 使用永久检查点记录有效余额、`uint64` 时间和 `uint192` 累计值。最大供应为 `10^28` 最小单位，乘以 `2^64−1` 后小于 `2^158`。同秒变化合并，跨周期边界用二分查询和线性外推。

Policy 的 `dividendClaimable(vault, meme, asset, epoch, holder)` 返回按当前区块可计算的应得数和成熟标志。`claimDividends(meme, assets, epochs)` 接受 1–2 个绑定 stock 地址和 1–30 个已结束周期。重复资产或周期只支付一次，返回数组按输入资产位置对齐，重复资产位置为零。回执按实际资产和周期发出支付事件。所有领取标记、累计支付和负债扣减先于首笔转账，全批原子执行。`rollEmptyEpoch` 处理同样大小的批次，余额结转至调用日之后的第一个完整 UTC 日。某奖励资产失败时可单独处理另一资产。

## 回购与复投许可

EIP-712 domain 为 `name="Cook.fun V1"`、`version="1"`、执行链 `chainId`、`verifyingContract=Vault 地址`。签名者和策略版本由 `CookV1Policy` 持有，验证时从调用者取得 Vault 地址。首次版本为 1。仅部署时的 `quoteManager` 可换钥或单独撤销，操作均递增版本。Vault 固定引用该策略合约，策略也提供只读仓位数学。

### 签名身份交接

`quoteManager` 可以是能发起换钥或撤销调用的合约多签。`quoteSigner` 必须是报价服务实际控制的 ECDSA 签名身份，可由 HSM 或 MPC 持有。链上使用 `ECDSA.recover`，多签的 ERC-1271 签名不受支持。生产配置显式填两个角色，fork 中生成的临时 signer 仅用于测试。

部署或发起换钥前，交接方离线生成一个新的随机 32 字节挑战 nonce。命令中的 `chainId`、`signer` 使用待配置的链和地址。

```sh
nonce=$(node -e 'console.log("0x" + require("node:crypto").randomBytes(32).toString("hex"))')
node tools/v1-permits.mjs --signer-challenge "$chainId" "$signer" "$nonce"
node tools/v1-permits.mjs --check-signer "$chainId" "$signer" "$nonce" signature.txt
```

签名方用同一生产签名身份对输出的 `challenge` **原始 32 字节**执行 EIP-191 `signMessage`，或用 KMS 对输出的 `digest` 直接 ECDSA 签名并附 recovery ID。将返回的签名写入 `signature.txt` 后运行最后一行。挑战使用独立域、链 ID、地址和随机 nonce，不携带交易、授权或支出权限。校验通过后在发起换钥时重新核对目标，再读链确认 `quoteSigner` 和递增后的 `policyVersion`。验收可留地址、挑战和验证结果，私钥始终由签名方保管。

```text
BuybackPermit(bytes32 poolId,address meme,address stock,uint128 amountIn,uint128 minMemeOut,uint128 minExecutionAmount,uint64 validAfter,uint64 deadline,uint256 nonce,uint256 policyVersion)
CompoundPermit(bytes32 poolId,uint256 tokenId,uint128 amount0Max,uint128 amount1Max,uint128 minLiquidity,uint160 minSqrtPriceX96,uint160 maxSqrtPriceX96,uint64 deadline,uint256 nonce,uint256 policyVersion)
```

金额以各币原始整数计，复投按官方 `currency0/1` 排序、价格为 `sqrt(currency1/currency0) × 2^96`、流动性为原生 L。时间字段为 UTC Unix 秒，边界含 `validAfter` 和 `deadline`。`poolExecution(poolId)` 返回独立的 `compoundNonce`、`buybackNonce` 与成功回购时间。Buyback 由 Vault 调用官方 PoolManager 的固定单池 `unlock/swap/take/settle`。只销毁该笔 swap 的正向 MEME BalanceDelta，同笔直接转入的 MEME 留在未归属余额。普通与多跳交易使用官方 Universal Router 2.1.1。跳过码 1 表示本交易已有成功回购，2 冷却中，3 金额不足，4 原仓位区间失活或单边边界，5 tick 容量不足。金额不足及容量不足的复投保留本次合法 harvest，增仓调用失败全笔回滚。

`node tools/v1-permits.mjs` 用公开测试材料生成 ethers 签名向量。Solidity 集成测试以相同字段验证摘要及 recover。`signForkPermit` 只签本地 chain ID 31337，校验指定区块的链上摘要、签名者和版本。交易脚本报告保存区块、字段与 digest，排除仍有效的签名。生产签发方负责历史价格、滑点和 TTL 策略。
