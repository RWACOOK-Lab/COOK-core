.PHONY: up down delete toolchain fmt lint build abi abi-check test subgraph-check fork-test reconcile deploy-plan ci ci-core

FORK_MODE ?= full
RUN_DIR ?=
DEPLOY_CONFIG ?=
TOOLS = docker compose run --rm --no-deps -T
WALLET1 = -e COOK_TEST_USER1_PRIVATE_KEY
FORK_ENV = -e BSC_RPC_URL $(WALLET1) -e COOK_TEST_USER2_PRIVATE_KEY -e COOK_TEST_USER3_PRIVATE_KEY

up:
	docker compose up -d --build --wait

down:
	docker compose down --remove-orphans

delete:
	docker compose down -v --remove-orphans

toolchain:
	./tools/check-toolchain.sh

fmt:
	forge fmt --check

lint:
	forge lint src --severity high --deny warnings --report-unused-suppressions

build:
	forge build src --sizes

abi:
	./tools/export-abis.sh

abi-check:
	./tools/check-abis.sh

test:
	forge test --offline --summary
	npm test

subgraph-check:
	$(TOOLS) --build mapping

fork-test:
	@set -eu; \
	mode="$(FORK_MODE)"; run="$(RUN_DIR)"; \
	case "$$mode" in \
		full|routes|p09) test -z "$$run"; mkdir -p temp; run=$$(mktemp -d temp/cook-v1-run-XXXXXX); \
			docker compose up -d --build --wait anvil ;; \
		resume|retry) test -n "$$run"; docker compose up -d --no-recreate --wait anvil ;; \
		*) echo "FORK_MODE must be full, routes, resume, retry or p09" >&2; exit 1 ;; \
	esac; \
	echo "Cook V1 fork evidence $$run"; \
	if [ "$$mode" != retry ]; then $(TOOLS) $(FORK_ENV) tools node script/v1-fork.mjs "$$run" "$$mode"; fi; \
	if [ "$$mode" = routes ] || [ "$$mode" = p09 ]; then exit 0; fi; \
	if [ "$$mode" = retry ] && ! jq -e '.scope == "onchain"' "$$run/result.json" >/dev/null; then \
		echo "Retry requires a completed on-chain stage. Preserve this run and see README for interrupted maintenance." >&2; exit 1; \
	fi; \
	docker compose up -d --no-recreate --wait graph; \
	$(TOOLS) tools node script/v1-reconcile.mjs "$$run" --deploy; \
	docker compose restart graph; \
	docker compose up -d --no-recreate --wait graph; \
	$(TOOLS) tools node script/v1-reconcile.mjs "$$run" --after-restart; \
	$(TOOLS) $(WALLET1) tools node script/v1-replay.mjs "$$run"; \
	$(TOOLS) tools node script/v1-reconcile.mjs "$$run" --complete

reconcile:
	$(TOOLS) tools node script/v1-reconcile.mjs "$(RUN_DIR)" --check

deploy-plan:
	@test -f "$(DEPLOY_CONFIG)" || { echo "Set DEPLOY_CONFIG to an explicit V1 deployment YAML" >&2; exit 1; }
	$(TOOLS) -v "$(abspath $(DEPLOY_CONFIG)):/cook/deployment-plan.yaml:ro" tools node script/v1-deploy-plan.mjs /cook/deployment-plan.yaml

ci:
	$(TOOLS) --build ci
	$(MAKE) subgraph-check

ci-core: toolchain verify-deps fmt lint build abi-check test

include tools/dependencies.mk

# Public release commands are independent of the local fork/indexer containers.
RELEASE_ENV = -e COOK_CHAIN_ID -e COOK_GRAPH_NETWORK -e COOK_RPC_URL -e BSC_RPC_URL -e BSC_TESTNET_RPC_URL
RELEASE_CONFIG ?= deployment/settings.local.yaml
.PHONY: deploy-check deploy-preview deploy subgraph-render subgraph-release-build
deploy-check:
	$(TOOLS) --build $(RELEASE_ENV) release node script/v1-deploy.mjs --check --config "$(RELEASE_CONFIG)"

deploy-preview:
	$(TOOLS) --build $(RELEASE_ENV) release node script/v1-deploy.mjs --config "$(RELEASE_CONFIG)"

deploy:
	$(TOOLS) --build $(RELEASE_ENV) -e COOK_DEPLOYER_PRIVATE_KEY release node script/v1-deploy.mjs --broadcast --config "$(RELEASE_CONFIG)"

subgraph-render:
	$(TOOLS) --build -e COOK_CHAIN_ID -v "$(CURDIR)/subgraph/v1:/cook/subgraph/v1" release-graph node subgraph/v1/render.mjs

subgraph-release-build:
	$(TOOLS) --build -e COOK_CHAIN_ID release-graph sh -ec 'node subgraph/v1/render.mjs; cd subgraph/v1; export PATH="/cook/subgraph/node_modules/.bin:$$PATH" npm_config_offline=true; gnd codegen subgraph.yaml --output-dir generated; gnd build subgraph.yaml --output-dir "/cook/deployment/$$COOK_CHAIN_ID/subgraph"; cd /cook; node subgraph/v1/goldsky.mjs'

ROUTE_CONFIG ?= deployment/route.local.yaml
ROUTE_FIXTURE ?= demo
ROUTE_ROUND ?= round-1
TESTNET_ROUTE = node script/v1-testnet-route.mjs --config "$(ROUTE_CONFIG)" --fixture "$(ROUTE_FIXTURE)" --round "$(ROUTE_ROUND)"
CHAPEL_ENV = -e COOK_CHAIN_ID -e COOK_GRAPH_NETWORK -e COOK_RPC_URL -e BSC_TESTNET_RPC_URL
.PHONY: testnet-router-prepare testnet-route-setup testnet-route-quote testnet-route-trade
testnet-router-prepare:
	$(TOOLS) --build release node script/v1-testnet-route.mjs prepare-router

testnet-route-setup:
	$(TOOLS) --build $(CHAPEL_ENV) -e COOK_TEST_USER1_PRIVATE_KEY release $(TESTNET_ROUTE) setup --broadcast

testnet-route-quote:
	$(TOOLS) --build $(CHAPEL_ENV) release $(TESTNET_ROUTE) roundtrip

testnet-route-trade:
	$(TOOLS) --build $(CHAPEL_ENV) -e COOK_TEST_USER1_PRIVATE_KEY release $(TESTNET_ROUTE) roundtrip --broadcast
