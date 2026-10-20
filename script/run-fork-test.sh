#!/usr/bin/env bash
set -euo pipefail
umask 077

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
: "${STOVE_API_KEY:?STOVE_API_KEY must be configured in .env}"
: "${STOVE_API_SECRET:?STOVE_API_SECRET must be configured in .env}"
: "${STOVE_TOKENS_API_URL:?STOVE_TOKENS_API_URL must be configured in .env}"

./tools/check-toolchain.sh

T02_ANVIL_PORT="${T02_ANVIL_PORT:-8557}"
if [[ ! "${T02_ANVIL_PORT}" =~ ^[0-9]{1,5}$ ]] || (( 10#${T02_ANVIL_PORT} < 1 || 10#${T02_ANVIL_PORT} > 65535 )); then
    echo "T02_ANVIL_PORT must be a port between 1 and 65535." >&2
    exit 1
fi
T02_LOCAL_RPC_URL="http://127.0.0.1:${T02_ANVIL_PORT}"
T02_RUN_ID="$(date -u +%Y%m%dT%H%M%SZ)-$$"
T02_RUN_RELATIVE="deployments/fork-test/${T02_RUN_ID}"
T02_RUN_DIR="${COOK_REPOSITORY_ROOT}/${T02_RUN_RELATIVE}"
T02_DEPLOYMENT_OUTPUT="${T02_RUN_RELATIVE}/deployment-manifest.json"
T02_DEPLOY_CONFIG="${T02_DEPLOY_CONFIG:-${DEPLOY_CONFIG:-deploy/config.yaml}}"

export NO_PROXY="127.0.0.1,localhost${NO_PROXY:+,${NO_PROXY}}"
export no_proxy="127.0.0.1,localhost${no_proxy:+,${no_proxy}}"
export T02_ANVIL_PORT T02_LOCAL_RPC_URL T02_RUN_DIR T02_DEPLOYMENT_OUTPUT
export T02_DEPLOY_CONFIG

# Read only environment variable names here; their secret values stay in the shell.
T02_CONFIG_ENV_NAMES="$(node --input-type=module <<'JS'
import { loadForkTestConfig } from "./tools/fork-test-config.mjs";
import { deploymentErrorSummary } from "./tools/deployment-error.mjs";
try {
    const { raw, upstreamRpcUrlEnv } = await loadForkTestConfig(process.env.T02_DEPLOY_CONFIG);
    console.log(`${upstreamRpcUrlEnv} ${raw.deployerPrivateKeyEnv}`);
} catch (error) {
    console.error(`Invalid fork-test configuration: ${deploymentErrorSummary(error).message}`);
    process.exitCode = 1;
}
JS
)"
read -r T02_UPSTREAM_RPC_ENV T02_DEPLOYER_PRIVATE_KEY_ENV <<< "${T02_CONFIG_ENV_NAMES}"
T02_UPSTREAM_RPC_URL="${!T02_UPSTREAM_RPC_ENV}"
export T02_UPSTREAM_RPC_ENV T02_UPSTREAM_RPC_URL T02_DEPLOYER_PRIVATE_KEY_ENV

# Reject any occupied listener, including a non-JSON-RPC service.
node --input-type=module <<'JS'
import net from "node:net";
const server = net.createServer();
server.once("error", () => {
    console.error("Fork-test local port is already in use; refusing to reuse an existing service.");
    process.exitCode = 1;
});
server.listen(Number(process.env.T02_ANVIL_PORT), "127.0.0.1", () => server.close());
JS

# The upstream endpoint is used only to read chain state and initialize the fork.
# Never echo it: hosted RPC URLs may contain credentials.
T02_FORK_BLOCK="$(node --input-type=module <<'JS'
import { createRpcProvider } from "./tools/rpc-provider.mjs";
import { loadForkTestConfig, verifyForkRpcHistory } from "./tools/fork-test-config.mjs";
const { deployConfig } = await loadForkTestConfig(process.env.T02_DEPLOY_CONFIG);
const provider = createRpcProvider({
    rpcUrl: process.env.T02_UPSTREAM_RPC_URL,
    rpcUrlEnv: process.env.T02_UPSTREAM_RPC_ENV,
    rpcTimeoutMs: deployConfig.rpcTimeoutMs
}, { cacheTimeout: -1 });
try {
    const chainId = BigInt(await provider.send("eth_chainId", []));
    if (chainId !== 97n) throw new Error("wrong-chain");
    const latestBlock = BigInt(await provider.send("eth_blockNumber", []));
    await verifyForkRpcHistory(provider, deployConfig.stoveGateway.initialAssetToken, latestBlock);
    console.log(latestBlock.toString());
} catch (error) {
    console.error(error.message === "wrong-chain"
        ? "The configured upstream RPC must return chain ID 97."
        : error.message.startsWith("Fork RPC cannot read historical state;") ? error.message
            : "Unable to read BSC Testnet chain state; check the configured upstream RPC and proxy settings.");
    process.exitCode = 1;
} finally {
    await provider.destroy();
}
JS
)"
export T02_FORK_BLOCK

