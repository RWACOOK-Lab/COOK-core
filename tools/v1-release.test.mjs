import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Interface, Transaction, Wallet, ZeroAddress, getCreateAddress, id } from "ethers";
import { parse, stringify } from "yaml";
import { networkSettings, sendRecorded } from "../script/v1-deploy.mjs";
import { quoteTwoHops } from "../script/v1-testnet-route.mjs";
import { finalizePackage } from "../subgraph/v1/goldsky.mjs";
import { renderManifest } from "../subgraph/v1/render.mjs";
import { resolveStoveGateway } from "./stove-gateways.mjs";

const render = fileURLToPath(new URL("../subgraph/v1/render.mjs", import.meta.url));
const addr = (n) => "0x" + n.toString(16).padStart(40, "0");
const deps = Object.fromEntries(
    ["poolManager", "positionManager", "permit2"].map((key, i) => [key, { address: addr(i + 1), runtimeHash: id(key) }])
);

test("two-hop quote encodes one Quoter tuple with the correct forward and reverse paths", async () => {
    const iface = new Interface([
        "function quoteExactInput((address,(address,uint24,int24,address,bytes)[],uint128)) returns(uint256,uint256)"
    ]);
    const key1 = { fee: 3000, tickSpacing: 60, hooks: ZeroAddress },
        key2 = { ...key1, fee: 10000 };
    for (const [input, output, first, second] of [
        [addr(1), addr(3), key1, key2],
        [addr(3), addr(1), key2, key1]
    ]) {
        const quoter = {
            quoteExactInput: {
                staticCall: async (params, at) => {
                    const [tuple] = iface.decodeFunctionData(
                        "quoteExactInput",
                        iface.encodeFunctionData("quoteExactInput", [params])
                    );
                    assert.deepEqual(
                        [tuple[0], tuple[1][0][0], tuple[1][1][0], tuple[2]],
                        [input, addr(2), output, 100n]
                    );
                    assert.deepEqual(
                        tuple[1].map((hop) => hop[1]),
                        [BigInt(first.fee), BigInt(second.fee)]
                    );
                    assert.equal(at.blockTag, 123);
                    return [77n, 100000n];
                }
            }
        };
        assert.equal(await quoteTwoHops(quoter, input, addr(2), output, first, second, 100n, 123), 77n);
    }
});

test("BSC presets are isolated and a custom chain requires its own V4 pins and Goldsky name", () => {
    const testnet = networkSettings({ COOK_CHAIN_ID: "97", BSC_TESTNET_RPC_URL: "test" });
    const mainnet = networkSettings({ COOK_CHAIN_ID: "56", BSC_RPC_URL: "main" });
    assert.equal(testnet.graphNetwork, "chapel");
    assert.equal(mainnet.graphNetwork, "bsc");
    assert.notEqual(testnet.contracts.poolManager.address, mainnet.contracts.poolManager.address);
    assert.throws(() => networkSettings({ COOK_CHAIN_ID: "97", COOK_GRAPH_NETWORK: "bsc", COOK_RPC_URL: "rpc" }));
    const env = { COOK_CHAIN_ID: "8453", COOK_RPC_URL: "custom", COOK_GRAPH_NETWORK: "base" };
    assert.deepEqual(networkSettings(env, { dependencies: deps }).contracts, deps);
    assert.throws(() => networkSettings(env), /missing pinned/);
    assert.throws(() => networkSettings({ ...env, COOK_CHAIN_ID: "../97" }));
});

const releaseRecord = (chainId, graphNetwork) => ({
    status: "complete",
    chainId,
    graphNetwork,
    policy: addr(1),
    poolManager: addr(2),
    vault: addr(3),
    factory: addr(4),
    policyStartBlock: 149_999_999,
    blockNumber: 150_000_000
});

