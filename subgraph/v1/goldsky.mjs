// GND can emit unquoted hex addresses. Preserve them as strings for YAML consumers.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { getAddress } from "ethers";
import { isScalar, isSeq, parseDocument } from "yaml";
import { renderManifest } from "./render.mjs";

export function finalizePackage(dir, release) {
    assert.equal(release.status, "complete", "expected a completed release");
    const expected = renderManifest(release);
    const file = join(dir, "subgraph.yaml");
    const doc = parseDocument(readFileSync(file, "utf8"));
    assert.equal(doc.errors.length, 0, "invalid compiled YAML");

    function quote(path, value, address = false) {
        const node = doc.getIn(path, true);
        const label = path.join(".");
        assert.ok(isScalar(node) && typeof node.source === "string", "missing compiled field " + label);
        assert.equal(address ? getAddress(node.source) : node.source, value, label);
        node.value = value;
        node.format = undefined;
        node.type = "QUOTE_DOUBLE";
    }

    const root = realpathSync(dir);
    function compiledFile(entry, name) {
        assert.equal(basename(entry), name, "unexpected build file");
        const local = realpathSync(resolve(root, entry));
        assert.ok(local.startsWith(root + sep) && statSync(local).isFile(), "external build file: " + entry);
        return local;
    }

    for (const section of ["dataSources", "templates"]) {
        const compiled = doc.get(section);
        assert.ok(isSeq(compiled), "missing compiled " + section);
        const sources = compiled.items;
        const byName = new Map(expected[section].map((source) => [source.name, source]));
        assert.equal(sources.length, byName.size, `unexpected ${section} count`);
        sources.forEach((node, i) => {
            const name = node.get("name");
            const source = byName.get(name);
            assert.ok(source, "unexpected or duplicate data source: " + name);
            byName.delete(name);
            assert.equal(node.get("network"), source.network, name + " network");
            assert.equal(node.getIn(["source", "abi"]), source.source.abi, name + " source ABI");

            if (section === "dataSources") {
                const path = [section, i];
                quote([...path, "source", "address"], source.source.address, true);
                for (const [key, { data }] of Object.entries(source.context)) {
                    quote([...path, "context", key, "data"], data, key !== "chainId");
                }
                assert.deepEqual(node.get("context").toJSON(), source.context, name + " context");
                assert.equal(node.getIn(["source", "startBlock"]), source.source.startBlock, name + " startBlock");
            }

            const mapping = node.get("mapping").toJSON();
            assert.deepEqual(mapping.eventHandlers, source.mapping.eventHandlers, name + " mapping.eventHandlers mismatch");
            const wasm = compiledFile(mapping.file, name + ".wasm");
            const wasmBytes = readFileSync(wasm);
            let module;
            try {
                module = new WebAssembly.Module(wasmBytes);
            } catch (cause) {
                throw new Error(`${name} invalid WASM: ${mapping.file}`, { cause });
            }
            const functions = new Set(WebAssembly.Module.exports(module)
                .filter((entry) => entry.kind === "function").map((entry) => entry.name));
            for (const { handler } of mapping.eventHandlers) {
                assert.ok(functions.has(handler), `${name} missing WASM function export ${handler}: ${mapping.file}`);
            }
            assert.deepEqual(mapping.abis.map((a) => a.name), source.mapping.abis.map((a) => a.name), name + " ABI list");
            for (const [abiIndex, abi] of mapping.abis.entries()) {
                const original = new URL(source.mapping.abis[abiIndex].file, import.meta.url);
                const compiled = compiledFile(abi.file, basename(original.pathname));
                assert.deepEqual(JSON.parse(readFileSync(compiled)), JSON.parse(readFileSync(original)), name + " ABI data");
            }
        });
    }
    const schema = compiledFile(doc.getIn(["schema", "file"]), "schema.graphql");
    const input = new URL(expected.schema.file, import.meta.url);
    assert.ok(readFileSync(schema).equals(readFileSync(input)), `${schema}: build schema mismatch`);

    const tmp = file + "." + randomUUID() + ".tmp";
    writeFileSync(tmp, doc.toString({ lineWidth: 0 }));
    renameSync(tmp, file);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const id = process.env.COOK_CHAIN_ID;
    assert.match(id ?? "", /^[1-9]\d*$/, "set COOK_CHAIN_ID");
    const base = resolve("deployment", id);
    const release = JSON.parse(readFileSync(join(base, "deployment.json"), "utf8"));
    assert.equal(String(release.chainId), id, "wrong-chain deployment record");
    finalizePackage(join(base, "subgraph"), release);
    console.log(`Goldsky package verified: deployment/${id}/subgraph (${release.graphNetwork})`);
}
