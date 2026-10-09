# ABI 附件

状态：对应 **2026-10-08 的 Sepolia 新部署**，核验日期 2026-10-09。`make abi-check` 已通过，完整 COOK ABI 与当前编译产物一致；五类 COOK 合约（含本包样例 Token）的链接库 / immutable 填充后 runtime，以及七个链接库，均与链上运行字节码哈希一致。地址见 [sepolia.json](../sepolia.json)。

| 文件 | 接入用途 |
| --- | --- |
| [CookCore.json](CookCore.json) | 买卖、询价、市场配置、收益查询与领取的完整实现 ABI |
| [CookSwapExecutor.json](CookSwapExecutor.json) | 交易授权对象完整 ABI；交易通过 Core 发起 |
| [CookFactory.json](CookFactory.json) | 创建、身份、poolId、两个全局收款地址及换址、发行费账本与领取 |
| [CookAssetRegistry.json](CookAssetRegistry.json) | 配对资产登记查询完整 ABI |
| [CookToken.json](CookToken.json) | MEME 完整 ABI，包含 ERC20 与 Holder 分红 |
| [ERC20.json](ERC20.json) | 通用配对资产 ERC20 接口，含 decimals、余额和授权 |
| [PositionManager.json](PositionManager.json) | 当前锁定 V4 periphery 的 LP NFT 管理完整 ABI |
| [Permit2.json](Permit2.json) | 当前锁定依赖的标准 IPermit2 完整接口 ABI，用于外部 LP 资金授权 |
| [StateView.json](StateView.json) | 官方 IStateView 接口，读取池价格、流动性与仓位 |

COOK ABI 来自当前实现合约编译产物。PositionManager ABI 与对应 Sepolia 已验证合约的完整 ABI 编码项一致；Permit2 附件是完整 `IPermit2` 接口，StateView 附件是完整 `IStateView` 接口，均已核对接口项存在于相应官方实现 ABI 中。`ERC20.json` 是通用配对资产接口，包含 decimals、余额、授权和转账，不宣称为测试 SPCXs 的完整实现 ABI。

完整 COOK ABI 包含 Hook/内部回调，普通用户使用 README 列出的公开入口。COOK 合约和样例 SPCXs 仍未在 Etherscan 开源验证；ABI 导出一致性、链上 runtime 匹配与浏览器源码验证是独立状态。
