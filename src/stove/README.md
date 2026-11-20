# Stove 股票申购与赎回

`CookStoveGateway.trade(quote, stoveSignature, maxAmountIn, minAmountOut)` 封装 Stove 的签名报价和即时交割。用户授权 Gateway，Gateway 临时授权固定的 Stove Router。股票或结算币直接交付给调用钱包，未使用的输入预算在同一笔交易退回。源码来自历史提交 `3c791e6e202db4f0e174b22ef7858be985607d62`，仅调整接口 import 路径。

## 已有部署

| 网络与只读核验块 | CookStoveGateway | Stove Router |
| --- | --- | --- |
| BSC Mainnet（56），`134723973` | [0xB168fB11f4293426aCD5079374545D3D1B2F5d8e](https://bscscan.com/address/0xB168fB11f4293426aCD5079374545D3D1B2F5d8e) | [0x3ad52C80582A5af5A2A36D570Bcb2D751329b699](https://bscscan.com/address/0x3ad52C80582A5af5A2A36D570Bcb2D751329b699) |
| BSC Testnet（97），`143858992` | [0xBeFC4f4E5CCeD427d883FFBC9Bec1d0641E5cE69](https://testnet.bscscan.com/address/0xBeFC4f4E5CCeD427d883FFBC9Bec1d0641E5cE69) | [0xD1fCC25B80Ec3d7f00ab948c1fFF0Ba75994ac0e](https://testnet.bscscan.com/address/0xD1fCC25B80Ec3d7f00ab948c1fFF0Ba75994ac0e) |

核验时两条链的 Gateway 和 Router 均未暂停（`paused() == false`），Gateway 都已放行该链官方文档所列的 USDT、USDC。主网 Router 的 `callerWhitelistEnabled()` 返回 true，`isCaller(主网 Gateway)` 返回 true；测试网的调用方白名单开关为 false。使用 solc 0.8.26 将各链 Router 的 immutable 地址回填后，两份 Gateway 的完整 runtime 哈希均与链上一致。实际成交还需 Stove 为对应链、结算资产和股票签发有效报价。本次工作区缺少机构报价凭证，验证范围为只读链上状态及使用本地签名报价的合约测试。[Stove 网络地址及访问条件](https://docs.proto.stove.finance/developer/maker/swap/overview.html)

## 调用

| 方向 | 报价字段 | 用户授权给 Gateway 的输入币 | 用户收到 |
| --- | --- | --- | --- |
| Mint / 申购 | `quote.isBuy = true` | `quote.assetToken` | `quote.stockToken` |
| Redeem / 赎回 | `quote.isBuy = false` | `quote.stockToken` | `quote.assetToken` |

1. 按 chain ID 选择 Gateway，读取 `stoveRouter()`、`paused()` 和 `isSupportedAsset(assetToken)`。用户持有并授权完整的 `maxAmountIn`，spender 填 **Gateway 地址**。
2. 通过后端的 Stove 机构凭证请求该方向的新报价。按接口结构将字段名映射为 Solidity 的 camelCase，保持签名字段值和各币原始整数单位。由用户独立确认正数 `maxAmountIn` 和 `minAmountOut`。股票可能是整股或碎股，按实际 token 的 decimals 处理。[获取签名报价](https://docs.proto.stove.finance/developer/maker/swap/quote.html) · [Quote 结构](IStoveRouter.sol)
3. 用用户钱包调用 `gateway.trade(quote, signature, maxAmountIn, minAmountOut)`，原生币 value 为零。收据中的 `TradeExecuted` 给出实际支出、到账及退款。Stove Router 负责验签及 quote ID 防重放；报价到期或已消费时重新取价。直接转币到 Gateway 的余额没有回收入口。[Gateway ABI](../../abi/CookStoveGateway.json) · [Router ABI](../../abi/IStoveRouter.json)

## 构建和测试

```sh
forge test --offline --match-path 'test/stove/*.t.sol' --summary
make abi
make abi-check
```

Cook V1 发布按 chain ID 引用登记表中的已有 Gateway。链 56 和 97 的子图从 Gateway 的创建回执开始回补管理历史与成功成交。用事件的 `caller` 查询 mint/redeem，`amountRefunded` 按输入币的原始整数单位记录。Owner 可增删结算资产、暂停或恢复交易及转让所有权。[公共登记表](../../deployment/stove-gateways.json) · [GraphQL 查询示例](../../subgraph/v1/README.md#stove-股票申购与赎回)

独立新实例的构造参数为 `(stoveRouter, initialAssetToken, owner)`。新主网 Gateway 地址须单独取得 Stove 的调用方准入。
