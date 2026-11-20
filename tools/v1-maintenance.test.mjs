import assert from "node:assert/strict";
import test from "node:test";
import { requireRoutesTip } from "./v1-maintenance.mjs";

const route = { number: 10, hash: "routes-hash", transactions: ["last-route"] };
const rotated = { number: 11, hash: "maintenance-hash", parentHash: route.hash, transactions: ["rotate"] };
const head = { number: 12, hash: "after-warp-hash", parentHash: rotated.hash, transactions: [] };
const checkpoint = { blockNumber: route.number, blockHash: route.hash };
const last = { kind: "MEME-V4-V4-USDT", blockNumber: route.number, blockHash: route.hash, txHash: "last-route" };
const node = (tip, saved = route) => ({
    getBlock: async (tag) => new Map([["latest", tip], [10, saved], [11, rotated], [rotated.hash, rotated]]).get(tag)
});

test("an unattempted routes checkpoint can resume at its exact block", async () => {
    await requireRoutesTip(node(route), checkpoint, last, false);
});

test("a confirmed but unjournaled maintenance transaction is reported without resuming", async () => {
    await assert.rejects(requireRoutesTip(node(head), checkpoint, last, false), (error) => {
        assert.equal(error.code, "MAINTENANCE_MAY_BE_PARTIAL");
        assert.deepEqual(error.details.head, { blockNumber: head.number, blockHash: head.hash });
        assert.deepEqual(error.details.lastOnchain, { txHash: "rotate", blockNumber: 11, blockHash: rotated.hash });
        assert.deepEqual(error.details.lastJournaled, last);
        return true;
    });
});

test("a saved maintenance attempt at the routes head and a different chain are refused", async () => {
    await assert.rejects(requireRoutesTip(node(route), checkpoint, last, true), { code: "MAINTENANCE_MAY_BE_PARTIAL" });
    await assert.rejects(requireRoutesTip(node(head, { ...route, hash: "another-hash" }), checkpoint, last, false),
        { code: "ROUTES_CHECKPOINT_MISMATCH" });
});
