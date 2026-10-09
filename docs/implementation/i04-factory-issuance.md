# I04 发行与 CookFactory

状态：模块已实现；2026-10-08 更新独立手续费收款与换址规则，本轮验收单独记录。I04 交付测试资产阶段的原子发行：校验来源与参数、部署唯一 CookToken、初始化官方 V4 池、由 CookCore 持有不可撤出的单边发行仓位、销毁尾差并单独记录原生发行费。创建交易不执行首买。

## 模块边界与身份

- `CookFactory` 是面向创建者的发行入口，只编排参数校验、Token 部署、Core 登记、发行建仓、尾差销毁和原生费记账；V4 的 `PoolKey`、初始化和结算均由 `CookCore` 固定。
- 测试阶段通过最小 `IAssetRegistry.isRegistered(asset)` seam 校验 mockSPCX 来源，未登记资产失败关闭。该接口不是 Stove 官方 ABI；P2 D01 必须用真实来源适配器替换并回归。
- 每个创建者使用独立递增 nonce 和 CREATE2 地址。预览与实际创建使用同一预测地址，因此 Token 排序、初始价格和流动性结果一致；任何后续步骤失败时，Token 部署、nonce 与费用记账全部回滚。
- Dev 地址在创建时必须非零并永久固定。产品的“默认创建者”由调用方把创建者地址填入 `devRecipient` 实现；链上拒绝零地址，不存在创建后改址入口。
- Core 从正式 `PoolKey(token, pairedAsset, fee=0, tickSpacing=60, hooks=core)` 推导 PoolId，不接受 Factory 任意指定另一池身份。

## 发行仓位与资金

- Factory 只接受与 immutable `nativeIssuanceFee` 完全相等的原生资产；零费和非零费配置均支持，不足或多付均回滚。
- CookToken 一次性把整档供应铸给 Factory。Factory 将 D03 计算出的 `pooledMeme` 转给 Core，Core 在 PoolManager `unlock` 中用固定 ticks、固定盐和固定 liquidity 建立单边仓位，然后把 `burnedTail` 从 Factory 真销毁。
- 发行仓位 owner 是 Core。正式 ABI 不提供移除发行 liquidity 的入口；保存的初始 liquidity 可查询，后续 I08 只结算该固定仓位收益。
- 建仓结算逐项验证 PoolManager delta 只消耗精确的 `pooledMeme`；建仓后 Factory/Core 的 MEME 余额均为零，PoolManager 持有入池数量，Token `totalSupply` 等于入池数量。
- 创建者不获得 Token，也不在创建过程中触发 swap。首买属于 I05 的独立普通交易，创建成功不为创建者保留先买顺序。
- 原生发行费使用 `nativeIssuanceFeesAccrued` 独立账本，只能由当前 `issuanceFeeRecipient` 调用 `claimIssuanceFees()`。强制转入 Factory 的原生资产不会成为可领取发行费；领取先清账再外部调用，并受重入锁保护。
- Factory 构造分别接收发行费、平台交易费两个初始收款地址，允许相同或不同。各自当前收款人可一步换址；新地址非零，继承本类修改权与全部历史未领取及未来收入，旧地址失权。换址不清账或重分账；交易费变更覆盖全部市场。
- 换址分别发出 `IssuanceFeeRecipientChanged` / `TradeFeeRecipientChanged`，发行费领取发出 `IssuanceFeesClaimed`。领取缓存实际收款地址，付款与事件一致，回调换址只影响后续领取。

## Hook 与部署约束

I07 为满足加减仓前结算旧 LP 权益，曾将正式 Core 地址低 14 位的 V4 权限掩码从本阶段的 `0x05cc` 迁移为 `0x0fcc`（增加 `beforeAddLiquidity` 与 `beforeRemoveLiquidity`）。P1 复查又加入 `beforeInitialize`，当前掩码为 `0x2fcc`：只有已登记市场由 Core 发起的初始化可通过，避免可预测 Token 地址对应的池被外部抢先初始化。发行初始化前仍会再次校验。由于 Core immutable 固定 Factory，而 Factory 构造时反向验证 Core 的 `factory()` 正是自身，部署包必须采用可重现的确定性流程：

1. 根据 Factory initcode 与 salt 预计算 Factory 地址；
2. 预计算满足当前正式掩码 `0x2fcc` 的 Hook/Core 地址，部署绑定该地址和 PoolManager 的 `CookSwapExecutor`；
3. 以 Factory、PoolManager 和 Executor 作为 immutable，把 Core 部署到已挖掘地址；
4. 用相同 initcode 与 salt 部署 Factory，并由构造函数验证 Core、Executor 与 PoolManager 的双向绑定。

测试通过 `vm.etch` 模拟第 2 步；P2 R02 必须交付真实 CREATE2 hook miner、salt、initcode hash 和逐地址复现步骤。

## 验收

`test/integration/CookFactoryIssuance.t.sol` 的真实 PoolManager 集成测试须覆盖：

- 原子建池/建仓、尾差销毁、Core 仓位所有权、零创建者分配及创建/首买分离；
- 创建者作为默认 Dev 与独立固定 Dev；
- 零/非零原生费、少付/多付、当前发行费收款人领取、换址后历史费用领取、强制转入隔离和失败全回滚；
- mockSPCX 来源、6/8/18 精度、三档供应、两种 Token 排序、非法费率/供应/Dev；
- 仅 Factory 可调用发行 seam，且同一市场不能重复初始化发行仓位；外部地址不能抢先初始化可预测池；Factory/Core/Executor/PoolManager 绑定错误或任一初始收款人为零不能完成部署；独立收款地址不触发同址校验。

历史 I04 验收中，三档供应 × 三种精度 × 两种排序共 18 个市场完成真实 V4 初始化。以下 gas/尺寸是当时数据，不能作为本轮门禁结论：单次完整创建实测 `2,391,912 gas`，低于 D07 的 `8,000,000 gas` 门禁。`forge build --sizes` 测得 CookCore runtime `13,282 B`，低于 `23,000 B` 项目门禁；CookFactory runtime `21,611 B`，低于 EIP-170 的 `24,576 B` 上限。

I05 已在此发行基础上补齐 Hook swap 回调、部分成交收费、五项分账与兼容执行器，I06 已接入 holder 小时预算与领取，I07 已接入外部 LP 与 V4 原生奖励；创建与首买仍是两笔独立交易。
