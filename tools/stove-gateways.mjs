import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getAddress, ZeroAddress } from "ethers";

const registry = JSON.parse(readFileSync(new URL("../deployment/stove-gateways.json", import.meta.url), "utf8"));

export function resolveStoveGateway({ chainId, externalContracts }) {
    assert.ok(Number.isSafeInteger(chainId) && chainId > 0, "invalid deployment chainId");
    const gateway = registry[chainId];
    const snapshot = externalContracts?.stoveGateway;
    if (snapshot !== undefined) {
        assert.deepEqual(snapshot, gateway, `externalContracts.stoveGateway conflicts with registry for chain ${chainId}`);
    }
    if (!gateway) return;
    for (const field of ["address", "router"]) {
        assert.notEqual(getAddress(gateway[field]), ZeroAddress, `zero Stove ${field}`);
    }
    assert.ok(Number.isSafeInteger(gateway.startBlock) && gateway.startBlock > 0, "invalid Stove creation block");
    for (const field of ["creationTxHash", "creationBlockHash", "runtimeHash"]) {
        assert.match(gateway[field] ?? "", /^0x[0-9a-f]{64}$/, `invalid Stove ${field}`);
    }
    return { ...gateway };
}
