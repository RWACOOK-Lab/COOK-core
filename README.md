# Cook.fun V1

Cook.fun V1 launches MEME tokens with one or two hookless pools on the official Uniswap V4 deployment on BSC. A fixed vault holds the original launch position NFTs and tracks cumulative allocations of fees actually received by pool and currency. Regular swaps use the official Universal Router 2.1.1. Dividends, compounding, and buybacks settle separately.

- [Product requirements](docs/Cook_fun_PRD_v1.0_2026-11-20.md) · [Implementation progress and local commits](docs/Cook_fun_V1_implementation_progress.md)
- [ABI](abi/) · [V1 indexing and GraphQL](subgraph/v1/)
- [Deploy to BSC testnet, mainnet, or other chains, generate a Goldsky subgraph, and run testnet multihop swaps to and from USDT](deployment/README.md)
- [Standalone Stove gateway for minting and redeeming stock tokens, contract addresses, and usage](src/stove/README.md)

## Local Setup

Copy `.env.example` to `.env` if you do not already have one. Set `BSC_RPC_URL` to an endpoint that can read the pinned BSC block and set `COOK_TEST_USER{1,2,3}_PRIVATE_KEY` for the three local test wallets. The remaining candidate test values are in `config.yaml`.

```sh
make up
```

Compose builds the tools image and waits for Anvil, PostgreSQL, offline IPFS, and Graph Node to be ready. The default host ports are 18545 for Anvil and 18000 for GraphQL, both bound to 127.0.0.1. The local chain ID is 31337. The fork uses BSC (chain ID 56) at block 134631242. Graph Node starts indexing at the block where the V1 Factory was deployed for the current run.

`make down` stops and removes the containers and network while preserving all three data volumes. The next `make up` loads the same chain and index. `make delete` removes the current Compose project's Anvil, PostgreSQL, and IPFS data. To start a fresh acceptance test instance, use a separate `COMPOSE_PROJECT_NAME` and a separate set of ports.

## Verification

```sh
make fork-test
```

`make fork-test` builds and runs in Docker. It requires the current Compose project's Anvil instance to be at the initial fork block. Before signing, it checks the loopback RPC endpoint, local chain ID, source block, and official deployments. It generates bindings from the manifest used for the run, deploys the local subgraph through offline IPFS, reconciles results at the same block, restarts Graph Node, and replays a short fork. Each run creates a `temp/cook-v1-run-*/` directory. After checking transaction receipts for both successful and expected-failure cases, the four-way reconciliation, and the replay artifacts, it writes `verification.json` with SHA-256 hashes of the files.

- To run acceptance tests in stages, start with `make fork-test FORK_MODE=routes`. Note the run directory printed in the output, then run `make fork-test FORK_MODE=resume RUN_DIR=temp/cook-v1-run-…` in the same Compose project.
- Once the on-chain stage writes `result.json` with `scope=onchain`, a failed indexing check can be retried with `make fork-test FORK_MODE=retry RUN_DIR=temp/cook-v1-run-…`. To repeat reconciliation at the same block in read-only mode, use `make reconcile RUN_DIR=temp/cook-v1-run-…`.
- To test the candidate P09 batch limit, run `make fork-test FORK_MODE=p09` with a fresh Compose project and RPC port. This mode deploys its own contracts, prepares nine launch pools with accrued fees, and archives receipts and per-token reconciliation for a successful eight-pool batch, a rejected nine-pool batch, and a separate payout for the ninth pool.
- `make ci` uses Docker, Compose, and Make to run Solidity, ABI, Node.js, and subgraph mapping checks. The container tests run with networking disabled and without private configuration or application credentials. To run the mapping checks on their own, use `make subgraph-check`.
- To verify a previous acceptance run, use the tools and ABI exported from the corresponding commit. See the [ABI documentation](abi/README.md) for historical versions.

### Recovering from Interrupted Maintenance

