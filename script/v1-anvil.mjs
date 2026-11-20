import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { loadFixture } from "../tools/v1-fixture.mjs";

const { fork } = loadFixture();
const url = process.env.BSC_RPC_URL;
if (!url || !/^https?:\/\//.test(url)) throw new Error("BSC_RPC_URL must be configured as HTTP(S)");
const host = process.env.COOK_V1_BIND ?? "127.0.0.1";
const port = process.env.COOK_V1_RPC_PORT ?? "18545";
const state = process.env.COOK_V1_STATE;
const args = [
    "--host", host, "--port", port, "--chain-id", String(fork.chainId), "--hardfork", fork.hardfork,
    "--fork-url", url, "--fork-block-number", String(fork.blockNumber), "--fork-state-by-number",
    "--timeout", String(fork.rpcTimeoutMs), "--retries", String(fork.retries), "--silent"
];
if (state) args.push("--state", state, "--state-interval", "5", "--preserve-historical-states");
const anvil = spawn("anvil", args, { stdio: ["ignore", "pipe", "pipe"] });
for (const stream of [anvil.stdout, anvil.stderr]) {
    const lines = createInterface({ input: stream });
    lines.on("line", (line) => console.error(line.replace(/https?:\/\/[^\s"]+/g, "[RPC endpoint redacted]")));
}
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => anvil.kill(signal));
anvil.on("error", (error) => {
    console.error("Anvil failed to start", error.code ?? error.name);
    process.exitCode = 1;
});
anvil.on("exit", (code, signal) => { process.exitCode = code ?? (signal === "SIGTERM" ? 0 : 1); });
