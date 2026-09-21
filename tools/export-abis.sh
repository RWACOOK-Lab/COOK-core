#!/usr/bin/env bash
set -euo pipefail

COOK_ABI_DIR="${1:-abi}"
mkdir -p "${COOK_ABI_DIR}"

forge inspect src/interfaces/ICookFactory.sol:ICookFactory abi --json \
    > "${COOK_ABI_DIR}/ICookFactory.json"
forge inspect src/interfaces/ICookCore.sol:ICookCore abi --json \
    > "${COOK_ABI_DIR}/ICookCore.json"
forge inspect src/interfaces/ICookToken.sol:ICookToken abi --json \
    > "${COOK_ABI_DIR}/ICookToken.json"
