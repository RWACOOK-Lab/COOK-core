# COOK integration ABIs

The three JSON files here are generated from the current public integration interfaces. They exclude PoolManager Hook callbacks, Token/Core accounting callbacks and the Core-only swap executor.

```bash
make abi
make abi-check
```

The same exporter also refreshes the full implementation ABIs needed by Subgraph and TO-MM, plus their standard third-party interfaces. All copies are checked against current compiler artifacts; there are no compatibility aliases.

Factory exposes independent global `issuanceFeeRecipient` and `tradeFeeRecipient` addresses, their setters, `nativeIssuanceFeesAccrued`, and `claimIssuanceFees`. Core exposes `claimPlatformTradeFees(token)` and reads its recipient from Factory. Each current recipient can transfer its own role, including all unclaimed and future fees. Creator, Dev and Holder rules are unchanged.

These are source integration ABIs. Public network addresses and bytecode verification belong to an actual deployment report, not to the ABI exports.
