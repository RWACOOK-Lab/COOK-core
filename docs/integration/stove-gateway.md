# Stove Gateway 接入

`CookStoveGateway` 是独立的 Stove 股票 mint/redeem 入口，与 Cook Core 合约没有业务关联。
共用仓库、构建与部署工具不会改变这个边界：Gateway 不调用 Core/Factory、不读取 Cook Registry、
不额外收手续费、不保管库存，也不保存异步订单。有效股票和报价由 Stove 协议决定。

`quote.isBuy = true` 使用报价中的结算资产 mint StockToken/ShareToken；`false` 输入股票并 redeem 到同一报价资产。
Gateway 的结算资产由 owner 维护白名单；`quote.assetToken` 必须当前被放行。
付款、收款和退款均为 `msg.sender`。Router 为 immutable；合约不能升级或回收误转资金。

构造参数为 `(router, initialAssetToken, owner)`，只放行该链 Stove 默认结算资产，资产地址必须非零、有合约代码且不等于 Router。
部署 YAML 可配置 `stoveGateway.additionalAssetToken`：部署器先通过 `setAssetSupported(token, true)` 加入第二个结算币，再交给配置 owner；`make fork-test` 使用相同流程。需要这一步时构造 owner 暂为部署者，实际构造参数见部署记录的 `constructorOwner`。
owner 调用 `setAssetSupported(token, true/false)` 新增或移除，客户端用 `isSupportedAsset(token)` 查询当前状态。
每次实际变更（含构造时初始放行）发出 `AssetSupportUpdated(assetToken, supported)`；重复同值调用不重复发事件。
不提供链上枚举，客户端可使用该事件历史或 subgraph 的 supported 资产列表。
移除后，买入和卖出都会被拒绝，包含移除前已签但尚未执行的报价；重新添加不绕过 Stove 的过期/重放检查。

Stove 当前每条链使用一种默认结算资产。Gateway 放行某个币不代表 Stove 能为其报价或结算；
白名单支持运维调整，不提供同链 USDT/USDC 自由切换或稳定币互换，也不允许当前放行的结算资产被当作股票 Token。

## 接口与交易流程

ABI 位于 [`abi/CookStoveGateway.json`](../../abi/CookStoveGateway.json) 和
[`abi/IStoveRouter.json`](../../abi/IStoveRouter.json)，用 `make abi` 导出、`make abi-check` 核对。
`IStoveRouter` 仅包含调用所需接口，不包含真实 Stove 实现的全部错误。

```solidity
trade(Quote quote, bytes stoveSignature, uint256 maxAmountIn, uint256 minAmountOut)
    returns (uint256 amountInSpent, uint256 amountOutReceived)
```

1. 核对 chain ID、部署报告中的 `contracts.stoveGateway.address`、链上 `stoveRouter()` / `paused()`，以及 `isSupportedAsset(quote.assetToken)`。
2. 用户持有完整输入预算和 gas，批准**输入 Token 给 Gateway**；需要先清零的 Token 先完成零授权。
3. 授权确认后，由服务器获取新的 Stove 签名报价；凭证和出口 IP 配置只在服务器保管。
4. 展示方向、资产、预算上限、最低到账、Stove 费用和有效期，确认后由用户钱包调用 `trade`，`value = 0`。
5. 查询 receipt 和 `TradeExecuted`，使用实际支出、实际到账、退款记账。提交超时或 pending 时先查原交易，避免重复执行。

用户不授权 Stove Router 或 Permit2。Gateway 只在执行期间将本次预算授权 Router，成功结束后清零。
`block.timestamp >= quote.expiresAt` 即过期；不要硬编码报价寿命。过期后取得新报价并重新展示确认。
本仓库不实现业务报价服务器、前端或机构凭证管理。

## Quote 字段

字段顺序与 ABI 保持一致。服务器仅转换字段名称，签名和已签字段必须原样保留。

| Stove JSON | Solidity 字段 | ABI 类型 |
| --- | --- | --- |
| `quote_id` | `quoteId` | `bytes32` |
| `ticker` | `ticker` | `string` |
| `exchange` | `exchange` | `uint16` |
| `is_buy` | `isBuy` | `bool` |
| `chain_id` | `chainId` | `uint256` |
| `amount_type` | `amountType` | `string` |
| `amount_in` | `amountIn` | `uint256` |
| `amount_in_used` | `amountInUsed` | `uint256` |
| `amount_out` | `amountOut` | `uint256` |
| `fee_amount` | `feeAmount` | `uint256` |
| `stock_token` | `stockToken` | `address` |
| `asset_token` | `assetToken` | `address` |
| `price` | `price` | `uint256` |
| `expires_at` | `expiresAt` | `uint256` |

`signature` 作为 `stoveSignature` 传入。`amountType` 使用响应值，不能用请求枚举自行替换。
`expiresAt` 为 Unix 秒；所有金额为相应 Token 的 raw units。`feeAmount` 使用稳定币单位，
redeem 的输入是股票，因此不能直接把输入与费用相加。精度读取并核实实际 Token `decimals()`，不要默认稳定币均为 6 位。
后端将 `uint256` 序列化为十进制字符串，前端用 `bigint`；金额不能先经过 JavaScript `number`。

