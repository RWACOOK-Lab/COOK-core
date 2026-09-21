#!/usr/bin/env bash
set -euo pipefail

hash_tree() {
    local root="$1"
    {
        find "${root}" -type f ! -path '*/.git/*' ! -name '.DS_Store' -print | LC_ALL=C sort
        find "${root}" -type f ! -path '*/.git/*' ! -name '.DS_Store' -print \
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
    "68d818ac3577573a5afa8c1116122e9fa7340b1f20de05056689a9ce5fadce20"
check_tree \
    "lib/v4-periphery" \
    "26dd1463283d171774d7dabb0de00c682333728d" \
    "0d673243f35dc2693d71e6bfbcac409cd3792640c44c392e5da4257788feb074"
check_tree \
    "lib/solmate" \
    "c93f7716c9909175d45f6ef80a34a650e2d24e56" \
    "19f3b36a7f0983e4bfd4d0233a7196f907e363337f68c1befab781adf584097c"
