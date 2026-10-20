export function deploymentErrorSummary(error, environment = process.env) {
    let message = typeof error?.shortMessage === "string" ? error.shortMessage
        : typeof error?.message === "string" ? error.message : "Unknown deployment error";
    for (const name of ["COOK_DEPLOYER_PRIVATE_KEY", "BSC_TESTNET_RPC_URL"]) {
        const value = environment[name];
        if (typeof value === "string" && value !== "") {
            message = message.replaceAll(value, "[redacted]");
        }
    }
    message = message.replace(/https?:\/\/[^\s"'<>]+/gi, "[redacted URL]")
        .replace(/0x[0-9a-f]{64,}/gi, "[redacted hex]").slice(0, 1000);
    return {
        message,
        ...(typeof error?.code === "string" && error.code.trim() === error.code
            && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code)
            ? { code: error.code } : {})
    };
}
