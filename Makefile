.PHONY: toolchain deps verify-deps fmt lint build abi abi-check test deploy-test deploy-core deploy-core-fork-test stove-assets anvil-smoke t02-fork d08-fork ci

NPM_CACHE ?= /tmp/cook-core-npm-cache
DEPLOY_CONFIG ?= deploy/config.yaml
STOVE_ASSETS_CONFIG ?= deploy/stove-assets.json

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
	forge test -vv
	python3 -m unittest discover -s test -p '*_test.py'
	npm run test:deploy

deploy-test:
	npm run test:deploy

deploy-core:
	@set -a; . ./.env; set +a; node script/deploy-core.mjs --config "$(DEPLOY_CONFIG)"

deploy-core-fork-test:
	./script/run-deploy-core-sepolia-fork.sh

stove-assets:
	@set -a; . ./.env; set +a; node script/register-stove-assets.mjs --config "$(STOVE_ASSETS_CONFIG)"

anvil-smoke:
	./tools/anvil-smoke.sh

t02-fork:
	./script/run-t02-sepolia-fork.sh

d08-fork:
	./script/run-d08-sepolia-fork.sh

ci: toolchain deps fmt lint build abi-check test anvil-smoke
