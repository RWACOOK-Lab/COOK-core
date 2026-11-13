#!/usr/bin/env bash
set -euo pipefail

COOK_ABI_ROOT="${1:-.}"
COOK_EXPORT_TMP="$(mktemp -d "${TMPDIR:-/tmp}/cook-abi-export.XXXXXX")"
trap 'rm -rf "${COOK_EXPORT_TMP}"' EXIT
mkdir -p "${COOK_ABI_ROOT}/abi" "${COOK_ABI_ROOT}/subgraph/abis"

export_abi() {
    forge inspect "$1" abi --json > "${COOK_EXPORT_TMP}/artifact.json"
    cp "${COOK_EXPORT_TMP}/artifact.json" "$2"
}

for COOK_ABI_NAME in ICookFactory ICookCore ICookToken; do
    export_abi "src/interfaces/${COOK_ABI_NAME}.sol:${COOK_ABI_NAME}" \
        "${COOK_ABI_ROOT}/abi/${COOK_ABI_NAME}.json"
done
export_abi src/interfaces/IStoveRouter.sol:IStoveRouter \
    "${COOK_ABI_ROOT}/abi/IStoveRouter.json"
export_abi src/CookStoveGateway.sol:CookStoveGateway \
    "${COOK_ABI_ROOT}/abi/CookStoveGateway.json"
export_abi src/CookQuickTradeRouter.sol:CookQuickTradeRouter \
    "${COOK_ABI_ROOT}/abi/CookQuickTradeRouter.json"
cp "${COOK_ABI_ROOT}/abi/CookQuickTradeRouter.json" "${COOK_ABI_ROOT}/subgraph/abis/CookQuickTradeRouter.json"

for COOK_ABI_NAME in CookFactory CookCore CookToken CookAssetRegistry CookStoveGateway; do
    export_abi "src/${COOK_ABI_NAME}.sol:${COOK_ABI_NAME}" \
        "${COOK_ABI_ROOT}/subgraph/abis/${COOK_ABI_NAME}.json"
done
export_abi lib/v4-core/lib/openzeppelin-contracts/contracts/token/ERC20/extensions/IERC20Metadata.sol:IERC20Metadata \
    "${COOK_ABI_ROOT}/subgraph/abis/ERC20.json"
