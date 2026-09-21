#!/usr/bin/env bash
set -euo pipefail

COOK_EXPECTED_FOUNDRY_VERSION="1.8.3"
COOK_FORGE_VERSION="$(forge --version | sed -n '1s/^forge Version: //p')"

case "${COOK_FORGE_VERSION}" in
    "${COOK_EXPECTED_FOUNDRY_VERSION}"|"${COOK_EXPECTED_FOUNDRY_VERSION}"-*|"${COOK_EXPECTED_FOUNDRY_VERSION}"+*)
        ;;
    *)
        echo "Expected Foundry ${COOK_EXPECTED_FOUNDRY_VERSION}, got ${COOK_FORGE_VERSION:-unknown}." >&2
        exit 1
        ;;
esac