test("render BSC old and new releases by chain ID, excluding Stove from custom and 31337", (t) => {
    const root = mkdtempSync(join(tmpdir(), "cook-manifest-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    for (const [chainId, graphNetwork, startBlock] of [
        [56, "bsc", 130029577],
        [97, "chapel", 137170160],
        [8453, "base"],
        [31337, "bsc"]
    ]) {
        const dir = join(root, "deployment", String(chainId));
        mkdirSync(dir, { recursive: true });
        const file = join(dir, "deployment.json");
        const out = join(root, "out.yaml");
        const record = releaseRecord(chainId, graphNetwork);
        const stove = resolveStoveGateway(record);
        const run = () => spawnSync(process.execPath, [render, String(chainId), out], { cwd: root, encoding: "utf8" });
        const legacy = JSON.stringify(record);
        writeFileSync(file, legacy);
        const good = run();
        assert.equal(good.status, 0, good.stderr);
        assert.equal(readFileSync(file, "utf8"), legacy);
        const manifest = parse(readFileSync(out, "utf8"));
        for (const ds of [...manifest.dataSources, ...manifest.templates]) assert.equal(ds.network, graphNetwork);
        assert.equal(manifest.dataSources.length, stove ? 5 : 4);
        for (const ds of manifest.dataSources) {
            assert.equal(ds.context.chainId.data, String(chainId));
            if (ds.name === "CookStoveGateway") {
                assert.equal(ds.source.startBlock, startBlock);
                assert.equal(ds.source.address, stove.address);
                assert.equal(ds.context.router.data, stove.router);
                assert.equal(ds.context.vault, undefined);
            } else {
                assert.equal(ds.source.startBlock, ds.name === "Policy" ? record.policyStartBlock : record.blockNumber);
            }
        }
        if (stove) {
            const snapshot = { ...record, externalContracts: { stoveGateway: stove } };
            assert.deepEqual(renderManifest(snapshot), manifest);
            for (const override of [
                { ...stove, address: addr(30) },
                { ...stove, startBlock: record.blockNumber },
                resolveStoveGateway({ chainId: chainId === 56 ? 97 : 56 })
            ]) {
                assert.throws(() => renderManifest({
                    ...record, externalContracts: { stoveGateway: override }
                }), /stoveGateway conflicts/);
            }
        } else {
            assert.throws(() => renderManifest({
                ...record, externalContracts: { stoveGateway: resolveStoveGateway({ chainId: 56 }) }
            }), /stoveGateway conflicts/);
        }
        writeFileSync(file, JSON.stringify({ ...record, status: "pending" }));
        assert.match(run().stderr, /incomplete or wrong-chain/);
        writeFileSync(file, JSON.stringify({ ...record, chainId: 1 }));
        assert.match(run().stderr, /incomplete or wrong-chain/);
    }
    assert.throws(() => renderManifest(releaseRecord(56, "chapel")), /Graph network mismatch/);
});

test("interrupted broadcast recovers the same mined creation without another send", async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "cook-tx-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const signer = Wallet.createRandom();
    let receipt,
        sends = 0;
    const blockHash = id("block");
    const wallet = {
        signTransaction: (r) => signer.signTransaction(r),
        populateTransaction: async (r) => ({ ...r, type: 0, gasPrice: 1n })
    };
    const provider = {
        getTransactionCount: async () => (receipt ? 1 : 0),
        estimateGas: async () => 60000n,
        getTransactionReceipt: async () => receipt,
        getTransaction: async () => null,
        send: async () => "0x61",
        getBlock: async () => ({ hash: blockHash }),
        getBlockNumber: async () => 11,
        broadcastTransaction: async (raw) => {
            sends++;
            const tx = Transaction.from(raw);
            assert.ok(existsSync(join(dir, "policy.tx.json")));
            receipt = {
                hash: tx.hash,
                from: tx.from,
                to: null,
                status: 1,
                contractAddress: getCreateAddress(tx),
                blockNumber: 10,
                blockHash
            };
            throw new Error("connection lost after acceptance");
        }
    };
    const context = {
        dir,
        wallet,
        provider,
        configHash: id("run"),
        settings: { chainId: 97, deployer: signer.address },
        confirmations: 2
    };
    const request = { context, label: "policy", data: "0x6000", expectedNonce: 0 };
    await assert.rejects(sendRecorded(request), /connection lost/);
    assert.equal((await sendRecorded(request)).hash, receipt.hash);
    assert.equal(sends, 1);
    await assert.rejects(sendRecorded({ ...request, data: "0x6001" }), /initcode mismatch/);
    assert.equal(sends, 1);
});

const emptyWasm = Buffer.from("0061736d01000000", "hex");

function wasmWithHandlers(handlers) {
    // WASM section sizes and name lengths use unsigned LEB128.
    function unsigned(value) {
        const bytes = [];
        do {
            const low = value & 0x7f;
            value >>>= 7;
            bytes.push(value ? low | 0x80 : low);
        } while (value);
        return Buffer.from(bytes);
    }
    const exports = Buffer.concat([
        unsigned(handlers.length),
        ...handlers.map(({ handler }) => {
            const name = Buffer.from(handler);
            return Buffer.concat([unsigned(name.length), name, Buffer.from([0, 0])]);
        })
    ]);
    // All names export the same no-op function at index zero.
    return Buffer.concat([
        emptyWasm, Buffer.from("0104016000000302010007", "hex"), unsigned(exports.length), exports,
        Buffer.from("0a040102000b", "hex")
    ]);
}

