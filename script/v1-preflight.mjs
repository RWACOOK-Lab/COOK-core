import { loadFixture, localProvider, preflight } from "../tools/v1-fixture.mjs";
import { routerClients, verifyUpstreamQuotes } from "../tools/v1-router.mjs";

const provider = localProvider();
try {
    const fixture = loadFixture();
    const record = await preflight(provider, fixture);
    record.quotes = await verifyUpstreamQuotes(provider, fixture, record, routerClients(provider, fixture));
    console.log(JSON.stringify(record, (_, v) => typeof v === "bigint" ? v.toString() : v, 2));
} catch (error) {
    console.error("Fork preflight failed", error.code ?? error.name,
        error.code === "ERR_ASSERTION" ? error.message : (error.shortMessage ?? "").replace(/https?:\/\/\S+/g, "[RPC endpoint redacted]"));
    process.exitCode = 1;
} finally {
    provider.destroy();
}