`resume` requires the chain head to match the `routes` checkpoint and the run directory to have no prior maintenance attempt. The workflow creates `maintenance-start.json` before the first signer rotation transaction. If a rotation or later maintenance transaction has already been mined, `resume` returns `MAINTENANCE_MAY_BE_PARTIAL` and reports the checkpoint, the node's chain head, the last confirmed receipt in the log, and any transactions mined near the head that it can retrieve. It also rejects a mismatch in the source block, official deployments, or archived checkpoint. Errors are appended to `resume-errors.jsonl`.

Keep the project's data volumes and the entire run directory. Review the `routes` checkpoint and the last recorded receipt first, then use the original project's local Anvil node to verify the transactions and blocks reported in the error.

```sh
jq '{blockNumber,blockHash,receipts}' "$RUN_DIR/routes-result.json"
tail -n 1 "$RUN_DIR/receipts.jsonl" | jq '{kind,txHash,blockNumber,blockHash,status}'
cast rpc --rpc-url "http://127.0.0.1:${OLD_RPC_PORT}" eth_getBlockByNumber latest false
# If the error or receipt log includes a transaction hash, call eth_getTransactionReceipt <txHash> on the local node.
```

For an interrupted run with `scope=routes`, rerun the full acceptance suite in an isolated instance. Use an unused project name and ports, and reuse the local test credentials.

```sh
COMPOSE_PROJECT_NAME=cook-v1-recovery-02 \
COOK_V1_RPC_PORT=39555 COOK_V1_GRAPH_PORT=39100 \
COOK_V1_GRAPH_ADMIN_PORT=39120 COOK_V1_GRAPH_STATUS_PORT=39130 \
COOK_V1_IPFS_PORT=39101 make fork-test
```

The command creates a new evidence directory. Keep the original instance for investigation and preserve its volumes, receipt log, and checkpoint together. Maintenance transactions may already have been mined even if the archived run still shows `routes`. In that case, leave the original instance as is and rerun in a fresh instance.

## V1 Deployment Dry Run

After starting the local fork, run `make deploy-plan DEPLOY_CONFIG=/path/to/config.yaml`. Set each public parameter explicitly in the deployment YAML.

| Field | Value |
| --- | --- |
| `chainId`, `deployer` | BSC mainnet chain ID `56` and the planned deployer account |
| `poolManager`, `positionManager` | Official contract addresses pinned in `config.yaml` |
| `issuanceRecipient`, `tradeRecipient` | Initial recipients for issuance fees and trading fees |
| `quoteManager`, `quoteSigner` | Quote manager and quote signer addresses |
| `nativeIssuanceFee`, `maxHarvestBatch` | Confirmed fee as an integer in wei and the maintenance batch limit. Set the fee explicitly to `"0"` for free issuance. |
| `template` | `tickSpacing`, `widthTicks`, `minStartTick`, `maxStartTick`, `maxPriceDeviationBps`, `minInventory`, `minLiquidity`, `maxDust` |

Quote large integers to preserve precision. Use `nativeIssuanceFee` for the fee. The deprecated `issuanceFee` key triggers a validation error. The dry run simulates creation of the Policy, Factory, and Vault contracts in a single read-only `eth_call` at the pinned fork block. It verifies the Factory's actual immutable fee and reports addresses, byte counts, and hashes. The predicted addresses use the deployer nonce at the pinned block. The release owner confirms the actual deployment order and nonce. Once the responsible parties have finalized the production parameters, specify them in a separate deployment YAML. The `candidate` section in `config.yaml` is reserved for local acceptance testing.

`node script/v1-calibrate.mjs temp/cook-v1-run-…` scans the launch templates at the reconciled block on the same fork and saves `calibration.json`. The configured FDV, tick range, dust, permit, and maintenance parameters are test candidates. The [implementation progress log](docs/Cook_fun_V1_implementation_progress.md) records the production handoff for market data, permit issuance, keepers, the frontend, and route discovery on the Uniswap website.
