#!/usr/bin/env bash
set -euo pipefail

COOK_ANVIL_PORT="${COOK_ANVIL_PORT:-8545}"
COOK_ANVIL_URL="http://127.0.0.1:${COOK_ANVIL_PORT}"
COOK_ANVIL_TEST_KEY="0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
export COOK_ANVIL_URL COOK_ANVIL_TEST_KEY

# Local JSON-RPC must bypass developer-machine HTTP proxies.
export NO_PROXY="127.0.0.1,localhost${NO_PROXY:+,${NO_PROXY}}"
export no_proxy="127.0.0.1,localhost${no_proxy:+,${no_proxy}}"

if cast chain-id --rpc-url "${COOK_ANVIL_URL}" >/dev/null 2>&1; then
    echo "Refusing to reuse an existing JSON-RPC service on ${COOK_ANVIL_URL}." >&2
    exit 1
fi

anvil --silent --hardfork cancun --port "${COOK_ANVIL_PORT}" &
COOK_ANVIL_PID=$!
trap 'kill "${COOK_ANVIL_PID}" 2>/dev/null || true' EXIT

for _ in {1..50}; do
    if cast chain-id --rpc-url "${COOK_ANVIL_URL}" >/dev/null 2>&1; then
        break
    fi
    sleep 0.1
done

test "$(cast chain-id --rpc-url "${COOK_ANVIL_URL}")" = "31337"
forge build -q
node tools/deploy-cook-anvil-smoke.mjs
