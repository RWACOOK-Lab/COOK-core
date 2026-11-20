NPM_CACHE ?= /tmp/cook-core-npm-cache
NPM_CI = env -u BSC_RPC_URL -u COOK_TEST_USER1_PRIVATE_KEY -u COOK_TEST_USER2_PRIVATE_KEY -u COOK_TEST_USER3_PRIVATE_KEY npm --userconfig=/dev/null ci --cache "$(NPM_CACHE)" --ignore-scripts --no-audit --registry=https://registry.npmjs.org

.PHONY: deps deps-solidity deps-root deps-subgraph verify-deps
deps: deps-solidity deps-root deps-subgraph

deps-solidity:
	@test -d lib/forge-std || forge install foundry-rs/forge-std@77041d2ce690e692d6e03cc812b57d1ddaa4d505 --no-git
	@test -d lib/v4-core || forge install Uniswap/v4-core@e50237c43811bd9b526eff40f26772152a42daba --no-git
	@test -d lib/v4-periphery || forge install Uniswap/v4-periphery@26dd1463283d171774d7dabb0de00c682333728d --no-git
	@test -d lib/solmate || forge install transmissions11/solmate@c93f7716c9909175d45f6ef80a34a650e2d24e56 --no-git
	@./tools/check-dependencies.sh

deps-root:
	@$(NPM_CI)

deps-subgraph:
	@$(NPM_CI) --prefix subgraph

verify-deps:
	./tools/check-dependencies.sh
