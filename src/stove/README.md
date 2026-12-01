# Stove Stock Token Minting and Redemption

`CookStoveGateway.trade(quote, stoveSignature, maxAmountIn, minAmountOut)` wraps Stove's signed quotes and immediate settlement. The user approves the gateway, which grants a temporary allowance to the fixed Stove Router. Stock or settlement tokens go directly to the calling wallet, and the same transaction refunds unused input. The source comes from commit `3c791e6e202db4f0e174b22ef7858be985607d62` with updated interface import paths.

## Existing Deployments

| Network and read-only verification block | CookStoveGateway | Stove Router |
| --- | --- | --- |
| BSC Mainnet (56), `134723973` | [0xB168fB11f4293426aCD5079374545D3D1B2F5d8e](https://bscscan.com/address/0xB168fB11f4293426aCD5079374545D3D1B2F5d8e) | [0x3ad52C80582A5af5A2A36D570Bcb2D751329b699](https://bscscan.com/address/0x3ad52C80582A5af5A2A36D570Bcb2D751329b699) |
| BSC Testnet (97), `143858992` | [0xBeFC4f4E5CCeD427d883FFBC9Bec1d0641E5cE69](https://testnet.bscscan.com/address/0xBeFC4f4E5CCeD427d883FFBC9Bec1d0641E5cE69) | [0xD1fCC25B80Ec3d7f00ab948c1fFF0Ba75994ac0e](https://testnet.bscscan.com/address/0xD1fCC25B80Ec3d7f00ab948c1fFF0Ba75994ac0e) |

At the verification blocks, the gateways and routers on both chains returned `paused() == false`. Both gateways supported the USDT and USDC addresses listed in Stove's documentation for the corresponding chain. The mainnet router returned true for `callerWhitelistEnabled()` and for `isCaller(mainnetGateway)`. The testnet caller allowlist flag was false. After compiling with solc 0.8.26 and substituting the immutable router address for each chain, both full gateway runtime hashes matched the on-chain hashes. A live trade requires a valid Stove quote for the target chain, settlement asset, and stock token. The workspace lacked institutional quote credentials, so verification covered read-only on-chain state and contract tests using locally signed quotes. [Stove network addresses and access requirements](https://docs.proto.stove.finance/developer/maker/swap/overview.html)

## Usage

| Direction | Quote field | Input token the user approves for the gateway | Token received |
| --- | --- | --- | --- |
| Mint | `quote.isBuy = true` | `quote.assetToken` | `quote.stockToken` |
| Redeem | `quote.isBuy = false` | `quote.stockToken` | `quote.assetToken` |

1. Select the gateway by chain ID and read `stoveRouter()`, `paused()`, and `isSupportedAsset(assetToken)`. The user must hold and approve the full `maxAmountIn`, with the **gateway address** as the spender.
2. Request a fresh quote for the selected direction through the backend using Stove's institutional credentials. Map the field names to Solidity camelCase per the interface. Preserve the signed values and each token's raw integer units. The user confirms positive values for `maxAmountIn` and `minAmountOut` independently. Stock tokens can represent whole or fractional shares. Use the actual token's decimals. [Requesting a signed quote](https://docs.proto.stove.finance/developer/maker/swap/quote.html) · [Quote structure](IStoveRouter.sol)
3. Call `gateway.trade(quote, signature, maxAmountIn, minAmountOut)` from the user's wallet with zero native value. The receipt's `TradeExecuted` event reports the actual amounts spent, received, and refunded. The Stove Router verifies the signature and prevents quote ID replay. Request a new quote after expiration or use. Tokens transferred directly to the gateway cannot be recovered. [Gateway ABI](../../abi/CookStoveGateway.json) · [Router ABI](../../abi/IStoveRouter.json)

## Build and Test

```sh
forge test --offline --match-path 'test/stove/*.t.sol' --summary
make abi
make abi-check
```

Cook V1 releases reference existing gateways by chain ID from the registry. The subgraphs on chains 56 and 97 backfill administrative history and successful trades starting at the gateway creation receipt. Query mint and redeem activity by the event's `caller`. The `amountRefunded` field uses the input token's raw integer units. The owner can add and remove settlement assets, pause and resume trading, and transfer ownership. [Public registry](../../deployment/stove-gateways.json) · [GraphQL query examples](../../subgraph/v1/README.md#stove-stock-token-minting-and-redemption)

For a new standalone instance, the constructor takes `(stoveRouter, initialAssetToken, owner)`. The new mainnet gateway address needs its own caller authorization from Stove.
