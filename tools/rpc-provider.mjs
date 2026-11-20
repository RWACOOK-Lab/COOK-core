import { FetchRequest, JsonRpcProvider } from "ethers";
import { Agent, EnvHttpProxyAgent, fetch } from "undici";

export function normalizeRpcTimeout(value = 30_000) {
    if (!Number.isSafeInteger(value) || value < 1 || value > 2_147_483_647) {
        throw new Error("rpcTimeoutMs must be a positive integer no greater than 2147483647");
    }
    return value;
}

export class RpcProvider extends JsonRpcProvider {
    #dispatcher;

    constructor(config, options) {
        const timeout = normalizeRpcTimeout(config.rpcTimeoutMs);
        const rpcUrlEnv = config.rpcUrlEnv ?? "RPC URL";
        let endpoint;
        try {
            endpoint = new URL(config.rpcUrl);
        } catch {
            throw new Error(`${rpcUrlEnv} must be a valid HTTP(S) URL`);
        }
        if (endpoint.protocol !== "http:" && endpoint.protocol !== "https:") {
            throw new Error(`${rpcUrlEnv} must be a valid HTTP(S) URL`);
        }
        if (config.loopbackOnly && (endpoint.protocol !== "http:" || endpoint.hostname !== "127.0.0.1"
            || endpoint.username || endpoint.password)) {
            throw new Error(`${rpcUrlEnv} must be a direct HTTP loopback endpoint`);
        }

        let dispatcher;
        try {
            dispatcher = config.loopbackOnly ? new Agent() : new EnvHttpProxyAgent();
        } catch {
            throw new Error("Invalid HTTP_PROXY or HTTPS_PROXY configuration");
        }
        const username = decodeURIComponent(endpoint.username);
        const password = decodeURIComponent(endpoint.password);
        endpoint.username = "";
        endpoint.password = "";
        const request = new FetchRequest(endpoint.toString());
        if (username || password) request.setCredentials(username, password);
        request.timeout = timeout;
        request.getUrlFunc = async (req, cancelSignal) => {
            const cancellation = new AbortController();
            cancelSignal?.addListener(() => cancellation.abort());
            const deadline = AbortSignal.timeout(req.timeout);
            try {
                if (req.credentials && !req.allowInsecureAuthentication && endpoint.protocol !== "https:") {
                    throw Object.assign(new Error("insecure RPC authentication"), { code: "UNSUPPORTED_OPERATION" });
                }
                const response = await fetch(req.url, {
                    dispatcher,
                    method: req.method,
                    headers: req.headers,
                    body: req.body,
                    redirect: "error",
                    signal: AbortSignal.any([deadline, cancellation.signal])
                });
                if (!response.ok) {
                    await response.body?.cancel();
                    throw Object.assign(new Error("RPC HTTP error"), { code: `HTTP_${response.status}` });
                }
                return {
                    statusCode: response.status,
                    statusMessage: response.statusText,
                    headers: Object.fromEntries(response.headers),
                    body: new Uint8Array(await response.arrayBuffer())
                };
            } catch (error) {
                const candidate = error.code ?? error.cause?.code;
                const code = deadline.aborted ? "TIMEOUT"
                    : /^[A-Z][A-Z0-9_]{0,63}$/.test(candidate) ? candidate : "NETWORK_ERROR";
                throw Object.assign(new Error(
                    `RPC request failed (${code}); check ${rpcUrlEnv}, HTTPS_PROXY and NO_PROXY`
                ), { code });
            }
        };
        super(request, undefined, { staticNetwork: true, ...options });
        this.#dispatcher = dispatcher;
    }

    destroy() {
        super.destroy();
        return this.#dispatcher.destroy();
    }
}

export function createRpcProvider(config, options = {}) {
    return new RpcProvider(config, options);
}
