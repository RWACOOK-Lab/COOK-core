#!/usr/bin/env bash
set -euo pipefail

hash_tree() {
    local root="$1"
    {
        find "${root}" -type f ! -path '*/.git/*' ! -name '.git' ! -name '.env' ! -name '.DS_Store' -print | LC_ALL=C sort
        find "${root}" -type f ! -path '*/.git/*' ! -name '.git' ! -name '.env' ! -name '.DS_Store' -print \
            | LC_ALL=C sort \
            | git hash-object --stdin-paths
    } | shasum -a 256 | awk '{print $1}'
}

check_tree() {
    local directory="$1"
    local revision="$2"
    local expected="$3"

    if [[ ! -d "${directory}" ]]; then
        echo "Missing dependency ${directory} (${revision}). Run make deps." >&2
        exit 1
    fi

    local actual
    actual="$(hash_tree "${directory}")"
    if [[ "${actual}" != "${expected}" ]]; then
        echo "Dependency mismatch: ${directory}" >&2
        echo "Expected revision ${revision} with tree hash ${expected}." >&2
        echo "Actual tree hash: ${actual}." >&2
        exit 1
    fi
}

check_tree \
    "lib/forge-std" \
    "77041d2ce690e692d6e03cc812b57d1ddaa4d505" \
    "1800a1fe500c030f0220569d2efdf8e1d3253f613c91f6cc10e05cb837d5d471"
check_tree \
    "lib/v4-core" \
    "e50237c43811bd9b526eff40f26772152a42daba" \
    "2a7382f91f3bc2a8274c2bef28d85b582a367aa0e9d0f1d24c4e91ee5d6752e3"
check_tree \
    "lib/v4-periphery" \
    "26dd1463283d171774d7dabb0de00c682333728d" \
    "b4536f33145e407f669484f558e1ff726642f73bfec0df0c8c49a5ead2b8e9b5"
check_tree \
    "lib/solmate" \
    "c93f7716c9909175d45f6ef80a34a650e2d24e56" \
    "a3dfa98e70313d872e9cce6d33dc264770ccaf010e0ef13f1e5ca3d0402fc35a"