`maxAmountIn` 与 `minAmountOut` 不在 Quote 签名中，是用户独立确认的资金约束。
结算币属于签名内容，不能把 USDT 报价中的 `assetToken` 改成 USDC；切换资产必须获取新报价。
Quote 不绑定用户，Router 负责验签和 quote ID 防重放；另一个取得报价的用户可能先消费它，
但只能使用自己的资金并交割到自己的钱包。每次交易尝试使用独立短期报价，不把 quote ID 当成身份凭证。

## 资金、退款与 Token 范围

Gateway 先转入完整 `maxAmountIn`，即使实际支出较少，用户也必须持有并授权全部预算。
预算必须大于零且不低于 `quote.amountInUsed`，`minAmountOut` 也必须大于零。
输出检查以用户实际余额增量为准，不依赖 Router 的返回值，也不按 Quote 自行推导净费用。

设交易前 Gateway 输入余额为 `B`，预算为 `M`，Router 执行后余额为 `A`，必须满足 `B ≤ A ≤ B + M`。
退款为 `A - B`，支出为 `M - (A - B)`；退款后 Gateway 输入余额恢复 `B`，用户必须精确收到退款。
例如预算 100、实际支出 97，退款为 3；原先误转入 Gateway 的余额保持隔离，不参与预算。
Gateway 自身的输出历史余额也不能减少。
每种结算资产分别核算、退款和授权；本笔未使用的结算资产不参与预算，不能跨币种合并 raw units。

支持标准 ERC-20 及 `SafeERC20` 可处理的无返回值、先清零授权资产；输入/退款扣税、rebase、
伪造余额等破坏精确核算的资产不在支持范围。任何环节失败整笔交易回滚，包括 Router 的报价消费
和 Gateway 临时授权；用户此前独立确认的 `approve` 不会回滚，必要时另外撤销。

## 事件与错误处理

`TradeExecuted` 的 indexed 字段为 `quoteId`、`caller`、`stockToken`；其余字段是 `isBuy`、
`inputToken`、`outputToken`、`amountInSpent`、`amountOutReceived`、`amountRefunded`。
金额分别使用对应输入/输出 Token 的 raw units。索引以 chain ID、交易哈希和 log index 标识成交。
可选的 Gateway subgraph 数据源与 Cook 市场统计独立，配置见 [subgraph 文档](../../subgraph/README.md)。

使用 Gateway ABI 解码本地错误，真实 Router 错误使用独立核验的上游 ABI。常见处理：

| 错误 | 处理 |
| --- | --- |
| `ChainIdMismatch` / `QuoteExpired` / `InvalidQuote` | 修正网络或报价，重新获取并确认 |
| `UnsupportedAsset` / `InputOutputSame` / `InvalidContract` | 核实网络、当前白名单和 Token 代码；移除资产后买卖均禁止 |
| `InvalidAmount` / `InsufficientBalance` | 修正预算或最低到账；不能暗中降低用户约束 |
| `InsufficientOutput` | 实际到账不足，保留失败信息并重新报价 |
| `InputTransferMismatch` / `RefundMismatch` / `InputBalanceMismatch` / `OutputBalanceMismatch` / `AllowanceMismatch` | 排查 Token/Router 的资金模型，停止自动重试 |
| 权限、暂停、安全转账或上游错误 | 保留原始 revert data、交易哈希和 quote ID，再核对权限、准入、余额与授权 |

业务日志记录关联 ID、链、报价和交易状态，不输出 Secret、私钥或完整凭证。

## 权限与运维

owner 可 `pause()`、`unpause()`、`setAssetSupported(token, supported)` 和 `transferOwnership(newOwner)`。交接一步生效，旧地址立即失权；
交接前核实新地址控制权，完成后检查事件和 `owner()`。禁止零地址或放弃管理权。
暂停同时禁止双向交易，不撤销用户已有授权。
暂停时仍可变更白名单；允许清空白名单。变更入口受重入锁保护，不能在一笔交易的 Token/Router 回调中途修改。
添加资产前应核实 Stove 在该链的支持状态和 Token 精度、费用、转账行为；修改白名单不会修改已签报价，也不会自动撤销用户授权。

**不要直接转 Token 或原生币到 Gateway，误转可能永久无法取回。**合约没有资产回收或任意调用入口。
更换 Router 需部署新 Gateway；结算资产白名单可由 owner 调整，Router 的上游限制仍生效。
本版尚未部署，不保留旧 `assetToken()` / `assetToken0()` / `assetToken1()` getter；前后端使用当前 ABI。
Router 地址固定仍可能指向可升级代理，需另外审查其实现、权限、签名者和升级变动。

部署入口见 [YAML 部署器](../deployment/generic-js-deployer.md)，真实发布门禁见
[Gateway 生产验收](../deployment/stove-verification.md)。迁移后的本地测试不等于真实 Stove 验收或主网准入。
