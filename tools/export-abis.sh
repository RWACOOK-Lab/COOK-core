#!/usr/bin/env bash
set -euo pipefail

COOK_ABI_ROOT="${1:-.}"
COOK_EXPORT_TMP="$(mktemp -d "${TMPDIR:-/tmp}/cook-abi-export.XXXXXX")"
trap 'rm -rf "${COOK_EXPORT_TMP}"' EXIT
mkdir -p "${COOK_ABI_ROOT}/abi" "${COOK_ABI_ROOT}/subgraph/abis" "${COOK_ABI_ROOT}/TO-MM/abi"

export_abi() {
    forge inspect "$1" abi --json > "${COOK_EXPORT_TMP}/artifact.json"
    cp "${COOK_EXPORT_TMP}/artifact.json" "$2"
}

for COOK_ABI_NAME in ICookFactory ICookCore ICookToken; do
    export_abi "src/interfaces/${COOK_ABI_NAME}.sol:${COOK_ABI_NAME}" \
        "${COOK_ABI_ROOT}/abi/${COOK_ABI_NAME}.json"
done

for COOK_ABI_NAME in CookFactory CookCore CookToken CookAssetRegistry CookSwapExecutor; do
    export_abi "src/${COOK_ABI_NAME}.sol:${COOK_ABI_NAME}" \
        "${COOK_ABI_ROOT}/TO-MM/abi/${COOK_ABI_NAME}.json"
    if [[ "${COOK_ABI_NAME}" != CookSwapExecutor ]]; then
        cp "${COOK_ABI_ROOT}/TO-MM/abi/${COOK_ABI_NAME}.json" "${COOK_ABI_ROOT}/subgraph/abis/${COOK_ABI_NAME}.json"
    fi
done
export_abi lib/v4-core/lib/openzeppelin-contracts/contracts/token/ERC20/extensions/IERC20Metadata.sol:IERC20Metadata \
    "${COOK_ABI_ROOT}/subgraph/abis/ERC20.json"
cp "${COOK_ABI_ROOT}/subgraph/abis/ERC20.json" "${COOK_ABI_ROOT}/TO-MM/abi/ERC20.json"
export_abi lib/v4-periphery/src/PositionManager.sol:PositionManager \
    "${COOK_ABI_ROOT}/TO-MM/abi/PositionManager.json"
export_abi lib/v4-periphery/lib/permit2/src/interfaces/IPermit2.sol:IPermit2 \
    "${COOK_ABI_ROOT}/TO-MM/abi/Permit2.json"
export_abi lib/v4-periphery/src/interfaces/IStateView.sol:IStateView \
    "${COOK_ABI_ROOT}/TO-MM/abi/StateView.json"