test("Goldsky validates each chain's sources, contexts and files and preserves YAML address strings", (t) => {
    const dir = mkdtempSync(join(tmpdir(), "cook-goldsky-"));
    const v1 = new URL("../subgraph/v1/", import.meta.url);
    t.after(() => rmSync(dir, { recursive: true, force: true }));

    for (const [chainId, graphNetwork] of [[56, "bsc"], [97, "chapel"], [8453, "base"], [31337, "bsc"]]) {
        const release = releaseRecord(chainId, graphNetwork);
        // A legacy release can also lack Policy's separate start block.
        if (chainId === 8453) delete release.policyStartBlock;
        const manifest = renderManifest(release);
        const schema = readFileSync(new URL(manifest.schema.file, v1));
        manifest.schema.file = "schema.graphql";
        const schemaPath = join(dir, manifest.schema.file);
        writeFileSync(schemaPath, schema);
        for (const ds of [...manifest.dataSources, ...manifest.templates]) {
            ds.mapping.file = ds.name + ".wasm";
            writeFileSync(join(dir, ds.mapping.file), wasmWithHandlers(ds.mapping.eventHandlers));
            for (const abi of ds.mapping.abis) {
                const file = new URL(abi.file, v1);
                abi.file = file.pathname.split("/").at(-1);
                writeFileSync(join(dir, abi.file), readFileSync(file));
            }
        }
        const file = join(dir, "subgraph.yaml");
        const put = (value) => writeFileSync(file, stringify(value).replace(/"(0x[0-9a-fA-F]{40})"/g, "$1"));
        put(manifest);
        assert.equal(typeof parse(readFileSync(file, "utf8")).dataSources[0].source.address, "number");
        finalizePackage(dir, release);
        assert.deepEqual(parse(readFileSync(file, "utf8")), manifest);

        const reject = (message) => {
            const before = readFileSync(file);
            assert.throws(() => finalizePackage(dir, release), message);
            assert.deepEqual(readFileSync(file), before, "failed finalization must preserve the manifest");
        };
        const stove = manifest.dataSources.findIndex((ds) => ds.name === "CookStoveGateway");
        if (stove === -1) {
            const invalid = structuredClone(manifest);
            invalid.templates[0].mapping.eventHandlers.pop();
            put(invalid);
            reject(/MemeToken .*eventHandlers/);
            continue;
        }
        const fail = (change, message) => {
            const invalid = structuredClone(manifest);
            change(invalid.dataSources[stove], invalid.dataSources);
            put(invalid);
            reject(message);
        };
        fail((ds) => { ds.source.address = addr(25); }, /source.address/);
        fail((ds) => { ds.network = "base"; }, /network/);
        fail((ds) => { ds.source.startBlock = release.blockNumber; }, /startBlock/);
        fail((ds) => { ds.context.router.data = addr(26); }, /context.router.data/);
        fail((ds) => { ds.context.chainId.type = "BigInt"; }, /context/);
        fail((ds) => { ds.mapping.abis[0].name = "Wrong"; }, /ABI list/);
        fail((ds) => { ds.mapping.file = "Policy.wasm"; }, /unexpected build file/);
        fail((_ds, sources) => { sources.pop(); }, /dataSources count/);

        const handlers = manifest.dataSources[stove].mapping.eventHandlers;
        const tradeIndex = handlers.findIndex(({ event }) => event.startsWith("TradeExecuted("));
        assert.ok(tradeIndex >= 0, "expected the TradeExecuted subscription");
        const eventHandlersError = /CookStoveGateway .*eventHandlers/;
        fail((ds) => { ds.mapping.eventHandlers.splice(tradeIndex, 1); }, eventHandlersError);
        fail((ds) => { ds.mapping.eventHandlers[tradeIndex].handler = handlers.at(-1).handler; }, eventHandlersError);
        fail((ds) => { ds.mapping.eventHandlers.push({ ...handlers[tradeIndex] }); }, eventHandlersError);
        fail((ds) => { ds.mapping.eventHandlers.push({ event: "Extra()", handler: handlers[tradeIndex].handler }); }, eventHandlersError);
        fail((ds) => { ds.mapping.eventHandlers[tradeIndex].event = "TradeExecuted()"; }, eventHandlersError);
        fail((ds) => { ds.mapping.eventHandlers[tradeIndex].receipt = true; }, eventHandlersError);

        put(manifest);
        const wasmPath = join(dir, manifest.dataSources[stove].mapping.file);
        const wasm = readFileSync(wasmPath);
        writeFileSync(wasmPath, emptyWasm);
        reject(/CookStoveGateway.*handleStoveTrade/);
        writeFileSync(wasmPath, wasm);
        writeFileSync(schemaPath, "type Incorrect { id: ID! }\n");
        reject(/schema\.graphql.*mismatch/);
        writeFileSync(schemaPath, schema);
        rmSync(join(dir, "CookStoveGateway.json"));
        reject(/ENOENT/);
    }
});
