#!/usr/bin/env bash
set -euo pipefail

COOK_ABI_TMP="$(mktemp -d "${TMPDIR:-/tmp}/cook-abi-check.XXXXXX")"
trap 'rm -rf "${COOK_ABI_TMP}"' EXIT

./tools/export-abis.sh "${COOK_ABI_TMP}"
for COOK_ABI_NAME in ICookFactory ICookCore ICookToken; do
    diff -u "abi/${COOK_ABI_NAME}.json" "${COOK_ABI_TMP}/abi/${COOK_ABI_NAME}.json"
done
for COOK_ABI_NAME in CookFactory CookCore CookToken CookAssetRegistry ERC20; do
    diff -u "subgraph/abis/${COOK_ABI_NAME}.json" "${COOK_ABI_TMP}/subgraph/abis/${COOK_ABI_NAME}.json"
done
for COOK_ABI_NAME in CookFactory CookCore CookToken CookAssetRegistry CookSwapExecutor ERC20 PositionManager Permit2 StateView; do
    diff -u "TO-MM/abi/${COOK_ABI_NAME}.json" "${COOK_ABI_TMP}/TO-MM/abi/${COOK_ABI_NAME}.json"
done
