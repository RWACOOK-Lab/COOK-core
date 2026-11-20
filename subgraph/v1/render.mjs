import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { getAddress, ZeroAddress } from "ethers";
import { parse, stringify } from "yaml";
import { resolveStoveGateway } from "../../tools/stove-gateways.mjs";

const here = (name) => fileURLToPath(new URL(name, import.meta.url));
const fixture = {
    chainId: 31337, graphNetwork: "bsc", blockNumber: 30,
    factory: "0x0000000000000000000000000000000000000101",
    poolManager: "0x0000000000000000000000000000000000000102",
    vault: "0x0000000000000000000000000000000000000103",
    policy: "0x0000000000000000000000000000000000000104"
};

export function renderManifest(deployment) {
    const { graphNetwork, chainId, blockNumber } = deployment;
    if (deployment.status !== undefined && deployment.status !== "complete") throw new Error("incomplete deployment record");
    const stoveGateway = resolveStoveGateway(deployment);
    if (typeof graphNetwork !== "string" || !/^[a-z0-9][a-z0-9_-]*$/.test(graphNetwork)) {
        throw new Error("invalid graphNetwork");
    }
    if ((chainId === 56 && graphNetwork !== "bsc") || (chainId === 97 && graphNetwork !== "chapel")) {
        throw new Error("BSC chain and Graph network mismatch");
    }
    if (!Number.isSafeInteger(blockNumber) || blockNumber <= 0) throw new Error("missing Factory deployment block");
    const policyBlock = deployment.policyStartBlock ?? blockNumber;
    if (!Number.isSafeInteger(policyBlock) || policyBlock <= 0 || policyBlock > blockNumber) {
        throw new Error("invalid Policy deployment block");
    }

    const manifest = parse(readFileSync(here("subgraph.template.yaml"), "utf8"));
    const names = { Factory: "factory", PoolManager: "poolManager", Vault: "vault", Policy: "policy" };
    manifest.dataSources = manifest.dataSources.filter((source) => source.name !== "CookStoveGateway" || stoveGateway);
    for (const source of manifest.dataSources) {
        const isStove = source.name === "CookStoveGateway";
        const address = getAddress(isStove ? stoveGateway.address : deployment[names[source.name]]);
        if (address === ZeroAddress) throw new Error(`zero address for ${source.name}`);
        source.network = graphNetwork;
        source.source.address = address;
        source.source.startBlock = isStove ? stoveGateway.startBlock : source.name === "Policy" ? policyBlock : blockNumber;
        source.context = {
            chainId: { type: "String", data: String(chainId) },
            ...(isStove
                ? { router: { type: "String", data: getAddress(stoveGateway.router) } }
                : { vault: { type: "String", data: getAddress(deployment.vault) } })
        };
    }
    for (const template of manifest.templates) template.network = graphNetwork;
    return manifest;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const [input, destination = here("subgraph.yaml")] = process.argv.slice(2);
    const selected = input ?? process.env.COOK_CHAIN_ID;
    if (!selected) throw new Error("node v1/render.mjs <chainId|deployment.json|--fixture|--mapping-fixture> [output]");
    const byChain = /^[1-9]\d*$/.test(selected);
    const path = byChain ? resolve("deployment", selected, "deployment.json") : resolve(selected);
    const deployment = selected === "--fixture" ? fixture
        : selected === "--mapping-fixture" ? { ...fixture, chainId: 97, graphNetwork: "chapel" }
        : JSON.parse(readFileSync(path, "utf8"));
    if (byChain && (deployment.status !== "complete" || String(deployment.chainId) !== selected)) {
        throw new Error("incomplete or wrong-chain deployment record");
    }
    const temporary = destination + "." + randomUUID() + ".tmp";
    writeFileSync(temporary, stringify(renderManifest(deployment), { lineWidth: 0 }));
    renameSync(temporary, destination);
}
