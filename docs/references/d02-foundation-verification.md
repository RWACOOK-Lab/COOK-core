# D02｜Uniswap V4 底座与工具版本核验

核验日期：2026-09-16（Asia/Shanghai）。本记录只使用 Uniswap、Foundry、BNB Chain 的官方文档/仓库，以及目标链 RPC 和官方区块浏览器。它固定 E01 的技术基线，不代表已完成公共网广播，也不替代发布前重新核验。

## 1. 固定结论

1. E01 的本地 V4 Core 固定为 [`v4-core` `v4.0.0`](https://github.com/Uniswap/v4-core/releases/tag/v4.0.0)，commit `e50237c43811bd9b526eff40f26772152a42daba`。Sepolia 与 BSC 的官方 PoolManager 都能由该版本、官方编译设置和本链 immutable 地址逐字节重现。
2. 官方链上 PositionManager 的可重现源码固定为 [`v4-periphery` commit `26dd1463283d171774d7dabb0de00c682333728d`](https://github.com/Uniswap/v4-periphery/commit/26dd1463283d171774d7dabb0de00c682333728d)，不是当前 `main`。它的 gitlink 固定旧 Core `b619b6718e31aa5b4fa0286520c455ceb950276d` 与 Permit2 `cc56ad0f3439c502c246fc5cfcc3db92bb8b7219`；因此不得用 `main` 或 Core `v4.0.0` 的未填 immutable 产物冒充 PositionManager 的链上字节码。
3. COOK 自有合约统一使用 Solidity `0.8.26`、`evm_version = "cancun"`、`via_ir = true`、`optimizer_runs = 44_444_444`、`bytecode_hash = "none"` 作为 E01 基线。这与 Core `v4.0.0` 的 [`foundry.toml`](https://github.com/Uniswap/v4-core/blob/v4.0.0/foundry.toml) 一致；不要把 PositionManager 的专用 `30_000` runs 套到所有 COOK 合约。
4. Foundry 固定为当前最新稳定版 [`v1.8.3`](https://github.com/foundry-rs/foundry/releases/tag/v1.8.3)，tag commit `cae51ad458f6abb64852b7709eb784352429825d`。本地门禁和任何外部流水线都应显式安装同一版本，不使用 nightly，也不运行会静默漂移到新 stable 的裸 `foundryup`。`tools/check-toolchain.sh` 会在 `make ci` 开始时拒绝其他版本。Foundry 官方说明支持安装特定版本/commit，并建议校验发布二进制 provenance：[安装文档](https://getfoundry.sh/getting-started/installation)。
5. 固定 fork：Sepolia `11711072`；BSC `122065116`。两者在核验时均通过 `finalized` 标签取得，详细 block hash 见第 7 节。

## 2. 官方部署地址与链上代码证据

地址依据是 [Uniswap V4 官方部署表](https://developers.uniswap.org/docs/protocols/v4/deployments)；其[机器可读版本](https://developers.uniswap.org/deployments.json)生成于 `2026-07-15T22:25:40Z`，来源为 `Uniswap/contracts` commit [`37936185dee7decf681360ec799c124e0e034672`](https://github.com/Uniswap/contracts/commit/37936185dee7decf681360ec799c124e0e034672)。部署或升级脚本必须先校验 `block.chainid`，再按链读取地址，不能假定同名合约跨链同址。

下表的 size 和 `keccak256(runtime)` 均来自固定区块上的 `eth_getCode`，不是浏览器页面抄录。

### Ethereum Sepolia（chain ID 11155111，block 11711072）

| 合约 | 官方地址 | runtime size | runtime keccak256 |
| --- | --- | ---: | --- |
| PoolManager | [`0xE03A1074c86CFeDd5C142C4F04F1a1536e203543`](https://sepolia.etherscan.io/address/0xE03A1074c86CFeDd5C142C4F04F1a1536e203543#code) | 24,009 B | `0x09930125a49f5b95caf8052991cc14d1240dca8b43f42b899115b86867e4bce1` |
| PositionManager | [`0x429ba70129df741B2Ca2a85BC3A2a3328e5c09b4`](https://sepolia.etherscan.io/address/0x429ba70129df741B2Ca2a85BC3A2a3328e5c09b4#code) | 23,877 B | `0xcffd746f78c2b50aafd19076bbe9c48f14446e5248fc5d76b9b4896610e51aab` |
| StateView | [`0xe1dd9c3fa50edb962e442f60dfbc432e24537e4c`](https://sepolia.etherscan.io/address/0xe1dd9c3fa50edb962e442f60dfbc432e24537e4c#code) | 3,531 B | `0xaaed3db8eb8ebde8014ce4c8a3938496687f4c6374e17a7d735288f6c65ceb9e` |
| Quoter | [`0x61b3f2011a92d183c7dbadbda940a7555ccf9227`](https://sepolia.etherscan.io/address/0x61b3f2011a92d183c7dbadbda940a7555ccf9227#code) | 5,820 B | `0xf481a751ac453d40c46d12360b85b05472028c1b113ab63749d69a5f8b0e47d1` |
| Universal Router | [`0x3A9D48AB9751398BbFa63ad67599Bb04e4BdF98b`](https://sepolia.etherscan.io/address/0x3A9D48AB9751398BbFa63ad67599Bb04e4BdF98b#code) | 19,540 B | `0x14f7c9253a5406bafa90cb512f4a2db2a10513886603e7a9b4a2e72329e944f4` |
| Universal Router 2.1.1 | [`0x7dfd4f31be6814d2906bde155c3e1b146eac1468`](https://sepolia.etherscan.io/address/0x7dfd4f31be6814d2906bde155c3e1b146eac1468#code) | 24,546 B | `0xc246ba93f1265ad63a06c9cdf895852e120e14f6283ce5d6cdc7e3ae5a6d035a` |
| ReservesLens | [`0x0000001b173C3bbF3984D417d8614E3eed34865B`](https://sepolia.etherscan.io/address/0x0000001b173C3bbF3984D417d8614E3eed34865B#code) | 14,142 B | `0x157a3174cbad65b8ff57b8fbf94253b58be07398593d7d677e4fd6051e16ca91` |
| Permit2 | [`0x000000000022D473030F116dDEE9F6B43aC78BA3`](https://sepolia.etherscan.io/address/0x000000000022D473030F116dDEE9F6B43aC78BA3#code) | 9,152 B | `0x96d9f5c3f0fb0423426b7f970186235b7347027f4e5c19c40c412b7d97fc3751` |

官方表还列出仅供测试的 PoolSwapTest `0x9b6b46e2c869aa39918db7f52f5557fe577b6eee`（6,950 B，hash `0xf8a61d4430eff587aa3c2fea734e3a5e54125a7e516fe1734b2c3c5f0cf1ac39`）与 PoolModifyLiquidityTest `0x0c478023803a644c94c4ce1c1e7b9a087e411b0a`（6,050 B，hash `0x899b7a14a5be96012801f5beab67c3b9ce76ac5f69dd6fa0bc305b5477f3bbfa`）。它们不是生产路由器。

### BNB Smart Chain（chain ID 56，block 122065116）

| 合约 | 官方地址 | runtime size | runtime keccak256 |
| --- | --- | ---: | --- |
| PoolManager | [`0x28e2ea090877bf75740558f6bfb36a5ffee9e9df`](https://bscscan.com/address/0x28e2ea090877bf75740558f6bfb36a5ffee9e9df#code) | 24,009 B | `0x48752321ee7abf0d2a17c30679df9a1ddd14dc75d28b26e2509b76396145a005` |
| PositionDescriptor | [`0xf0432f360703ec3d33931a8356a75a77d8d380e1`](https://bscscan.com/address/0xf0432f360703ec3d33931a8356a75a77d8d380e1#code) | 1,074 B | `0x7e0d751986a63229b1296ff43fdd06b3d494d9908d3780d537f9371efad1351f` |
| PositionManager | [`0x7a4a5c919ae2541aed11041a1aeee68f1287f95b`](https://bscscan.com/address/0x7a4a5c919ae2541aed11041a1aeee68f1287f95b#code) | 23,877 B | `0x07867576e9a6a0fdcead21a487dce04eae6161fb350edc8c56954c09fa015ef0` |
| StateView | [`0xd13dd3d6e93f276fafc9db9e6bb47c1180aee0c4`](https://bscscan.com/address/0xd13dd3d6e93f276fafc9db9e6bb47c1180aee0c4#code) | 3,531 B | `0x5bbb9e82e49709fea04b2f873a6ad149a983ddf7eafc86f0fe79ad0a8c512d2b` |
| Quoter | [`0x9f75dd27d6664c475b90e105573e550ff69437b0`](https://bscscan.com/address/0x9f75dd27d6664c475b90e105573e550ff69437b0#code) | 5,820 B | `0xaa14bdb3b2246fb3d795e19c7ca78e8908539f593344b9ff971ce3bdf2d06d08` |
| Universal Router | [`0x1906c1d672b88cd1b9ac7593301ca990f94eae07`](https://bscscan.com/address/0x1906c1d672b88cd1b9ac7593301ca990f94eae07#code) | 19,499 B | `0x4899c516cf2f0b82251ab88630a9b326d1a2668855c553f9f5a0ea2de993e63b` |
| Universal Router 2.1.1 | [`0x8b844f885672f333bc0042cb669255f93a4c1e6b`](https://bscscan.com/address/0x8b844f885672f333bc0042cb669255f93a4c1e6b#code) | 24,546 B | `0x080335c24226d69ac77599e549142816c09dc99e206a0e7bb977d8ceb4472f31` |
| ReservesLens | [`0x0000001b173C3bbF3984D417d8614E3eed34865B`](https://bscscan.com/address/0x0000001b173C3bbF3984D417d8614E3eed34865B#code) | 14,142 B | `0x157a3174cbad65b8ff57b8fbf94253b58be07398593d7d677e4fd6051e16ca91` |
| Permit2 | [`0x000000000022D473030F116dDEE9F6B43aC78BA3`](https://bscscan.com/address/0x000000000022D473030F116dDEE9F6B43aC78BA3#code) | 9,152 B | `0x48774d936722dd7002887f307f58bcddb3eeabad39149e7dcb5c08e4ebe3310f` |

同址不代表同 runtime：Permit2 在两链同址但 hash 不同（包含链相关 immutable/domain）；ReservesLens 才是本次观察到的同址同 hash。

## 3. 合约绑定核验

在上述固定区块执行只读 getter，结果如下：

| 检查 | Sepolia | BSC |
| --- | --- | --- |
| `PositionManager.poolManager()` | 本链 `0xE03A…3543` | 本链 `0x28e2…e9df` |
| `Quoter.poolManager()` | 本链 `0xE03A…3543` | 本链 `0x28e2…e9df` |
| `StateView.poolManager()` | 本链 `0xE03A…3543` | 本链 `0x28e2…e9df` |
| `PositionManager.permit2()` | canonical Permit2 | canonical Permit2 |
| `PositionManager.unsubscribeGasLimit()` | `300000` | `300000` |
| `PositionManager.tokenDescriptor()` | `0x12570561f184C7Bf46C7EcA7D937db49861C7e61` | `0xf0432f360703EC3d33931a8356a75A77d8d380e1` |
| `PositionManager.WETH9()` | `0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14` | `0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c` |

E01 的配置启动检查至少应验证：chain ID、所有必用地址代码非空、runtime hash、三个 `poolManager()` 绑定，以及 PositionManager 的 Permit2/WETH9。任一不符立即失败，不能继续部署。

## 4. 源码与字节码如何重现

### PoolManager

- 固定源码：[`v4-core@v4.0.0/src/PoolManager.sol`](https://github.com/Uniswap/v4-core/blob/v4.0.0/src/PoolManager.sol)。
- 固定编译：Solidity `0.8.26+commit.8a97fa7a`，Cancun，via IR，optimizer `44_444_444` runs，`bytecode_hash = none`。
- PoolManager 继承的 `NoDelegateCall.original` 是 immutable，部署地址会被写进 runtime，所以 Sepolia 与 BSC 的正确 runtime hash 本来就不同。使用 `forge build` 产物中的 `deployedBytecode.object` 和 `deployedBytecode.immutableReferences`，把 `original` 填成本链 PoolManager 地址后，两链均与 `eth_getCode` 逐字节完全相同；共同长度 24,009 B。

### PositionManager

- 固定源码：[`v4-periphery@26dd146…/src/PositionManager.sol`](https://github.com/Uniswap/v4-periphery/blob/26dd1463283d171774d7dabb0de00c682333728d/src/PositionManager.sol)。
- 固定编译：该 commit 的 [`foundry.toml`](https://github.com/Uniswap/v4-periphery/blob/26dd1463283d171774d7dabb0de00c682333728d/foundry.toml)指定 Solidity `0.8.26`、Cancun、via IR、无 metadata hash，并对 PositionManager 使用 `30_000` optimizer runs。
- 将 artifact 的 immutableReferences 按链填入 PoolManager、Permit2、`300000`、descriptor、WETH9、chain ID/EIP-712 domain 后，两链均与 `eth_getCode` 逐字节完全相同；共同长度 23,877 B。

建议把下面三层证据全部纳入自动门禁，而不是只依赖区块浏览器的 “verified” 标记：

```bash
cast code "$ADDRESS" --block "$FORK_BLOCK" --rpc-url "$RPC_URL"
cast keccak "$RUNTIME_BYTECODE"
cast call "$PERIPHERY" 'poolManager()(address)' --block "$FORK_BLOCK" --rpc-url "$RPC_URL"
```

然后用固定 revision 的 Forge artifact，按 `immutableReferences` 归一化或填入 immutable 后逐字节比较。直接比较未填 immutable 的模板 hash 会产生假阴性；用 `main` 重新编译则没有可复现性。

## 5. Hook 地址权限位

两链 PoolManager 已精确匹配 `v4.0.0`，因此都采用 [`Hooks.sol`](https://github.com/Uniswap/v4-core/blob/v4.0.0/src/libraries/Hooks.sol)定义的地址最低 14 位（LSB），mask `0x3FFF`：

| bit / mask | 权限 |
| --- | --- |
| `13 / 0x2000` | beforeInitialize |
| `12 / 0x1000` | afterInitialize |
| `11 / 0x0800` | beforeAddLiquidity |
| `10 / 0x0400` | afterAddLiquidity |
| `9 / 0x0200` | beforeRemoveLiquidity |
| `8 / 0x0100` | afterRemoveLiquidity |
| `7 / 0x0080` | beforeSwap |
| `6 / 0x0040` | afterSwap |
| `5 / 0x0020` | beforeDonate |
| `4 / 0x0010` | afterDonate |
| `3 / 0x0008` | beforeSwapReturnsDelta |
| `2 / 0x0004` | afterSwapReturnsDelta |
| `1 / 0x0002` | afterAddLiquidityReturnsDelta |
| `0 / 0x0001` | afterRemoveLiquidityReturnsDelta |

合法性规则：

- 四个 `ReturnsDelta` 位必须同时开启对应动作位，否则 `isValidHookAddress` 返回 false。
- 静态费池的 hook 可以是零地址；非零 hook 必须至少有一个低 14 位，或池使用 dynamic fee。
- dynamic fee sentinel 是 `0x800000`，属于 fee 字段，不是 hook 地址权限位。
- [`PoolManager.initialize`](https://github.com/Uniswap/v4-core/blob/v4.0.0/src/PoolManager.sol#L109-L131)会执行该合法性检查；[`BaseHook`](https://github.com/Uniswap/v4-hooks-public/blob/main/src/base/BaseHook.sol)构造器会把 `getHookPermissions()` 与地址位逐项等值校验。
- Hook 要用 CREATE2 挖 salt，使最终地址低 14 位精确等于声明权限。官方 `v4-hooks-public/test/utils/HookMiner.sol` 虽展示该算法，但文件头为 `SPDX-License-Identifier: UNLICENSED`；不要复制进项目。应独立实现最小矿工或只把它作为不可分发的行为参考，并对最终地址执行构造器/脚本双重校验。

## 6. 许可证边界

以下是源码许可证事实，不构成法律意见：

| 依赖 / 固定 revision | 官方许可证证据 | 对 COOK 的处理 |
| --- | --- | --- |
| `v4-core v4.0.0` | 仓库明确为按文件区分的 [`BUSL-1.1`](https://github.com/Uniswap/v4-core/blob/v4.0.0/licenses/BUSL_LICENSE) 与 [`MIT`](https://github.com/Uniswap/v4-core/blob/v4.0.0/licenses/MIT_LICENSE)；PoolManager、Pool、Position、Lock、CurrencyDelta、CurrencyReserves、NonzeroDeltaCount 为 BUSL，接口、types、Hooks、FullMath 等多为 MIT | 测试可按 BUSL 的 non-production grant 使用本地 PoolManager；生产部署只导入/复制已核验为 MIT 的接口与库。若最终产物包含任何 BUSL 文件，必须在发布前核验当时 Additional Use Grant、Change Date 或取得许可。该版本写明 Change Date 为 `2027-06-15` 与 ENS 指定日期二者较早者。 |
| `v4-periphery 26dd146…` | [`LICENSE`](https://github.com/Uniswap/v4-periphery/blob/26dd1463283d171774d7dabb0de00c682333728d/LICENSE)正文为 MIT，PositionManager 等源文件 SPDX 也是 MIT；但同 commit 的 [`README`](https://github.com/Uniswap/v4-periphery/blob/26dd1463283d171774d7dabb0de00c682333728d/README.md)却写 GPL-2.0 | 这是上游一手资料内部矛盾。E01 只使用 MIT SPDX 的具体文件/ABI，并保存许可证副本；发布前由法务确认，不把整仓笼统标成 MIT 或 GPL。 |
| Permit2 `cc56ad0…` | [`MIT`](https://github.com/Uniswap/permit2/blob/cc56ad0f3439c502c246fc5cfcc3db92bb8b7219/LICENSE) | 可使用固定 ABI/接口；仍保留 notice。 |
| OpenZeppelin `dbb6104…` | [`MIT`](https://github.com/OpenZeppelin/openzeppelin-contracts/blob/dbb6104ce834628e473d2173bbc9d47f81a9eec3/LICENSE) | Core tag 的 gitlink 版本；若 COOK 直接使用 OpenZeppelin，另行固定直接依赖版本，不依赖嵌套副本。 |
| Solmate `4b47a190…` | [`AGPL-3.0`](https://github.com/transmissions11/solmate/blob/4b47a19038b798b4a33d9749d25e570443520647/LICENSE) | Core tag 的嵌套测试依赖。本项目 P0 直接测试依赖另固定为 `c93f7716c9909175d45f6ef80a34a650e2d24e56`；mock/测试可保留并标注，正式 COOK 产物不引入 Solmate，除非完成 AGPL 兼容性评审。 |
| forge-std `1de6eec…` | [Apache-2.0](https://github.com/foundry-rs/forge-std/blob/1de6eecf821de7fe2c908cc48d3ab3dced20717f/LICENSE-APACHE) 或 [MIT](https://github.com/foundry-rs/forge-std/blob/1de6eecf821de7fe2c908cc48d3ab3dced20717f/LICENSE-MIT) | Core tag 的嵌套版本；本项目直接测试依赖固定为 `77041d2ce690e692d6e03cc812b57d1ddaa4d505`。仅测试/脚本，不进入部署 runtime。 |
| `v4-hooks-public` BaseHook | [仓库 MIT](https://github.com/Uniswap/v4-hooks-public/blob/main/LICENSE)，[BaseHook SPDX MIT](https://github.com/Uniswap/v4-hooks-public/blob/main/src/base/BaseHook.sol) | 若采用必须再固定 commit；不要复制其中 UNLICENSED 的 HookMiner。 |

发布包应从 Solidity metadata 的 `sources[*].license` 与最终 dependency lock 生成实际文件清单，而不是只记录顶层仓库许可证。

## 7. 编译/EVM 与固定 fork 策略

Cancun 不是可随意降低的优化选项：V4 Core 使用 EIP-1153 transient storage。BNB Chain 官方 BEP 仓库将 [BEP-343 / EIP-1153](https://github.com/bnb-chain/BEPs)标为 Enabled，官方 BSC changelog 也记录 Tycho(Cancun) 激活与 EIP-1153 支持：[BSC changelog](https://github.com/bnb-chain/bsc/blob/master/CHANGELOG.md)。因此 Sepolia 与当前 BSC 都能执行 Cancun V4；发布前仍必须在固定 BSC fork 执行真实部署字节码和所有 Hook 路径，不能只凭编译成功判断兼容。

| 链 | 固定 block | block hash | UTC 时间 | 证据 |
| --- | ---: | --- | --- | --- |
| Sepolia | `11711072` | `0xb3a8ac84aa569847940638bc1aa90aa6ad605111ed4f39dff1ad243673948075` | 2026-09-15 16:40:00 | [Etherscan block](https://sepolia.etherscan.io/block/11711072) |
| BSC | `122065116` | `0x9bf0b6ce70492d29d48f92248c6fc321765e895547f0f3488b82bef1c75c55fb` | 2026-09-15 16:54:22 | [BscScan block](https://bscscan.com/block/122065116) |

固定规则：

1. `NetworkConfig` 同时记录 block number 与 block hash；fork 测试在固定块完成代码核对后滚动到下一块，再读取前一区块哈希并与上表比较，防止 RPC/链配置错误。
2. RPC 必须是能读取该历史状态的 archive endpoint。核验时 `rpc.sepolia.org` 在本环境对 POST 返回 HTTP 404；Sepolia 改用历史可读公共 RPC。BSC 官方 public endpoint 能取 `finalized` 头，但随后对这个历史块返回 `missing trie node`，最终用 archive RPC 完成同一区块的代码与 getter 核验。由此不能把免费 public RPC 的可用性当验收条件。
3. 默认测试永远固定上述区块；需要观察新部署/新硬分叉时，通过单独变更更新 block、hash、全部 runtime hash 与绑定证据，不使用 floating `latest`。
4. Sepolia 结果不替代 BSC：两链 PoolManager/PositionManager/Quoter/StateView 的 runtime hash 均不同。至少保留一组 Sepolia fork 和一组 BSC fork 集成测试。

## 8. E01 可直接采用的验收门禁

- dependency lock 精确记录并校验直接依赖树：Core `e50237c…`、Periphery `26dd146…`、forge-std `77041d2…`、Solmate `c93f7716…`。`tools/check-dependencies.sh` 对无 `.git` 的 `--no-git` 安装计算确定性 SHA-256 树摘要，已有目录内容不符时明确失败；不把 Core 与 Periphery 各自的嵌套 gitlink 混成一个编译图。
- `forge --version` 必须输出 `1.8.3`，`solc --version`/artifact metadata 必须为 `0.8.26+commit.8a97fa7a`。
- `forge config` 必须解析为 Cancun、via IR、optimizer `44_444_444`、no bytecode hash；PositionManager 重现任务使用独立 `30_000` profile。
- 两个固定 fork 都校验 chain ID、block hash、关键地址非空代码、runtime hash和本链 PoolManager 绑定。
- Hook 部署前后都断言 `uint160(hook) & 0x3FFF == expectedFlags`，并覆盖非法 returns-delta 组合回滚。
- 依赖许可证扫描按文件执行；正式部署构建不得包含上述 BUSL 或 AGPL 文件，除非发布前已经取得明确许可结论。

本记录已完成 D02 的资料、链上代码与版本核验；E01 已在仓库配置、依赖树摘要、固定 fork 测试和本地 `make ci` 门禁中落实。按项目要求不维护 GitHub Actions workflow，外部流水线应直接调用同一目标。
