import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, linkSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, delimiter, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { loadFixture, localProvider, preflight } from "../tools/v1-fixture.mjs";
import { verifyBusiness } from "../tools/v1-business.mjs";
import {
    calculateLedgers, compareGraph, compareReceipts, compareRpc, rpcEvidence, summarizeReceipts, verifyReplayTransactions
} from "../tools/v1-reconcile.mjs";

export const parse = (text) => JSON.parse(text, (_, value) => typeof value === "string" && /^-?\d+$/.test(value) ? BigInt(value) : value);
export const serialize = (value) => JSON.stringify(value, (_, item) => typeof item === "bigint" ? item.toString() : item, 2);
export const localUrl = (name, fallback) => {
    if (process.env.COOK_V1_COMPOSE === "1") {
        const service = {
            COOK_V1_GRAPH_PORT: "graph:8000",
            COOK_V1_GRAPH_ADMIN_PORT: "graph:8020",
            COOK_V1_IPFS_PORT: "ipfs:5001"
        }[name];
        assert.ok(service, `unknown Compose endpoint ${name}`);
        return `http://${service}`;
    }
    const port = Number(process.env[name] ?? fallback);
    assert.ok(Number.isInteger(port) && port > 0 && port <= 65535, `invalid local port ${name}`);
    return `http://127.0.0.1:${port}`;
};
export const subgraphName = (dir) => `cook/v1-${basename(dir).slice("cook-v1-run-".length).toLowerCase()}`;

export async function graphQuery(endpoint, query, variables, { targetHash, waitMs = 120_000 } = {}) {
    const offset = Date.now() + waitMs;
    let last = "Graph Node has not answered";
    do {
        try {
            const response = await fetch(endpoint, {
                method: "POST", headers: { "Content-Type": "application/json" },
                redirect: "error",
                body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(8000)
            });
            const body = await response.json();
            if (body.errors?.length) last = body.errors.map((e) => e.message).join("; ");
            else if (body.data && (!targetHash || body.data._meta?.block?.hash === targetHash)) return body.data;
            if (!targetHash) break;
        } catch (error) {
            last = error.code ?? error.name;
        }
        await setTimeout(1500);
    } while (Date.now() < offset);
    throw new Error(`Graph query failed: ${last.slice(0, 400)}`);
}

export async function readGraphSnapshot(endpoint, hash) {
    const [meta, ...queries] = readFileSync(new URL("../subgraph/v1/reconcile.graphql", import.meta.url), "utf8")
        .trim().split(/\n(?=query )/);
    const graph = await graphQuery(endpoint, meta, { hash }, { targetHash: hash });
    const first = 1000;
    const sections = await Promise.all(queries.map(async (query) => {
        let after = "0x";
        const rows = [];
        for (;;) {
            const [[name, page]] = Object.entries(await graphQuery(endpoint, query, { hash, after, first }));
            assert.ok(Array.isArray(page) && page.length <= first, `invalid Graph page for ${name}`);
            for (const row of page) {
                assert.ok(row.id > after, `non-advancing Graph cursor for ${name} ${row.id}`);
                after = row.id;
                rows.push(row);
            }
            if (page.length < first) return [name, rows];
        }
    }));
    Object.assign(graph, Object.fromEntries(sections));
    const launches = new Map(graph.launches.map((launch) => [launch.id, launch]));
    for (const field of ["holders", "rewardEpochs", "burns"]) {
        for (const launch of graph.launches) launch[field] = [];
        for (const row of graph[field]) {
            const launch = launches.get(row.launch.id);
            assert.ok(launch, `orphaned Graph ${field} row ${row.id}`);
            launch[field].push(row);
        }
        delete graph[field];
    }
    return graph;
}

export async function deployLocalGraph(dir) {
    const node = localUrl("COOK_V1_GRAPH_ADMIN_PORT", 18020);
    const ipfs = localUrl("COOK_V1_IPFS_PORT", 15001);
    const localHosts = [node, ipfs].map((endpoint) => new URL(endpoint).hostname).join(",");
    const name = subgraphName(dir);
    execFileSync(process.execPath, ["subgraph/v1/render.mjs", `${dir}/deployment.json`], { stdio: "inherit" });
    const gnd = (args) => execFileSync("gnd", args, {
        cwd: "subgraph/v1", stdio: "inherit", timeout: 90000,
        env: { ...process.env, PATH: [resolve("subgraph/node_modules/.bin"), process.env.PATH].join(delimiter),
            NO_PROXY: localHosts, no_proxy: localHosts, npm_config_offline: "true" }
    });
    gnd(["codegen", "subgraph.yaml", "--output-dir", "generated", "--ipfs", ipfs]);
    const response = await fetch(node, { method: "POST", headers: { "Content-Type": "application/json" },
        redirect: "error", signal: AbortSignal.timeout(8000),
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "subgraph_create", params: { name } }) });
    assert.ok(response.ok, `local Graph admin HTTP ${response.status}`);
    const body = await response.json();
    if (body.error && !/already exists/i.test(body.error.message)) throw new Error(body.error.message);
    gnd(["deploy", "--node", node, "--ipfs", ipfs, "--output-dir", "build",
        "--version-label", "local-fixture", name, "subgraph.yaml"]);
}

