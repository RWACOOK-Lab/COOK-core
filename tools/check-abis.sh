#!/usr/bin/env bash
set -euo pipefail

COOK_ABI_TMP="$(mktemp -d "${TMPDIR:-/tmp}/cook-abi-check.XXXXXX")"
trap 'rm -rf "${COOK_ABI_TMP}"' EXIT

./tools/export-abis.sh "${COOK_ABI_TMP}"
for COOK_ABI_NAME in ICookFactory ICookCore ICookToken; do
    diff -u "abi/${COOK_ABI_NAME}.json" "${COOK_ABI_TMP}/${COOK_ABI_NAME}.json"
done
