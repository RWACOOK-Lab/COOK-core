// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

library NetworkConfig {
    uint256 internal constant BSC_CHAIN_ID = 56;
    uint256 internal constant SEPOLIA_CHAIN_ID = 11_155_111;

    address internal constant BSC_POOL_MANAGER = 0x28e2Ea090877bF75740558f6BFB36A5ffeE9e9dF;
    address internal constant SEPOLIA_POOL_MANAGER = 0xE03A1074c86CFeDd5C142C4F04F1a1536e203543;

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
        if (chainId == SEPOLIA_CHAIN_ID) {
            return Deployment({
                poolManager: SEPOLIA_POOL_MANAGER,
                positionManager: 0x429ba70129df741B2Ca2a85BC3A2a3328e5c09b4,
                stateView: 0xE1Dd9c3fA50EDB962E442f60DfBc432e24537E4C,
                quoter: 0x61B3f2011A92d183C7dbaDBdA940a7555Ccf9227,
                universalRouter: 0x7DfD4F31be6814D2906BDE155c3e1B146EAc1468,
                permit2: 0x000000000022D473030F116dDEE9F6B43aC78BA3,
                wrappedNative: 0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14,
                forkBlock: 11_711_072,
                forkBlockHash: 0xb3a8ac84aa569847940638bc1aa90aa6ad605111ed4f39dff1ad243673948075,
                poolManagerRuntimeHash: 0x09930125a49f5b95caf8052991cc14d1240dca8b43f42b899115b86867e4bce1,
                positionManagerRuntimeHash: 0xcffd746f78c2b50aafd19076bbe9c48f14446e5248fc5d76b9b4896610e51aab,
                stateViewRuntimeHash: 0xaaed3db8eb8ebde8014ce4c8a3938496687f4c6374e17a7d735288f6c65ceb9e,
                quoterRuntimeHash: 0xf481a751ac453d40c46d12360b85b05472028c1b113ab63749d69a5f8b0e47d1,
                universalRouterRuntimeHash: 0xc246ba93f1265ad63a06c9cdf895852e120e14f6283ce5d6cdc7e3ae5a6d035a,
                permit2RuntimeHash: 0x96d9f5c3f0fb0423426b7f970186235b7347027f4e5c19c40c412b7d97fc3751
            });
        }
        revert UnsupportedChain(chainId);
    }
}