function receiptEvidence(block, model, receipts) {
    return { blockHash: block.blockHash, blockNumber: block.blockNumber, swaps: model.swaps, burns: model.burns,
        ...receipts, ledgerEvents: model.ledgerEvents, rewardCheckpoints: model.checkpoints,
        epochs: [...model.epochs.values()].map(({ holdersPaid, ...entry }) => ({ ...entry, holdersPaid: [...holdersPaid] })) };
}

function verifyReplay(replay, block, graph, deployment, router) {
    assert.deepEqual([replay.priorFinal, replay.priorFinalBlockNumber], [block.blockHash, block.blockNumber], "replay target block");
    assert.equal(replay.restoredBase, true);
    const hashes = [replay.forkBase, replay.sameBlockHash, replay.discardedHead, replay.replacement, replay.restoredHead];
    for (const hash of hashes) assert.match(hash ?? "", /^0x[0-9a-f]{64}$/, "replay block hash");
    assert.equal(new Set(hashes).size, hashes.length, "distinct replay and restoration blocks");
    const snapshots = [replay.before, replay.creation, replay.discarded, replay.after, replay.restored];
    for (const [i, snapshot] of snapshots.entries()) {
        assert.equal(snapshot._meta.block.hash, hashes[i], "replay Graph block");
        assert.equal(snapshot._meta.hasIndexingErrors, false);
        assert.ok(Number.isSafeInteger(snapshot._meta.block.number));
    }
    assert.ok(replay.before._meta.block.number >= block.blockNumber);
    if (replay.before._meta.block.number === block.blockNumber) assert.equal(replay.forkBase, block.blockHash);
    assert.equal(replay.restoredBlockNumber, replay.restored._meta.block.number);
    assert.ok(replay.restoredBlockNumber > replay.after._meta.block.number);
    assert.ok(replay.before._meta.block.number < replay.creation._meta.block.number
        && replay.creation._meta.block.number < replay.discarded._meta.block.number
        && replay.discarded._meta.block.number < replay.after._meta.block.number, "replay block sequence");
    const businessRows = (snapshot) => snapshot.launches.map(({ id, totalSupply, burned, memeVolume, pools, holders }) => ({
        id, totalSupply, burned, memeVolume, pools: pools.map(({ id, swapCount }) => ({ id, swapCount }))
            .sort((a, b) => a.id.localeCompare(b.id)),
        holders: holders.map(({ account, balance }) => ({ account, balance })).sort((a, b) => a.account.localeCompare(b.account))
    })).sort((a, b) => a.id.localeCompare(b.id));
    assert.deepEqual(businessRows(replay.before), businessRows(graph), "replay starts from reconciled projects");
    assert.deepEqual(businessRows(replay.restored), businessRows(graph), "replay restores reconciled projects");
    assert.equal(replay.creation.launches.length, graph.launches.length + 1);
    assert.equal(replay.discarded.launches.length, replay.creation.launches.length);
    assert.equal(replay.after.launches.length, replay.creation.launches.length);
    const originalProjects = new Set(graph.launches.map((entry) => entry.id));
    for (const branch of [replay.creation, replay.discarded, replay.after]) {
        assert.deepEqual(businessRows({ launches: branch.launches.filter((entry) => originalProjects.has(entry.id)) }),
            businessRows(graph), "replay leaves prior projects unchanged");
    }

    const txs = [replay.launchTx, replay.buyTx, replay.sellTx, replay.replacementLaunchTx, replay.replacementBuyTx];
    for (const hash of txs) assert.match(hash ?? "", /^0x[0-9a-f]{64}$/, "replay transaction hash");
    assert.equal(replay.branchReceipts.length, txs.length);
    assert.equal(new Set(replay.branchReceipts.map((r) => r.blockHash + r.hash)).size, txs.length, "duplicate replay receipt");
    for (const [i, r] of replay.branchReceipts.entries()) {
        assert.deepEqual([r.hash, r.to, r.status], [txs[i], [0, 3].includes(i) ? deployment.factory : router, 1],
            "replay receipt transaction, target and status");
        assert.ok(r.logs.length > 0);
        for (const log of r.logs) {
            assert.deepEqual([log.blockHash, log.blockNumber, log.transactionHash], [r.blockHash, r.blockNumber, r.hash],
                "replay log belongs to its receipt");
        }
    }
    const [create, buy, sell, replacementCreate, replacementBuy] = replay.branchReceipts;
    assert.deepEqual([create.blockHash, buy.blockHash, sell.blockHash],
        [replay.sameBlockHash, replay.sameBlockHash, replay.discardedHead]);
    assert.deepEqual([create.blockNumber, buy.blockNumber, sell.blockNumber],
        [replay.creation._meta.block.number, replay.creation._meta.block.number, replay.discarded._meta.block.number]);
    assert.equal(replacementCreate.blockHash, replacementBuy.blockHash);
    assert.equal(replacementCreate.blockNumber, replacementBuy.blockNumber);
    assert.ok(replacementBuy.blockNumber > replay.before._meta.block.number
        && replacementBuy.blockNumber <= replay.after._meta.block.number);
    assert.equal(replacementBuy.blockHash === replay.replacement, replacementBuy.blockNumber === replay.after._meta.block.number,
        "replacement receipt and head block identity");
    verifyReplayTransactions(replay, deployment);
    assert.deepEqual(replay.swapChecks, [
        { txHash: replay.buyTx, blockHash: replay.replacement, count: 0 },
        { txHash: replay.sellTx, blockHash: replay.replacement, count: 0 },
        { txHash: replay.replacementBuyTx, blockHash: replay.replacement, count: 1 },
        { txHash: replay.replacementBuyTx, blockHash: replay.restoredHead, count: 0 }
    ], "replay swap indexing and removal");
}

