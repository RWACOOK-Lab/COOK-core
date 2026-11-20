import assert from "node:assert/strict";
import { Interface, getCreateAddress, keccak256, toQuantity } from "ethers";
import { deployData, deploymentSettings, factoryArgs, policyArgs, readArtifact } from "../tools/v1-deployment.mjs";
import { loadFixture, localProvider, preflight, readConfig } from "../tools/v1-fixture.mjs";
import { serialize } from "./v1-reconcile.mjs";

async function main() {
    const [config, ...extra] = process.argv.slice(2);
    assert.ok(config && extra.length === 0, "pass an explicit V1 deployment YAML");
    const fixture = loadFixture();
    const settings = deploymentSettings(readConfig(config), fixture);
    const provider = localProvider();
    try {
        const verified = await preflight(provider, fixture, { upstream: false });
        const tag = toQuantity(verified.blockNumber);
        const sender = settings.deployer;
        const nonce = BigInt(await provider.send("eth_getTransactionCount", [sender, tag]));
        assert.ok(await provider.send("eth_getCode", [sender, tag]) === "0x", "deployment sender must be an EOA");
        const policy = getCreateAddress({ from: sender, nonce });
        const factory = getCreateAddress({ from: sender, nonce: nonce + 1n });
        const vault = getCreateAddress({ from: factory, nonce: 1n });
        const creations = [await deployData("CookV1Policy", policyArgs(settings)),
            await deployData("CookV1Factory", factoryArgs(settings, policy))];
        const preview = readArtifact("V1DeployPreview");
        const iface = new Interface(preview.abi);
        const calldata = iface.encodeFunctionData("simulate", creations);
        const result = await provider.send("eth_call", [
            { to: sender, data: calldata, gas: toQuantity(18_000_000) }, tag,
            { [sender]: { code: preview.deployedBytecode.object } }
        ]);
        const [addresses, sizes, runtimeHashes, simulatedNativeIssuanceFee] = iface.decodeFunctionResult("simulate", result);
        assert.deepEqual([...addresses], [policy, factory, vault]);
        assert.equal(simulatedNativeIssuanceFee, settings.nativeIssuanceFee, "Factory immutable nativeIssuanceFee");
        assert.ok(sizes.every((size) => size > 0n && size <= 24576n), "normal runtime byte limit");
        assert.equal((await provider.getBlock(verified.blockNumber)).hash, verified.blockHash);
        console.log(serialize({
            preview: "eth_call", forkChainId: verified.chainId, sourceBlockNumber: verified.blockNumber,
            sourceBlockHash: verified.blockHash, settings, simulatedNativeIssuanceFee, nonce, addresses: { policy, factory, vault },
            runtimeBytes: [...sizes], runtimeHashes: [...runtimeHashes],
            creationBytes: creations.map((data) => (data.length - 2) / 2),
            initcodeHashes: creations.map(keccak256)
        }));
    } finally { await provider.destroy(); }
}

await main().catch((error) => {
    console.error(String(error.shortMessage ?? error.message).replace(/https?:\/\/\S+/g, "[RPC endpoint redacted]"));
    process.exitCode = 1;
});
