#!/usr/bin/env bash
set -euo pipefail

COOK_REPOSITORY_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${COOK_REPOSITORY_ROOT}"

if [[ ! -f .env ]]; then
    echo "Missing .env." >&2
    exit 1
fi

set -a
# shellcheck disable=SC1091
source .env
set +a

: "${SEPOLIA_RPC_URL:?SEPOLIA_RPC_URL must be configured in .env}"
: "${SEPOLIA_DEPLOYER_PRIVATE_KEY:?SEPOLIA_DEPLOYER_PRIVATE_KEY must be configured in .env}"

./tools/check-toolchain.sh

COOK_CORE_FORK_PORT="${COOK_CORE_FORK_PORT:-8547}"
COOK_FORK_RPC_URL="http://127.0.0.1:${COOK_CORE_FORK_PORT}"
COOK_CORE_FORK_RUN_ID="$(date -u +%Y%m%dT%H%M%SZ)-$$"
COOK_CORE_FORK_RUN_DIR="${COOK_REPOSITORY_ROOT}/deployments/core-fork-tests/${COOK_CORE_FORK_RUN_ID}"
COOK_FORK_BLOCK="$(cast block-number --rpc-url "${SEPOLIA_RPC_URL}")"

export NO_PROXY="127.0.0.1,localhost${NO_PROXY:+,${NO_PROXY}}"
export no_proxy="127.0.0.1,localhost${no_proxy:+,${no_proxy}}"

if cast chain-id --rpc-url "${COOK_FORK_RPC_URL}" >/dev/null 2>&1; then
    echo "Refusing to reuse an existing JSON-RPC service on ${COOK_FORK_RPC_URL}." >&2
    exit 1
fi

mkdir -p "${COOK_CORE_FORK_RUN_DIR}"
chmod 700 "${COOK_CORE_FORK_RUN_DIR}"

export COOK_FORK_RPC_URL COOK_CORE_FORK_RUN_DIR
export COOK_DEPLOYER_PRIVATE_KEY="${SEPOLIA_DEPLOYER_PRIVATE_KEY}"

cleanup() {
    if [[ -n "${COOK_CORE_FORK_PID:-}" ]]; then
        kill "${COOK_CORE_FORK_PID}" 2>/dev/null || true
        wait "${COOK_CORE_FORK_PID}" 2>/dev/null || true
    fi
}
trap cleanup EXIT

anvil \
    --silent \
    --fork-url "${SEPOLIA_RPC_URL}" \
    --fork-block-number "${COOK_FORK_BLOCK}" \
    --chain-id 11155111 \
    --hardfork cancun \
    --accounts 0 \
    --port "${COOK_CORE_FORK_PORT}" \
    >"${COOK_CORE_FORK_RUN_DIR}/anvil.log" 2>&1 &
COOK_CORE_FORK_PID=$!

for _ in {1..100}; do
    if cast chain-id --rpc-url "${COOK_FORK_RPC_URL}" >/dev/null 2>&1; then
        break
    fi
    sleep 0.1
done

if [[ "$(cast chain-id --rpc-url "${COOK_FORK_RPC_URL}")" != "11155111" ]]; then
    echo "Local fork returned the wrong chain ID." >&2
    exit 1
fi

forge build --skip test >"${COOK_CORE_FORK_RUN_DIR}/build.log" 2>&1
node script/test-deploy-core-sepolia-fork.mjs \
    2>&1 | tee "${COOK_CORE_FORK_RUN_DIR}/deployment.log"

echo "Core deployment fork evidence: ${COOK_CORE_FORK_RUN_DIR}"
