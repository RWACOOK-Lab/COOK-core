#!/usr/bin/env bash
set -euo pipefail

COOK_REPOSITORY_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${COOK_REPOSITORY_ROOT}"
COOK_ENV_FILE="${COOK_ENV_FILE:-.env}"

if [[ ! -f "${COOK_ENV_FILE}" ]]; then
    echo "Missing ${COOK_ENV_FILE} with SEPOLIA_RPC_URL." >&2
    exit 1
fi

set -a
# shellcheck disable=SC1091
source "${COOK_ENV_FILE}"
set +a
: "${SEPOLIA_RPC_URL:?SEPOLIA_RPC_URL must be configured in .env}"

forge test --match-path test/integration/CookFullLifecycle.t.sol -vv
