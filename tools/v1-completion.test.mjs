import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { serialize, subgraphName } from "../script/v1-reconcile.mjs";
import { evidenceFixture, replayFixture } from "./fixtures/v1-evidence.mjs";
import { calculateLedgers, compareGraph, rpcEvidence, summarizeReceipts } from "./v1-reconcile.mjs";

function setup(t, runMode) {
    const base = mkdtempSync(join(tmpdir(), "cook-v1-"));
    t.after(() => rmSync(base, { recursive: true }));
    const dir = "temp/cook-v1-run-fixture";
    mkdirSync(join(base, dir), { recursive: true });
    const path = (name) => join(base, dir, name);
    const write = (name, value) => writeFileSync(path(name), serialize(value) + "\n");
    const journal = (rows) => writeFileSync(path("receipts.jsonl"), rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
    const f = evidenceFixture(runMode);
    const { deployment, rows, launches, result, routes, router, graph } = f;
    write("deployment.json", deployment);
    write("launches.json", launches);
    write("result.json", result);
    journal(rows);
    const names = ["result.json", "deployment.json", "receipts.jsonl", "launches.json"];
    if (runMode === "resume") {
        write("routes-result.json", routes);
        names.push("routes-result.json");
    }
    const receipt = summarizeReceipts(rows, result, { vault: deployment.vault, router });
    const model = calculateLedgers(rows, launches, deployment);
    const graphReport = compareGraph(graph, result, model);
    write("receipt-reconciliation.json", { blockHash: result.blockHash, blockNumber: result.blockNumber,
        swaps: [], burns: [], ...receipt, ledgerEvents: model.ledgerEvents, rewardCheckpoints: model.checkpoints, epochs: [] });
    const rpc = rpcEvidence(result, graph._meta.block.timestamp, model);
    write("rpc-reconciliation.json", rpc);
    write("graphql-snapshot.json", graph);
    const seal = Object.fromEntries([...names, "receipt-reconciliation.json", "rpc-reconciliation.json", "graphql-snapshot.json"].map((name) => {
        const bytes = readFileSync(path(name));
        return [name, { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }];
    }));
    const report = { ...graphReport, ...receipt, blockNumber: result.blockNumber, twabChecks: rpc.twabChecks, graphName: subgraphName(dir),
        rpcChecked: true, receiptsChecked: true, sources: seal };
    write("reconciliation.json", report);
    write("reconciliation-after-restart.json", report);
    const replay = replayFixture(f);
    write("graphql-replay.json", replay);
    write("ordinary-summary.json", []);
    write("trades.jsonl", {});
    const run = () => spawnSync(process.execPath, [fileURLToPath(new URL("../script/v1-reconcile.mjs", import.meta.url)),
        dir, "--complete"], { cwd: base, encoding: "utf8" });
    const reject = (message) => {
        const child = run();
        assert.equal(child.status, 1, child.stderr);
        assert.match(child.stderr, message);
        assert.equal(existsSync(path("verification.json")), false);
    };
    return { ...f, path, write, journal, rpc, report, replay, run, reject };
}

for (const mode of ["full", "resume"]) {
    test(`four-way agreement alone does not complete ${mode} business acceptance`, (t) => {
        const f = setup(t, mode);
        f.reject(/business requires two successful launches/);
    });
}

test("completion preserves an existing proof", (t) => {
    const f = setup(t, "full");
    const proof = { complete: true, blockHash: f.result.blockHash };
    f.write("verification.json", proof);
    const child = f.run();
    assert.equal(child.status, 1, child.stderr);
    assert.match(child.stderr, /run is complete/);
    assert.deepEqual(JSON.parse(readFileSync(f.path("verification.json"), "utf8")), proof);
});

test("completion fails closed when raw evidence is missing, damaged, stale or duplicated", async (t) => {
    const cases = [
        ["routes-only", (f) => f.write("result.json", f.routes), /onchain/],
        ["missing raw receipt journal", (f) => rmSync(f.path("receipts.jsonl")), /receipts.jsonl/],
        ["missing trade journal", (f) => rmSync(f.path("trades.jsonl")), /trades.jsonl/],
        ["missing per-pool summary", (f) => rmSync(f.path("ordinary-summary.json")), /ordinary-summary.json/],
        ["missing zero-log revert", (f) => f.journal(f.rows.slice(0, -1)), /recorded receipt count/],
        ["missing revert even with edited declared count", (f) => {
            const rows = f.rows.slice(0, -1);
            f.journal(rows);
            f.result.receipts = rows.length;
            f.result.expectedReverts.pop();
            f.write("result.json", f.result);
        }, /missing reverted scenarios: RevokedQuoteRejected/],
        ["duplicate receipt", (f) => f.journal([...f.rows.slice(0, -1), f.rows.at(-2)]), /duplicate receipt/],
        ["wrong rollback target", (f) => {
            f.rows.at(-1).to = f.router;
            f.journal(f.rows);
        }, /reverted scenario target/],
        ["rollback unexpectedly succeeds", (f) => {
            f.rows.at(-1).status = 1;
            f.journal(f.rows);
        }, /expected failed receipt/],
        ["false revert hash", (f) => {
            f.result.expectedReverts.at(-1).txHash = f.hash(900);
            f.write("result.json", f.result);
        }, /recorded revert transaction hashes/],
        ["missing receipt report", (f) => rmSync(f.path("receipt-reconciliation.json")), /receipt-reconciliation.json/],
        ["wrong RPC block", (f) => f.write("rpc-reconciliation.json", { ...f.rpc, blockHash: f.hash(999) }), /RPC target block/],
        ["damaged RPC result", (f) => writeFileSync(f.path("rpc-reconciliation.json"), "{"), /rpc-reconciliation.json/],
        ["empty RPC project contents", (f) => f.write("rpc-reconciliation.json", { ...f.rpc, projects: [{}] }), /RPC reconciliation matches receipt model/],
        ["edited RPC digest", (f) => writeFileSync(f.path("rpc-reconciliation.json"), serialize(f.rpc)), /verified evidence and digests/],
        ["missing Graph snapshot", (f) => rmSync(f.path("graphql-snapshot.json")), /graphql-snapshot.json/],
        ["Graph restart mismatch", (f) => f.write("reconciliation-after-restart.json", { ...f.report, twabChecks: 0 }), /after Graph Node restart/],
        ["missing replay", (f) => rmSync(f.path("graphql-replay.json")), /graphql-replay.json/],
        ["wrong replay block", (f) => f.write("graphql-replay.json", { ...f.replay, priorFinal: f.hash(999) }), /replay target block/],
        ["wrong replay balance", (f) => {
            f.replay.after.launches.at(-1).holders[0].balance = "21";
            f.write("graphql-replay.json", f.replay);
        }, /replay holder balance/],
        ["same replay hash at different height", (f) => {
            f.replay.after._meta.block.number = f.replay.branchReceipts[4].blockNumber + 1;
            for (const i of [3, 4]) {
                const r = f.replay.branchReceipts[i];
                r.blockHash = f.replay.replacement;
                for (const log of r.logs) log.blockHash = r.blockHash;
            }
            f.write("graphql-replay.json", f.replay);
        }, /replacement receipt and head block identity/],
        ["duplicate replay receipt", (f) => {
            f.replay.branchReceipts[1] = f.replay.branchReceipts[0];
            f.write("graphql-replay.json", f.replay);
        }, /duplicate replay receipt/]
    ];
    for (const [name, mutate, error] of cases) {
        await t.test(name, (subtest) => {
            const files = setup(subtest, "full");
            mutate(files);
            files.reject(error);
        });
    }
});
