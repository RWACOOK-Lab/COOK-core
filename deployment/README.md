# Deploy Cook V1 and the Goldsky Subgraph

Run the following commands from the repository root. On each chain, deploy Policy first, then Factory. The Factory constructor creates the Vault. Each MEME token is launched separately through that Factory. Use `make deploy` to broadcast explicitly to a public network. Dependency checks and previews are read-only. Deployment and test trades use separate signing configurations.

## 1. Select the Network and Configure Roles

Keep your existing `.env` and add the variables listed in [.env.example](../.env.example). Start by copying the public configuration for the target chain.

```sh
cp deployment/settings.example.yaml deployment/chapel.local.yaml
```

In the YAML file, set `chainId: 97`, the deployer wallet, both recipient addresses, the quote manager address, and the ECDSA signer address. Use the signer that will issue quote permits. Specify the issuance fee in wei and set it explicitly to `0` for free issuance. The template contains **candidate test values**. For mainnet, use a separate `deployment/mainnet.local.yaml` with `chainId: 56` and confirmed roles, fees, and economic parameters.

| Target | `COOK_CHAIN_ID` in `.env` | Default Goldsky network | RPC variable |
| --- | ---: | --- | --- |
| BSC Testnet | 97 | `chapel` | `BSC_TESTNET_RPC_URL` |
| BSC Mainnet | 56 | `bsc` | `BSC_RPC_URL` |
| Other compatible EVM chain | Target chain ID | Set `COOK_GRAPH_NETWORK` explicitly | `COOK_RPC_URL` |

For other chains you deploy to regularly, add a named preset under `deploymentNetworks` in the root `config.yaml`. Set `chainId`, `graphNetwork`, `rpcEnv`, and the three V4 dependencies. Subsequent runs select the preset by chain ID. For a custom chain, supply `COOK_RPC_URL` to the Docker entry point.

