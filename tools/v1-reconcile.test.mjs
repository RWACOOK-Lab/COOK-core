import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { join } from "node:path";
import test from "node:test";
import { parse, readGraphSnapshot } from "../script/v1-reconcile.mjs";
import { evidenceFixture } from "./fixtures/v1-evidence.mjs";
import { calculateLedgers, compareGraph } from "./v1-reconcile.mjs";

test("Graph cursor reads past 1000 rows with every page pinned to the same block hash", async (t) => {
    const hash = "0x" + "be".repeat(32);
    const ledgerEvents = Array.from({ length: 1001 }, (_, i) => ({ id: "0x" + (i + 1).toString(16).padStart(4, "0") }));
    const requests = [];
    const server = createServer(async (req, res) => {
        let body = "";
        for await (const chunk of req) body += chunk;
        const { query, variables } = JSON.parse(body);
        assert.equal(variables.hash, hash);
        const name = query.match(/\{\s*(\w+)/)[1];
        let data;
        if (name === "_meta") data = { _meta: { block: { hash } } };
        else if (name === "ledgerEvents") {
            requests.push(variables.after);
            data = { ledgerEvents: ledgerEvents.filter(({ id }) => id > variables.after).slice(0, variables.first) };
        } else data = { [name]: [] };
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ data }));
    });
    server.listen(0, "127.0.0.1");
    t.after(() => server.close());
    await once(server, "listening");
    const result = await readGraphSnapshot(`http://127.0.0.1:${server.address().port}`, hash);
    assert.deepEqual(result.ledgerEvents, ledgerEvents);
    assert.deepEqual(requests, ["0x", ledgerEvents[999].id]);
});

test("default evidence rejects missing, duplicate or corrupt history, roles and TWAB", async (t) => {
    const { graph, result, rows, launches, deployment } = evidenceFixture();
    const model = calculateLedgers(rows, launches, deployment);
    assert.equal(compareGraph(graph, result, model).ledgerEvents, 5);
    const cases = [
        ["missing ledger row", (g) => g.ledgerEvents.pop(), /missing ledger event/],
        ["duplicate ledger row", (g) => g.ledgerEvents.push(g.ledgerEvents[0]), /duplicate ledger event/],
        ["wrong ledger block hash", (g) => { g.ledgerEvents[0].blockHash = result.blockHash; }, /unexpected.*ledger event/],
        ["wrong ledger id", (g) => { g.ledgerEvents[0].id = "0xdead"; }, /entity id/],
        ["wrong ledger block number", (g) => { g.ledgerEvents[0].blockNumber = "97"; }, /ledger event.*blockNumber/],
        ["wrong ledger chain", (g) => { g.ledgerEvents[0].chainId = "97"; }, /ledger event.*chainId/],
        ["wrong launch chain", (g) => { g.launches[0].chainId = "97"; }, /launch.*chainId/],
        ["wrong launch stocks", (g) => { g.launches[0].stocks = [deployment.vault]; }, /launch.*stocks/],
        ["wrong issuance amount", (g) => { g.ledgerEvents[2].amount = "8"; }, /ledger event.*amount/],
        ["wrong ledger recipient", (g) => { g.ledgerEvents[2].account = deployment.factory; }, /ledger event.*account/],
        ["wrong issuance role", (g) => { g.protocol.issuanceRecipient = deployment.factory; }, /issuanceRecipient/],
        ["wrong trade role", (g) => { g.protocol.tradeRecipient = deployment.factory; }, /tradeRecipient/],
        ["wrong signer", (g) => { g.protocol.quoteSigner = deployment.factory; }, /quoteSigner/],
        ["wrong policy version", (g) => { g.protocol.policyVersion = "2"; }, /policyVersion/],
        ["wrong holder TWAB", (g) => { g.launches[0].holders[2].cumulative = "101"; }, /holder.*TWAB/],
        ["wrong global TWAB", (g) => { g.launches[0].eligibleCumulative = "101"; }, /global TWAB/],
        ["missing TWAB checkpoint", (g) => g.rewardCheckpoints.pop(), /missing reward checkpoint/]
    ];
    for (const [name, mutate, error] of cases) {
        await t.test(name, () => {
            const bad = structuredClone(graph);
            mutate(bad);
            assert.throws(() => compareGraph(bad, result, model), error);
        });
    }
});

