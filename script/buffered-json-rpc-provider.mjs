import { RpcProvider } from "../tools/rpc-provider.mjs";

const GAS_BUFFER_BPS = 2_000n;
const BPS = 10_000n;
const MINIMUM_GAS_BUFFER = 30_000n;

export function bufferedGasLimit(estimate) {
    const value = BigInt(estimate);
    const percentage = (value * GAS_BUFFER_BPS + BPS - 1n) / BPS;
    const buffer = percentage > MINIMUM_GAS_BUFFER ? percentage : MINIMUM_GAS_BUFFER;
    return value + buffer;
}

/// @notice Adds a broadcast margin because time-sensitive calls can take a
/// more expensive path in the mined block than in eth_estimateGas.
export class BufferedJsonRpcProvider extends RpcProvider {
    async estimateGas(transaction) {
        return bufferedGasLimit(await super.estimateGas(transaction));
    }
}