`COOK_RPC_URL` takes precedence over the preset RPC. Review or clear it when switching networks. You can omit the Goldsky network name on BSC to use the defaults above. For a custom chain, enter the addresses and trusted runtime hashes of `dependencies.poolManager`, `positionManager`, and `permit2` in its settings YAML. The chain must support EIP-1153 and already have compatible V4 Core, PositionManager, and Permit2 deployments. Goldsky must support the configured Subgraphs network. [Example configuration](settings.example.yaml) · [Goldsky network support](https://docs.goldsky.com/chains/supported-networks) · [Graph network registry](https://networks-registry.thegraph.com/TheGraphNetworksRegistry.json)

**BSC Testnet dependencies.** Uniswap's official list includes BSC Mainnet. The testnet preset uses the unofficial deployment from this project's historical deployment script. Verification on chain 97 at block `143845413` confirmed deployed bytecode, the historical PoolManager code hash, the PositionManager bindings, a nonzero NFT count, and WETH9. Each run rechecks the three runtime hashes, Permit2 signing domain, RPC chain ID, and EIP-1153 support. The public search did not confirm a second complete deployment attributable to an independent team and suitable for this project. [Official V4 deployments](https://developers.uniswap.org/docs/protocols/v4/deployments) · [Historical deployment script](https://github.com/ZemWang1230/Cook-core/blob/74de1f4608784293f3fb6e082e2dc42bda7620cd/script/deploy-uni.mjs)

| Chapel component | Address |
| --- | --- |
| PoolManager | [0x987673f627Fd09CC231bFDbC9eE191052BF3196F](https://testnet.bscscan.com/address/0x987673f627Fd09CC231bFDbC9eE191052BF3196F) |
| PositionManager | [0x634edEEC1D426D7a4beD6B207d86cA9DEAd8eE0E](https://testnet.bscscan.com/address/0x634edEEC1D426D7a4beD6B207d86cA9DEAd8eE0E) |
| Permit2 | [0xBAEa50AF2cE416cE26FE037085d4b281B763C19b](https://testnet.bscscan.com/address/0xBAEa50AF2cE416cE26FE037085d4b281B763C19b) |

## 2. Check, Preview, and Broadcast

```sh
make deploy-check RELEASE_CONFIG=deployment/chapel.local.yaml
make deploy-preview RELEASE_CONFIG=deployment/chapel.local.yaml
make deploy RELEASE_CONFIG=deployment/chapel.local.yaml
```

The first two commands are read-only and require no private key. For the last command, `COOK_DEPLOYER_PRIVATE_KEY` in `.env` must match `deployer` in the YAML, and the account needs the target chain's native gas token. Use a dedicated deployer account with consecutive nonces for Policy and Factory. The script estimates gas before each transaction, checks the chain and transaction details before and after signing, and waits for the configured number of confirmations. When switching to mainnet, use chain ID 56, mainnet RPC and configuration, and the corresponding signer. Repeat the read-only checks and preview before broadcasting.

After success, keep `deployment/97/deployment.json` or the file for the target chain ID. It contains PoolManager, PositionManager, Permit2, Policy, Factory, and Vault, along with receipts, deployment block hashes, contract runtime hashes, public settings, and `graphNetwork`. You can commit the public completion record. If the RPC times out, keep `policy.tx.json` and `factory.tx.json` in the same directory and rerun with the original configuration, code version, and private key. The script reconstructs the same signed transaction hash and checks for a receipt first. If deployment already completed, it verifies the existing record and exits. For a nonce conflict, revert, or reorg, check the transaction hash in the log first. Deleting the journal before rerunning can create new contracts.

The [public Stove registry](stove-gateways.json) records the existing gateway address, router, creation block, creation transaction, block hash, and runtime hash by chain ID. New completion records for chains 56 and 97 copy those six fields into `externalContracts.stoveGateway`. Reruns and builds using older records read the missing fields from the registry and preserve the original files on disk. A mismatch between the snapshot and registry fails the operation. Deployment still uses the original two nonces and journal `configHash`. The workflow references the gateway by address.

If a cold build fails to download Git submodules and the workspace already has a complete `lib/`, use the local dependency cache to build the same release image. The following settings apply to the current shell. The build rechecks the locked fingerprints of all four dependencies.

```sh
mkdir -p temp/release-libs
rsync -a --exclude=.git --include=.env.example --exclude='.env*' --exclude=.DS_Store lib/ temp/release-libs/
export COOK_VERIFIED_LIBS="$PWD/temp/release-libs"
export COMPOSE_FILE="compose.yaml:deployment/compose.verified.yaml"
make deploy-check RELEASE_CONFIG=deployment/chapel.local.yaml
```

If the host already has the dependencies, you can run the JavaScript entry point directly.

```sh
make build
node --env-file=.env script/v1-deploy.mjs --config deployment/chapel.local.yaml
node --env-file=.env script/v1-deploy.mjs --config deployment/chapel.local.yaml --broadcast
```

## 3. Build and Publish the Goldsky Subgraph from the Deployment Record

```sh
make subgraph-render
make subgraph-release-build
goldsky login
goldsky subgraph deploy cook-v1-chapel/1.0.0 --path deployment/97/subgraph
```

The render target selects the completion record using `COOK_CHAIN_ID` from `.env` and writes `subgraph/v1/subgraph.yaml` for inspection. The build target regenerates bindings and WASM for the selected chain in a separate container. The chain-specific output includes the compiled manifest, schema, ABI, and mappings. For mainnet, use `goldsky subgraph deploy cook-v1-bsc/1.0.0 --path deployment/56/subgraph`. Run Goldsky login and the final deploy command in your own project. For manual rendering with JavaScript, run `node subgraph/v1/render.mjs 97`. Keep the deployment record, subgraph name, and version aligned for each chain. [Goldsky deployment guide](https://docs.goldsky.com/subgraphs/deploying-subgraphs)

Choose a new Goldsky version for the release that includes Stove. It backfills from the existing gateway's creation block on each chain, starting at `130029577` on mainnet and `137170160` on testnet. Cook data sources retain their original start blocks from the deployment record. Other chains, including local chain 31337, generate only the Cook data sources. Once the Docker image is ready, the render and build containers can run offline. [Stove query examples](../subgraph/v1/README.md#stove-stock-token-minting-and-redemption)

## 4. Test USDT Multihop Swaps in Both Directions on BSC Testnet

This workflow requires chain ID 97 and a completed Cook testnet deployment. The test route uses two separate hookless **V4** pools. The buy follows `test USDT → stock → MEME` and the sell follows `MEME → stock → test USDT`. The workflow sends approval transactions separately before the swap.

1. Copy the configuration below, set `trader` to a dedicated test wallet, and set the matching `COOK_TEST_USER1_PRIVATE_KEY` in `.env`. Fund the wallet with tBNB and test USDT at the selected address. By default, the workflow uses the historical Chapel test USDT at `0x09671802Cc9Bbf6402f2e7a07b220Aa7b43D8c91`, which has 18 decimals. Distinguish tokens with the same symbol by address. The default cap for seeding the test LP is 0.35 per token and the buy spends 0.001. Fund the test wallet with at least **0.351 test USDT** plus gas for deployment and trading. `faucet(uint256)` worked on the local testnet fork. Public issuance follows the deployed contract's behavior.
2. For an existing project, enter its `stock`, `meme`, and the upstream pool's fee and tick spacing. Set `seedAtParity: false` to use only an existing active market. For an existing Router or Quoter, enter its address and trusted hash as shown in the example. The Router must support Universal Router 2.1.1 V4 commands and use the same PoolManager and Permit2. A new launch pool starts with MEME only, so the test buys first and then sells half the MEME actually received.
3. The default setup can provision missing infrastructure for a dedicated test. It deploys the V4 module configuration from the matching Router source and a pinned V4Quoter. If no stock token is configured, it deploys a mintable test stock token. It seeds the upstream test LP on the fixed PositionManager using a 1:1 initial price and range [-600,600], with the NFT owned by the test wallet. If no MEME is configured, it creates a test MEME through the newly deployed Cook Factory. The 1:1 initial price applies only to this test fixture. Use real pricing for actual stock tokens.

```sh
cp deployment/route-testnet.example.yaml deployment/route.local.yaml
# Run after configuring trader, assets, and spending limits.
make testnet-router-prepare
make testnet-route-setup
make testnet-route-quote
make testnet-route-trade
```

`prepare` downloads only the Universal Router creation bytecode from Sourcify and verifies its pinned Keccak-256 hash. Verification compared the bytecode with the creation transaction input for the official BSC Mainnet Router 2.1.1. Deployment re-encodes Chapel's Permit2, WBNB, PoolManager, and PositionManager, with the unused protocol module parameters set to zero. You can skip the download when providing a third-party Router address. The workflow can run before a testnet trading UI or public aggregator lists the new MEME. [Verified bytecode](https://sourcify.dev/server/v2/contract/56/0x8B844f885672f333Bc0042cB669255f93a4C1E6b?fields=creationBytecode) · [Original BSC creation transaction](https://bscscan.com/tx/0x95fbb29e567bcc5fce31638269a75c5536db5e3f1b931dfc4320e2413be6a21a)

Setup and trading spend gas on testnet. The quote command reads both directions at the same block. It reports the sell as unavailable while the new pool holds no stock tokens. After a successful buy, the trade command refreshes the sell quote, sets a positive final minimum output using the configured basis points, and applies a deadline. After each successful trade, it checks both pool IDs, hop direction and order, actual wallet input and output, and changes in the intermediate stock balance. The buy and sell are separate transactions, so a failed sell leaves the buy in effect. Keep the configuration snapshot and transaction records in `deployment/97/routes/demo/` and rerun with the same `ROUTE_FIXTURE` and `ROUTE_ROUND`. Use a new `ROUTE_ROUND=round-2` only to execute a new buy and sell. Final details are in `deployment/97/routes/demo/round-1/result.json`. The separate test LP and mintable stock token are for Chapel only.

### Local Verification

On 2026-11-20, an isolated Anvil fork at BSC Testnet block `143847578` verified deployment, upstream pool setup, and two-hop swaps in both directions using the existing PoolManager, PositionManager, Permit2, and test USDT above. The buy spent 0.001 test USDT and received 988.664053810212085937 test MEME. Selling half returned 0.000487149951243210 test USDT. Each receipt contained two native Swap events in the expected order. Reruns reused the original transactions. The original buy receipt also remained reusable after a simulated sell quote expiration. A custom chain with ID 31337 was deployed using explicit dependencies. Goldsky packages for chains 97 and 31337 were checked for address strings, each start block, WASM, schema, ABI, and the dynamic data source network. Read-only dependency checks ran on public chains 56 and 97.