const dir = process.env.COOK_V1_SNAPSHOT;
if (dir) test("retained receipts and snapshot reject corrupted business history, roles and TWAB", async (t) => {
    const file = (name) => readFileSync(join(dir, name), "utf8");
    const snapshot = JSON.parse(file("graphql-snapshot.json"));
    const finalBlock = parse(file("result.json"));
    const rows = file("receipts.jsonl").trim().split("\n").map(parse);
    const model = calculateLedgers(rows, parse(file("launches.json")), parse(file("deployment.json")),
        { legacyLaunchEvent: !Object.hasOwn(snapshot.launches[0], "stocks") });
    const legacySnapshot = !Object.hasOwn(snapshot, "rewardCheckpoints");
    const check = (graph) => compareGraph(graph, finalBlock, model, { legacySnapshot });
    assert.ok(check(snapshot).ledgerEvents > 0, "unaltered snapshot must pass");
    const change = (value) => (BigInt(value) + 1n).toString();
    const wrongAddress = "0x" + "01".repeat(20);
    const find = (g, kind) => {
        const item = g.ledgerEvents.find((row) => row.kind === kind);
        assert.ok(item, `expected retained ${kind} evidence`);
        return item;
    };
    const mutations = [
        ["deleted history", (g) => { g.ledgerEvents = []; }, /missing ledger event/],
        ["deleted one event", (g) => { g.ledgerEvents.pop(); }, /missing ledger event/],
        ["duplicate event", (g) => { g.ledgerEvents.push(g.ledgerEvents[0]); }, /duplicate ledger event/],
        ["wrong log block", (g) => { g.ledgerEvents[0].blockHash = "0x" + "fe".repeat(32); }, /unexpected.*ledger event/],
        ["wrong entity id", (g) => { g.ledgerEvents[0].id = "0xdead"; }, /ledger event.*entity id/],
        ["wrong log block number", (g) => { g.ledgerEvents[0].blockNumber = "97"; }, /ledger event.*blockNumber/],
        ["wrong history chain", (g) => { g.ledgerEvents[0].chainId = "97"; }, /ledger event.*chainId/],
        ["wrong launch chain", (g) => { g.launches[0].chainId = "97"; }, /launch.*chainId/],
        ["wrong amount", (g) => { const e = find(g, "DividendClaimed"); e.amount = change(e.amount); }, /ledger event.*amount/],
        ["wrong recipient", (g) => { find(g, "RevenueClaimed").account = wrongAddress; }, /ledger event.*account/],
        ["wrong asset", (g) => { find(g, "RevenueClaimed").asset = wrongAddress; }, /ledger event.*asset/],
        ["wrong nonce", (g) => { const e = find(g, "BuybackExecuted"); e.nonce = change(e.nonce); }, /ledger event.*nonce/],
        ["wrong skip reason", (g) => { find(g, "BuybackSkipped").reason = 99; }, /ledger event.*reason/],
        ["wrong issuance recipient", (g) => { g.protocol.issuanceRecipient = wrongAddress; }, /issuanceRecipient/],
        ["wrong trade recipient", (g) => { g.protocol.tradeRecipient = wrongAddress; }, /tradeRecipient/],
        ["wrong signer", (g) => { g.protocol.quoteSigner = wrongAddress; }, /quoteSigner/],
        ["wrong policy version", (g) => { g.protocol.policyVersion = change(g.protocol.policyVersion); }, /policyVersion/],
        ["wrong holder weight", (g) => { const h = g.launches[0].holders[0]; h.cumulative = change(h.cumulative); }, /holder.*TWAB/],
        ["wrong global weight", (g) => { const l = g.launches[0]; l.eligibleCumulative = change(l.eligibleCumulative); }, /global TWAB/]
    ];
    if (!legacySnapshot) {
        mutations.push(["missing TWAB checkpoint", (g) => { g.rewardCheckpoints.pop(); }, /missing reward checkpoint/]);
    }
    for (const [title, mutate, message] of mutations) {
        await t.test(title, () => {
            const bad = structuredClone(snapshot);
            mutate(bad);
            assert.throws(() => check(bad), message);
        });
    }
});
