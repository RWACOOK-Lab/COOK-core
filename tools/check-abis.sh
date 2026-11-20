#!/usr/bin/env bash
set -euo pipefail

COOK_ABI_TMP="$(mktemp -d "${TMPDIR:-/tmp}/cook-abi-check.XXXXXX")"
trap 'rm -rf "${COOK_ABI_TMP}"' EXIT

./tools/export-abis.sh "${COOK_ABI_TMP}"
diff -u -x README.md "${COOK_ABI_TMP}/abi" abi
