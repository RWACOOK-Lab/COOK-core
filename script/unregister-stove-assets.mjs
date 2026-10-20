#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
    manageConfiguredAssets,
    normalizeRegistrationConfig
} from "./register-stove-assets.mjs";
import { deploymentErrorSummary } from "../tools/deployment-error.mjs";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPOSITORY_ROOT = path.resolve(path.dirname(SCRIPT_PATH), "..");
const DEFAULT_CONFIG = "deploy/stove-assets-unregister.json";

export function parseUnregisterArguments(argv) {
    let configPath = DEFAULT_CONFIG;
    let configured = false;
    for (let index = 0; index < argv.length; ++index) {
        const argument = argv[index];
        if (argument !== "--config") throw new Error(`unknown argument ${argument}`);
        if (configured) throw new Error("--config can only be specified once");
        const value = argv[++index];
        if (typeof value !== "string" || value.trim() === "" || value.startsWith("--")) {
            throw new Error("--config requires a file path");
        }
        configPath = value;
        configured = true;
    }
    return configPath;
}

export async function runUnregisterAssets(configPath = DEFAULT_CONFIG, environment = process.env) {
    const absolute = path.resolve(REPOSITORY_ROOT, configPath);
    const raw = JSON.parse(await readFile(absolute, "utf8"));
    if (raw?.operation !== "unregister") {
        throw new Error("unregister config operation must be unregister");
    }
    return manageConfiguredAssets(normalizeRegistrationConfig(raw, environment));
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === SCRIPT_PATH) {
    Promise.resolve()
        .then(() => runUnregisterAssets(parseUnregisterArguments(process.argv.slice(2))))
        .catch((error) => {
            console.error(`Asset removal failed: ${deploymentErrorSummary(error).message}`);
            process.exitCode = 1;
        });
}
