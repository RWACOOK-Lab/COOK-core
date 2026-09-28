# COOK V1 integration ABIs

The JSON files in this directory are generated from the three public integration interfaces, not from the implementation contracts. This intentionally excludes PoolManager Hook callbacks, Token/Core accounting callbacks and the Core-only swap executor.

Regenerate them after any interface change:

```bash
make abi
git diff --exit-code -- abi
```

These are the current D08 integration ABIs, including the fixed Creator beneficiary and paired/MEME income claim functions. Release ABIs will be frozen with audited bytecode, deployment addresses, hashes, and reproduction instructions.
