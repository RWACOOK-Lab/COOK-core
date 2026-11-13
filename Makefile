.PHONY: toolchain deps verify-deps fmt lint build abi abi-check test official-fork-test official-fork-test-archive deploy-test deploy-core deploy-uni stove-assets stove-assets-unregister stove-verify anvil-smoke fork-test stove-fork-test stove-fork-test-all ci

NPM_CACHE ?= /tmp/cook-core-npm-cache
DEPLOY_CONFIG ?= deploy/config.yaml
UNI_DEPLOY_CONFIG ?= deploy/uniswap-v4.yaml
STOVE_ASSETS_CONFIG ?= deploy/stove-assets.json
STOVE_ASSETS_UNREGISTER_CONFIG ?= deploy/stove-assets-unregister.json
STOVE_FORK_CONFIG ?= deploy/stove-fork.yaml
STOVE_VERIFICATION_CONFIG ?= deploy/stove-verification.yaml
STOVE_FIXTURE ?=
STOVE_TICKER ?=
QUICK_TRADE_CONFIG ?= deploy/quick-trade-testnet.yaml

toolchain:
	./tools/check-toolchain.sh

deps:
	@test -d lib/forge-std || forge install foundry-rs/forge-std@77041d2ce690e692d6e03cc812b57d1ddaa4d505 --no-git
	@test -d lib/v4-core || forge install Uniswap/v4-core@e50237c43811bd9b526eff40f26772152a42daba --no-git
	@test -d lib/v4-periphery || forge install Uniswap/v4-periphery@26dd1463283d171774d7dabb0de00c682333728d --no-git
	@test -d lib/solmate || forge install transmissions11/solmate@c93f7716c9909175d45f6ef80a34a650e2d24e56 --no-git
	@./tools/check-dependencies.sh
	@npm ci --cache "$(NPM_CACHE)"

verify-deps:
	./tools/check-dependencies.sh

fmt:
	forge fmt --check

lint:
	forge lint src --severity high --deny warnings --report-unused-suppressions

build:
	forge build --sizes --skip test

abi:
	./tools/export-abis.sh

abi-check:
	bash ./tools/check-abis.sh

test:
	forge test --no-match-path 'test/fork/*' -vv
	python3 -m unittest discover -s test -p '*_test.py'
	npm run test:deploy

official-fork-test:
	forge test --match-path test/fork/OfficialDeploymentFork.t.sol --match-test test_bscLatestDeployment -vv

official-fork-test-archive:
	forge test --match-path test/fork/OfficialDeploymentFork.t.sol --match-test test_bscFixedDeployment -vv

deploy-test:
	npm run test:deploy

deploy-core:
	@set -a; . ./.env; set +a; node script/deploy-core.mjs --config "$(DEPLOY_CONFIG)"

.PHONY: deploy-quick-trade-plan quick-trade-fork quick-trade-plan deploy-quick-trade
quick-trade-plan:
	@set -a; . ./.env; set +a; node script/deploy-quick-trade-configured.mjs --config "$(QUICK_TRADE_CONFIG)"

deploy-quick-trade:
	@set -a; . ./.env; set +a; node script/deploy-quick-trade-configured.mjs --config "$(QUICK_TRADE_CONFIG)" --broadcast

deploy-quick-trade-plan:
	@set -a; . ./.env; set +a; node script/deploy-quick-trade.mjs $(ARGS)

quick-trade-fork:
	@set -a; . ./.env; set +a; node script/quick-trade-fork.mjs $(ARGS)

stove-verify:
	@set -a; . ./.env; set +a; node script/verify-stove.mjs --config "$(STOVE_VERIFICATION_CONFIG)"

deploy-uni:
	@set -a; . ./.env; set +a; node script/deploy-uni.mjs --config "$(UNI_DEPLOY_CONFIG)"

stove-assets:
	@set -a; . ./.env; set +a; node script/register-stove-assets.mjs --config "$(STOVE_ASSETS_CONFIG)"

stove-assets-unregister:
	@set -a; . ./.env; set +a; node script/unregister-stove-assets.mjs --config "$(STOVE_ASSETS_UNREGISTER_CONFIG)"

anvil-smoke:
	./tools/anvil-smoke.sh

fork-test:
	T02_DEPLOY_CONFIG="$(DEPLOY_CONFIG)" ./script/run-fork-test.sh

stove-fork-test:
	@set -a; . ./.env; set +a; node script/stove-fork-lifecycle.mjs --config "$(STOVE_FORK_CONFIG)" $(if $(STOVE_FIXTURE),--fixture "$(STOVE_FIXTURE)") $(if $(STOVE_TICKER),--ticker "$(STOVE_TICKER)")

stove-fork-test-all:
	@set -a; . ./.env; set +a; node script/stove-fork-lifecycle.mjs --config "$(STOVE_FORK_CONFIG)" --all $(if $(STOVE_FIXTURE),--fixture "$(STOVE_FIXTURE)") $(if $(STOVE_TICKER),--ticker "$(STOVE_TICKER)")

ci: toolchain deps fmt lint build abi-check test anvil-smoke
