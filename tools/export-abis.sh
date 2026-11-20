#!/usr/bin/env bash
set -euo pipefail

COOK_ABI_ROOT="${1:-.}"
mkdir -p "${COOK_ABI_ROOT}/abi"

for COOK_ABI_NAME in CookV1Factory CookV1Token CookV1Vault CookV1Policy; do
    forge inspect "src/v1/${COOK_ABI_NAME}.sol:${COOK_ABI_NAME}" abi --json \
        > "${COOK_ABI_ROOT}/abi/${COOK_ABI_NAME}.json"
done

for STOVE_ABI_NAME in CookStoveGateway IStoveRouter; do
    forge inspect "src/stove/${STOVE_ABI_NAME}.sol:${STOVE_ABI_NAME}" abi --json \
        > "${COOK_ABI_ROOT}/abi/${STOVE_ABI_NAME}.json"
done
