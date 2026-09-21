# COOK V1 integration ABIs

The JSON files in this directory are generated from the three public integration interfaces, not from the implementation contracts. This intentionally excludes PoolManager Hook callbacks, Token/Core accounting callbacks and the Core-only swap executor.

Regenerate them after any interface change:

```bash
make abi
git diff --exit-code -- abi
```

These are the current P1 integration ABIs. P2/R02 will freeze the audited release ABIs together with deployment addresses, bytecode hashes and reproduction instructions.