mkdir -p "${T02_RUN_DIR}"
node --input-type=module <<'JS'
import { copyFile } from "node:fs/promises";
import path from "node:path";
import { loadForkTestConfig } from "./tools/fork-test-config.mjs";
const { uniswapDeploymentPath } = await loadForkTestConfig(process.env.T02_DEPLOY_CONFIG);
await copyFile(uniswapDeploymentPath, path.join(process.env.T02_RUN_DIR, "uniswap-v4.json"));
JS
cleanup() {
    if [[ -n "${T02_ANVIL_PID:-}" ]]; then
        kill "${T02_ANVIL_PID}" 2>/dev/null || true
        wait "${T02_ANVIL_PID}" 2>/dev/null || true
    fi
}
trap cleanup EXIT

echo "Fork-test run directory: ${T02_RUN_DIR}"
echo "BSC Testnet fork block: ${T02_FORK_BLOCK}"
echo "Starting isolated Anvil fork on ${T02_LOCAL_RPC_URL}"
# --silent aliases --quiet; use only one and keep RPC calldata out of info traces.
RUST_LOG=error anvil \
    --quiet \
    --host 127.0.0.1 \
    --chain-id 97 \
    --hardfork cancun \
    --accounts 0 \
    --balance 0 \
    --port "${T02_ANVIL_PORT}" \
    >"${T02_RUN_DIR}/anvil.log" 2>&1 &
T02_ANVIL_PID=$!

T02_ANVIL_READY=0
for _ in {1..300}; do
    if ! kill -0 "${T02_ANVIL_PID}" 2>/dev/null; then
        echo "Anvil exited during startup; inspect ${T02_RUN_DIR}/anvil.log." >&2
        exit 1
    fi
    if [[ "$(cast chain-id --rpc-url "${T02_LOCAL_RPC_URL}" 2>/dev/null || true)" == "97" ]]; then
        T02_ANVIL_READY=1
        break
    fi
    sleep 0.1
done
if [[ "${T02_ANVIL_READY}" != "1" ]]; then
    echo "Local Anvil fork did not start with chain ID 97; inspect ${T02_RUN_DIR}/anvil.log." >&2
    exit 1
fi

# Pass the credential-bearing upstream URL in a local RPC body, never process argv.
node --input-type=module <<'JS'
import { createRpcProvider } from "./tools/rpc-provider.mjs";
import { deploymentErrorSummary } from "./tools/deployment-error.mjs";
const provider = createRpcProvider({
    rpcUrl: process.env.T02_LOCAL_RPC_URL,
    rpcUrlEnv: "T02_LOCAL_RPC_URL"
}, { cacheTimeout: -1 });
try {
    const blockNumber = Number(process.env.T02_FORK_BLOCK);
    await provider.send("anvil_reset", [{ forking: {
        jsonRpcUrl: process.env.T02_UPSTREAM_RPC_URL, blockNumber
    } }]);
    const metadata = await provider.send("anvil_metadata", []);
    if (Number(metadata.chainId) !== 97 || Number(metadata.forkedNetwork?.chainId) !== 97
        || Number(metadata.forkedNetwork?.forkBlockNumber) !== blockNumber) {
        throw new Error("Local Anvil fork chain or block mismatch");
    }
} catch (error) {
    console.error(`Unable to initialize local fork: ${deploymentErrorSummary(error).message}`);
    process.exitCode = 1;
} finally {
    await provider.destroy();
}
JS

echo "Building with Foundry; full compiler output: ${T02_RUN_DIR}/build.log"
if ! forge build --skip test >"${T02_RUN_DIR}/build.log" 2>&1; then
    cat "${T02_RUN_DIR}/build.log"
    exit 1
fi

set +e
node script/fork-test-lifecycle.mjs 2>&1 | tee "${T02_RUN_DIR}/lifecycle.log"
T02_EXIT_CODE=${PIPESTATUS[0]}
set -e

if [[ -f "${T02_RUN_DIR}/evidence.json" ]]; then
    node --input-type=module - "${T02_RUN_DIR}/evidence.json" <<'JS'
import { readFile } from "node:fs/promises";
const { result } = JSON.parse(await readFile(process.argv[2], "utf8"));
const { status, numericalCheckCount, expectedFailureCount, deploymentTransactionCount,
    lifecycleTransactionCount, message, code } = result;
console.log(JSON.stringify({ status, numericalCheckCount, expectedFailureCount,
    deploymentTransactionCount, lifecycleTransactionCount, message, code }, null, 2));
JS
fi
echo "Full log: ${T02_RUN_DIR}/lifecycle.log"
echo "Structured evidence: ${T02_RUN_DIR}/evidence.json"
echo "Deployment configuration: ${T02_DEPLOY_CONFIG}"
echo "Existing Uniswap manifest snapshot: ${T02_RUN_DIR}/uniswap-v4.json"
echo "Deployment manifest: ${T02_RUN_DIR}/deployment-manifest.json"
echo "Anvil log: ${T02_RUN_DIR}/anvil.log"
exit "${T02_EXIT_CODE}"