async function main() {
    const [dir, mode = "--check", ...extra] = process.argv.slice(2);
    assert.match(dir ?? "", /^temp\/cook-v1-run-[a-zA-Z0-9]+$/);
    assert.ok(extra.length === 0 && ["--deploy", "--after-restart", "--check", "--complete"].includes(mode));
    if (mode !== "--check") assert.ok(!existsSync(`${dir}/verification.json`), "run is complete; use make reconcile");
    const files = new Map();
    const file = (name) => {
        if (!files.has(name)) files.set(name, readFileSync(`${dir}/${name}`));
        return files.get(name).toString("utf8");
    };
    const json = (name, decode = JSON.parse) => {
        const raw = file(name);
        try { return decode(raw); } catch (error) { throw new Error(`${name}: ${error.message}`); }
    };
    const digests = (names) => Object.fromEntries(names.map((name) => {
        file(name);
        const bytes = files.get(name);
        return [name, { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }];
    }));
    const save = (name, value) => writeFileSync(`${dir}/${name}.json`, serialize(value) + "\n");
    const finalBlock = json("result.json", parse);
    assert.equal(finalBlock.scope, "onchain");
    const fixture = loadFixture();
    const deployment = json("deployment.json", parse);
    const router = fixture.contracts.universalRouter.address;
    const targets = { vault: deployment.vault, router };
    const rows = json("receipts.jsonl", (text) => text.trimEnd().split("\n").map(parse));
    const receipts = summarizeReceipts(rows, finalBlock, targets);
    const sources = ["result.json", "deployment.json", "receipts.jsonl", "launches.json"];
    if (finalBlock.runMode === "resume") {
        const checkpoint = json("routes-result.json", parse);
        assert.equal(checkpoint.scope, "routes");
        assert.equal(checkpoint.blockHash, finalBlock.resumedFrom);
        summarizeReceipts(rows.slice(0, checkpoint.receipts), checkpoint, targets);
        const next = rows[checkpoint.receipts];
        assert.deepEqual([next.kind, next.to, next.status], ["RotateLocalTestSigner", deployment.policy, 1]);
        sources.push("routes-result.json");
    }
    const model = calculateLedgers(rows, json("launches.json", parse), deployment);
    const tradeFiles = ["trades.jsonl", "ordinary-summary.json"];
    const businessEvidence = () => verifyBusiness(rows, model, deployment, fixture,
        json(tradeFiles[0], (text) => text.trimEnd().split("\n").map(parse)), json(tradeFiles[1], parse));
    const originalReceipts = receiptEvidence(finalBlock, model, receipts);
    const anchored = [...sources, "receipt-reconciliation.json", "rpc-reconciliation.json", "graphql-snapshot.json"];
    const report = (graph, rpc) => {
        assert.deepEqual([rpc.blockHash, rpc.blockNumber, rpc.timestamp],
            [finalBlock.blockHash, finalBlock.blockNumber, graph._meta.block.timestamp], "RPC target block");
        const result = compareGraph(graph, finalBlock, model);
        assert.deepEqual(JSON.parse(serialize(rpc)), JSON.parse(serialize(rpcEvidence(finalBlock, rpc.timestamp, model))),
            "RPC reconciliation matches receipt model");
        assert.ok(Number.isSafeInteger(rpc.twabChecks) && rpc.twabChecks > 0, "RPC TWAB checks");
        return { ...result, ...receipts, blockNumber: rpc.blockNumber, twabChecks: rpc.twabChecks,
            graphName: subgraphName(dir), rpcChecked: true, receiptsChecked: true, sources: digests(anchored) };
    };
    const readCheckedReceipts = () => assert.deepEqual(json("receipt-reconciliation.json"),
        JSON.parse(serialize(originalReceipts)), "receipt reconciliation matches raw journal");
    if (mode === "--complete") {
        readCheckedReceipts();
        const rpc = json("rpc-reconciliation.json");
        const graph = json("graphql-snapshot.json");
        const before = json("reconciliation.json");
        const after = json("reconciliation-after-restart.json");
        const replay = json("graphql-replay.json");
        assert.deepEqual(after, before, "same four-way reconciliation after Graph Node restart");
        assert.deepEqual(before, report(graph, rpc), "four-way report matches verified evidence and digests");
        verifyReplay(replay, finalBlock, graph, deployment, router);
        const business = businessEvidence();
        const pending = "verification-" + randomUUID();
        save(pending, { complete: true, blockHash: finalBlock.blockHash, blockNumber: finalBlock.blockNumber,
            runMode: finalBlock.runMode, ...receipts, business, evidence: digests([
                ...anchored, ...tradeFiles, "reconciliation.json", "reconciliation-after-restart.json", "graphql-replay.json"
            ]) });
        try { linkSync(`${dir}/${pending}.json`, `${dir}/verification.json`); }
        finally { unlinkSync(`${dir}/${pending}.json`); }
        console.log("Cook V1 acceptance complete", finalBlock.blockHash);
        return;
    }
    const business = businessEvidence();
    if (mode === "--check" && existsSync(`${dir}/verification.json`)) {
        const proof = json("verification.json");
        assert.deepEqual([proof.complete, proof.blockHash, proof.blockNumber],
            [true, finalBlock.blockHash, finalBlock.blockNumber], "verification target block");
        const sealedFiles = [...anchored, "reconciliation.json", "reconciliation-after-restart.json", "graphql-replay.json"];
        if (proof.business) {
            assert.deepEqual(proof.business, JSON.parse(serialize(business)), "verified business evidence changed");
            sealedFiles.push(...tradeFiles);
        }
        assert.deepEqual(proof.evidence, digests(sealedFiles), "sealed acceptance files changed");
    }
    const provider = localProvider();
    try {
        await preflight(provider, fixture, { upstream: false });
        await compareReceipts(provider, fixture, deployment, finalBlock, rows, model);
        const rpc = await compareRpc(provider, fixture, deployment, finalBlock, model);
        console.log("Receipts, integer model, and RPC agree", finalBlock.blockHash);
        if (mode === "--deploy") await deployLocalGraph(dir);
        const endpoint = localUrl("COOK_V1_GRAPH_PORT", 18000) + "/subgraphs/name/" + subgraphName(dir);
        const graph = await readGraphSnapshot(endpoint, finalBlock.blockHash);
        assert.equal(graph._meta.block.timestamp, rpc.timestamp);
        const result = compareGraph(graph, finalBlock, model);
        if (mode === "--deploy") {
            save("rpc-reconciliation", rpc);
            save("receipt-reconciliation", originalReceipts);
            save("graphql-snapshot", graph);
            save("reconciliation", report(graph, rpc));
        }
        if (mode === "--after-restart") {
            assert.deepEqual(graph, json("graphql-snapshot.json"), "Graph snapshot changed after restart");
            assert.deepEqual(JSON.parse(serialize(rpc)), json("rpc-reconciliation.json"), "RPC evidence changed after restart");
            readCheckedReceipts();
            const refreshed = report(graph, rpc);
            assert.deepEqual(refreshed, json("reconciliation.json"), "four-way report and evidence changed after restart");
            save("reconciliation-after-restart", refreshed);
        }
        console.log("Four evidence sources agree", serialize(result));
    } finally { provider.destroy(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    await main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
