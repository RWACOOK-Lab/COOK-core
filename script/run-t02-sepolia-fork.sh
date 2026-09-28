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

T02_ANVIL_PORT="${T02_ANVIL_PORT:-8546}"
T02_LOCAL_RPC_URL="http://127.0.0.1:${T02_ANVIL_PORT}"
T02_RUN_ID="$(date -u +%Y%m%dT%H%M%SZ)-$$"
T02_RUN_RELATIVE="deployments/t02-sepolia-fork/${T02_RUN_ID}"
T02_RUN_DIR="${COOK_REPOSITORY_ROOT}/${T02_RUN_RELATIVE}"
T02_DEPLOYMENT_OUTPUT="${T02_RUN_RELATIVE}/deployment-manifest.json"
T02_FORK_BLOCK="${T02_FORK_BLOCK:-$(cast block-number --rpc-url "${SEPOLIA_RPC_URL}")}"
T02_DEPLOYER_ADDRESS="$(cast wallet address --private-key "${SEPOLIA_DEPLOYER_PRIVATE_KEY}")"
T02_REMOTE_BALANCE="$(cast balance "${T02_DEPLOYER_ADDRESS}" --rpc-url "${SEPOLIA_RPC_URL}")"
T02_MIN_DEPLOYER_BALANCE_WEI="${T02_MIN_DEPLOYER_BALANCE_WEI:-100000000000000000}"

if (( T02_REMOTE_BALANCE < T02_MIN_DEPLOYER_BALANCE_WEI )); then
    echo "Deployer ${T02_DEPLOYER_ADDRESS} needs at least ${T02_MIN_DEPLOYER_BALANCE_WEI} wei on the fork; current wei: ${T02_REMOTE_BALANCE}." >&2
    exit 1
fi

if cast chain-id --rpc-url "${T02_LOCAL_RPC_URL}" >/dev/null 2>&1; then
    echo "Refusing to reuse an existing JSON-RPC service on ${T02_LOCAL_RPC_URL}." >&2
    exit 1
fi

mkdir -p "${T02_RUN_DIR}"
chmod 700 "${T02_RUN_DIR}"

export NO_PROXY="127.0.0.1,localhost${NO_PROXY:+,${NO_PROXY}}"
export no_proxy="127.0.0.1,localhost${no_proxy:+,${no_proxy}}"
export T02_LOCAL_RPC_URL T02_RUN_DIR T02_DEPLOYMENT_OUTPUT T02_FORK_BLOCK

cleanup() {
    if [[ -n "${T02_ANVIL_PID:-}" ]]; then
        kill "${T02_ANVIL_PID}" 2>/dev/null || true
        wait "${T02_ANVIL_PID}" 2>/dev/null || true
    fi
}
trap cleanup EXIT

echo "T02 run directory: ${T02_RUN_DIR}"
echo "Sepolia fork block: ${T02_FORK_BLOCK}"
echo "Deployer: ${T02_DEPLOYER_ADDRESS}"
echo "Deployer fork balance (wei): ${T02_REMOTE_BALANCE}"
echo "Starting isolated Anvil fork on ${T02_LOCAL_RPC_URL}"

anvil \
    --silent \
    --fork-url "${SEPOLIA_RPC_URL}" \
    --fork-block-number "${T02_FORK_BLOCK}" \
    --chain-id 11155111 \
    --hardfork cancun \
    --accounts 0 \
    --balance 0 \
    --port "${T02_ANVIL_PORT}" \
    >"${T02_RUN_DIR}/anvil.log" 2>&1 &
T02_ANVIL_PID=$!

for _ in {1..100}; do
    if cast chain-id --rpc-url "${T02_LOCAL_RPC_URL}" >/dev/null 2>&1; then
        break
    fi
    sleep 0.1
done

if [[ "$(cast chain-id --rpc-url "${T02_LOCAL_RPC_URL}")" != "11155111" ]]; then
    echo "Local fork returned the wrong chain ID." >&2
    exit 1
fi

echo "Building with Foundry; full compiler output: ${T02_RUN_DIR}/build.log"
if ! forge build --skip test >"${T02_RUN_DIR}/build.log" 2>&1; then
    cat "${T02_RUN_DIR}/build.log"
    exit 1
fi

set +e
node script/t02-sepolia-fork-lifecycle.mjs 2>&1 | tee "${T02_RUN_DIR}/lifecycle.log"
T02_EXIT_CODE=${PIPESTATUS[0]}
set -e

if [[ -f "${T02_RUN_DIR}/evidence.json" ]]; then
    jq '.result' "${T02_RUN_DIR}/evidence.json"
fi

echo "Full log: ${T02_RUN_DIR}/lifecycle.log"
echo "Structured evidence: ${T02_RUN_DIR}/evidence.json"
echo "Deployment manifest: ${T02_RUN_DIR}/deployment-manifest.json"
echo "Anvil log: ${T02_RUN_DIR}/anvil.log"

exit "${T02_EXIT_CODE}"
