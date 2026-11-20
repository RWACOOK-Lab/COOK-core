import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { getAddress, getBytes, hashMessage, id, TypedDataEncoder, verifyMessage, Wallet } from "ethers";

export function signerChallenge(chainId, signer, nonce) {
    assert.match(String(chainId), /^[1-9]\d*$/, "chain ID");
    assert.match(nonce ?? "", /^0x[0-9a-f]{64}$/, "use a fresh 32-byte random nonce");
    return id(`Cook.fun V1 quoteSigner handoff (no spending authority)\n${chainId}\n${getAddress(signer)}\n${nonce}`);
}

export function verifySignerChallenge(chainId, signer, nonce, signature) {
    const recovered = verifyMessage(getBytes(signerChallenge(chainId, signer, nonce)), signature);
    assert.ok(recovered === getAddress(signer), "challenge signature does not recover quoteSigner");
    return recovered;
}

const type = (columns) => columns.map(([name, type]) => ({ name, type }));
export const permitTypes = {
    BuybackPermit: type([
        ["poolId", "bytes32"], ["meme", "address"], ["stock", "address"],
        ["amountIn", "uint128"], ["minMemeOut", "uint128"], ["minExecutionAmount", "uint128"],
        ["validAfter", "uint64"], ["deadline", "uint64"], ["nonce", "uint256"],
        ["policyVersion", "uint256"]
    ]),
    CompoundPermit: type([
        ["poolId", "bytes32"], ["tokenId", "uint256"], ["amount0Max", "uint128"],
        ["amount1Max", "uint128"], ["minLiquidity", "uint128"],
        ["minSqrtPriceX96", "uint160"], ["maxSqrtPriceX96", "uint160"],
        ["deadline", "uint64"], ["nonce", "uint256"], ["policyVersion", "uint256"]
    ])
};

export function permitDomain(chainId, vault) {
    return { name: "Cook.fun V1", version: "1", chainId, verifyingContract: vault };
}

export async function signForkPermit({ provider, policy, vault, signer, primaryType, value, block }) {
    assert.ok(block?.hash && block.number !== undefined, "a pinned local block is required");
    const endpoint = new URL(provider._getConnection().url);
    assert.equal(endpoint.protocol, "http:");
    assert.equal(endpoint.hostname, "127.0.0.1");
    const chainId = BigInt(await provider.send("eth_chainId", []));
    assert.equal(chainId, 31_337n);
    assert.equal((await provider.getBlock(block.number)).hash, block.hash, "pinned execution block");
    const types = { [primaryType]: permitTypes[primaryType] };
    const domain = permitDomain(chainId, vault);
    const digest = TypedDataEncoder.hash(domain, types, value);
    const method = primaryType === "BuybackPermit" ? "getBuybackDigest" : "getCompoundDigest";
    const tag = { blockTag: block.number };
    assert.equal(await policy[method](vault, value, tag), digest, "Solidity and JS EIP-712 digest");
    assert.equal(await policy.quoteSigner(tag), signer.address);
    assert.equal(await policy.policyVersion(tag), BigInt(value.policyVersion));
    const signature = await signer.signTypedData(domain, types, value);
    return { domain, primaryType, value, blockHash: block.hash, blockNumber: block.number, digest, signature };
}

async function vectors() {
    const domain = permitDomain(31_337, "0x0000000000000000000000000000000000000100");
    const signer = new Wallet("0x" + "c007".padStart(64, "0"));
    const shared = { poolId: "0x" + "bc".repeat(32), nonce: 0, policyVersion: 1 };
    const cases = {
        BuybackPermit: {
            ...shared, meme: "0x0000000000000000000000000000000000000101",
            stock: "0x0000000000000000000000000000000000000102", amountIn: 12345,
            minMemeOut: 1000, minExecutionAmount: 500, validAfter: 8_640_000, deadline: 8_640_060
        },
        CompoundPermit: {
            ...shared, tokenId: 827, amount0Max: 1200, amount1Max: 400, minLiquidity: 8,
            minSqrtPriceX96: (1n << 96n) - 123n, maxSqrtPriceX96: (1n << 96n) + 123n,
            deadline: 8_640_060
        }
    };
    const output = {};
    for (const [primaryType, value] of Object.entries(cases)) {
        const types = { [primaryType]: permitTypes[primaryType] };
        output[primaryType] = {
            domain, value, types, signer: signer.address,
            digest: TypedDataEncoder.hash(domain, types, value),
            signature: await signer.signTypedData(domain, types, value)
        };
    }
    console.log(JSON.stringify(output, (_, value) => typeof value === "bigint" ? value.toString() : value, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const [mode, chainId, signer, nonce, signatureFile, ...extra] = process.argv.slice(2);
    if (!mode) await vectors();
    else if (mode === "--signer-challenge" && !signatureFile) {
        const challenge = signerChallenge(chainId, signer, nonce);
        console.log(JSON.stringify({ challenge, digest: hashMessage(getBytes(challenge)) }));
    } else {
        assert.ok(mode === "--check-signer" && signatureFile && extra.length === 0, "invalid signer handoff arguments");
        const signature = readFileSync(signatureFile, "utf8").trim();
        console.log("Verified quoteSigner", verifySignerChallenge(chainId, signer, nonce, signature));
    }
}
