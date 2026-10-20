// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

library NetworkConfig {
    uint256 internal constant BSC_CHAIN_ID = 56;

    address internal constant BSC_POOL_MANAGER = 0x28e2Ea090877bF75740558f6BFB36A5ffeE9e9dF;

    struct Deployment {
        address poolManager;
        address positionManager;
        address stateView;
        address quoter;
        address universalRouter;
        address permit2;
        address wrappedNative;
        uint64 forkBlock;
        bytes32 forkBlockHash;
        bytes32 poolManagerRuntimeHash;
        bytes32 positionManagerRuntimeHash;
        bytes32 stateViewRuntimeHash;
        bytes32 quoterRuntimeHash;
        bytes32 universalRouterRuntimeHash;
        bytes32 permit2RuntimeHash;
    }

    error UnsupportedChain(uint256 chainId);

    function poolManager(uint256 chainId) internal pure returns (address) {
        return deployment(chainId).poolManager;
    }

    function deployment(uint256 chainId) internal pure returns (Deployment memory config) {
        if (chainId == BSC_CHAIN_ID) {
            return Deployment({
                poolManager: BSC_POOL_MANAGER,
                positionManager: 0x7A4a5c919aE2541AeD11041A1AEeE68f1287f95b,
                stateView: 0xd13Dd3D6E93f276FAfc9Db9E6BB47C1180aeE0c4,
                quoter: 0x9F75dD27D6664c475B90e105573E550ff69437B0,
                universalRouter: 0x8B844f885672f333Bc0042cB669255f93a4C1E6b,
                permit2: 0x000000000022D473030F116dDEE9F6B43aC78BA3,
                wrappedNative: 0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c,
                forkBlock: 122_065_116,
                forkBlockHash: 0x9bf0b6ce70492d29d48f92248c6fc321765e895547f0f3488b82bef1c75c55fb,
                poolManagerRuntimeHash: 0x48752321ee7abf0d2a17c30679df9a1ddd14dc75d28b26e2509b76396145a005,
                positionManagerRuntimeHash: 0x07867576e9a6a0fdcead21a487dce04eae6161fb350edc8c56954c09fa015ef0,
                stateViewRuntimeHash: 0x5bbb9e82e49709fea04b2f873a6ad149a983ddf7eafc86f0fe79ad0a8c512d2b,
                quoterRuntimeHash: 0xaa14bdb3b2246fb3d795e19c7ca78e8908539f593344b9ff971ce3bdf2d06d08,
                universalRouterRuntimeHash: 0x080335c24226d69ac77599e549142816c09dc99e206a0e7bb977d8ceb4472f31,
                permit2RuntimeHash: 0x48774d936722dd7002887f307f58bcddb3eeabad39149e7dcb5c08e4ebe3310f
            });
        }
        revert UnsupportedChain(chainId);
    }
}
