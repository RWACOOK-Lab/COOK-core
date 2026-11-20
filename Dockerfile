FROM scratch AS verified-libs
FROM ghcr.io/foundry-rs/foundry:v1.8.3 AS foundry
FROM node:22.23.4-bookworm-slim AS subgraph-tools
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
RUN set -eu; \
    case "$TARGETARCH" in \
      amd64) arch=x86_64; digest=c9387e68c839f7262187f204f673275f71e2c67b63b2ab2a1217ac515f965c2d ;; \
      arm64) arch=aarch64; digest=2e8b6e388da9f1bfbd42c394880f6789ce568d1a76e1542d72050e83834a0ab8 ;; \
      *) exit 1 ;; \
    esac; \
    curl --fail --silent --show-error --location --retry 3 --retry-all-errors \
      "https://github.com/graphprotocol/graph-node/releases/download/v0.45.0/gnd-linux-$arch.gz" -o /tmp/gnd.gz; \
    printf '%s  /tmp/gnd.gz\n' "$digest" | sha256sum -c -; \
    gzip -dc /tmp/gnd.gz > /usr/local/bin/gnd; chmod +x /usr/local/bin/gnd; rm /tmp/gnd.gz
WORKDIR /cook
COPY subgraph/package*.json subgraph/
RUN npm ci --prefix subgraph --ignore-scripts --no-audit --registry=https://registry.npmjs.org

FROM subgraph-tools AS graph-release
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --registry=https://registry.npmjs.org
COPY abi/ abi/
COPY subgraph/ subgraph/
COPY deployment/stove-gateways.json deployment/
COPY tools/stove-gateways.mjs tools/
ENV npm_config_offline=true

FROM graph-release AS mapping
RUN apt-get update && apt-get install -y --no-install-recommends libpq5 \
    && rm -rf /var/lib/apt/lists/*
RUN curl --fail --silent --show-error --location --retry 3 --retry-all-errors \
      https://github.com/LimeChain/matchstick/releases/download/0.6.0/binary-linux-22 -o /usr/local/bin/matchstick \
    && printf '%s  /usr/local/bin/matchstick\n' e11131536716f2a6daaa242beb7c3f89784017ba2a73128fcf80027296e80c85 | sha256sum -c - \
    && chmod +x /usr/local/bin/matchstick
CMD ["npm", "--prefix", "subgraph", "run", "check"]

FROM subgraph-tools AS tools
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources \
    && apt-get -o Acquire::Retries=2 update && apt-get -o Acquire::Retries=2 install -y --no-install-recommends bash git make jq python3 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=foundry /usr/local/bin/forge /usr/local/bin/cast /usr/local/bin/anvil /usr/local/bin/
COPY package.json package-lock.json foundry.toml remappings.txt ./
COPY tools/check-dependencies.sh tools/dependencies.mk tools/
RUN --mount=from=verified-libs,target=/verified,readonly \
    if [ -d /verified/v4-core ]; then mkdir -p lib && cp -a /verified/. lib/; fi \
    && make -f tools/dependencies.mk deps-solidity deps-root
COPY . .
RUN forge build src --sizes && forge build test/v1/Execution.t.sol script/V1DeployPreview.sol lib/v4-periphery/src/lens/V4Quoter.sol
CMD ["make", "test"]
