# Cook.fun V1 ABI

The frontend, backend, and indexer share `CookV1Factory.json`, `CookV1Token.json`, `CookV1Vault.json`, and `CookV1Policy.json`. The [V1 product requirements](../docs/Cook_fun_PRD_v1.0_2026-11-20.md) cover launch parameters, price encoding, permits, and accounting rules.

```sh
make abi
make abi-check
```

The [official PoolManager ABI](../subgraph/abis/PoolManager.json) is also checked in.

The standalone Stove gateway for minting and redeeming stock tokens uses [CookStoveGateway.json](CookStoveGateway.json) and [IStoveRouter.json](IStoveRouter.json). `make abi` exports both files. [Gateway addresses and usage](../src/stove/README.md)

`LaunchCreated` with the `stocks` field has a new event topic. Use it for deployments and indexes that use the new Factory ABI. To retrieve the original ABI for V1 deployments before the cleanup, run `git show ec908aec84c4044ae44996b51d1085e64b5906c6:abi/CookV1Factory.json`. The matching manifest is `subgraph/v1/subgraph.template.yaml` at the same commit.

The previous round's `make reconcile` used the verifier and index from that commit. The current verifier requires the current round's revert scenario list, receipt format, and event bindings. Keep the older run directories and use `git archive ec908aec84c4044ae44996b51d1085e64b5906c6` to export the matching tools for verification.
