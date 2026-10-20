import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";

// Compile-time imports do not register ABIs in graph-node. Every executing data source must
// declare the contracts used by its handlers, including calls made through shared helpers.
const source = readFileSync(new URL("../subgraph.template.yaml", import.meta.url), "utf8");
const manifest = parse(source.replace(/\{\{\w+\}\}/g, "1"));
const mappings = new Map(
  [...manifest.dataSources, ...manifest.templates].map((entry) => [entry.name, entry.mapping])
);

for (const [name, required] of Object.entries({
  CookFactory: ["CookFactory", "CookCore", "CookToken", "ERC20"],
  CookCore: ["CookCore", "ERC20"],
  CookAssetRegistry: ["CookAssetRegistry", "CookCore", "ERC20"],
  PoolManager: ["PoolManager", "CookCore"],
  CookStoveGateway: ["CookStoveGateway"],
  CookToken: ["CookToken", "CookCore"]
})) {
  test(`${name} declares runtime ABIs including shared calls`, () => {
    const actual = new Set(mappings.get(name).abis.map((entry) => entry.name));
    for (const abi of required) assert.ok(actual.has(abi), `${name} missing ${abi}`);
  });
}

test("entity declarations include cross-source writes", () => {
  for (const [name, required] of Object.entries({
    CookFactory: ["Market", "Pool", "Holder", "PendingMarket", "FeeRecipientChange", "IssuanceFeeClaim"],
    CookCore: ["Holder", "PendingMarket"],
    PoolManager: ["MarketDayData", "MarketHourData", "PendingMarket", "LiquidityChange"],
    CookStoveGateway: ["StoveGateway", "StoveGatewayAsset", "StoveAssetSupportChange", "StoveTrade"]
  })) {
    const entities = new Set(mappings.get(name).entities);
    for (const entity of required) assert.ok(entities.has(entity), `${name} missing ${entity}`);
  }
});

test("event signatures match packaged ABIs", () => {
  for (const mapping of mappings.values()) {
    const events = mapping.abis.flatMap(({ file }) => {
      const abi = JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"));
      return abi.filter((item) => item.type === "event");
    });
    for (const handler of mapping.eventHandlers) {
      assert.ok(events.some((event) => {
        const inputs = event.inputs.map((input) => `${input.indexed ? "indexed " : ""}${input.type}`);
        return `${event.name}(${inputs.join(",")})` === handler.event;
      }), `ABI mismatch for ${handler.event}`);
    }
  }
});


test("Gateway trade handler requests receipts for verified Router fees", () => {
  const trade = mappings.get("CookStoveGateway").eventHandlers.find(handler => handler.handler === "handleStoveTradeExecuted");
  assert.equal(trade.receipt, true);
});
