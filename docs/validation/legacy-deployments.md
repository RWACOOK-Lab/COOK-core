# 旧 Cook 市场查询与领取

旧 NFT 与资金继续由原部署管理。主网和测试网的本地归档分别位于 `deployments/bsc-mainnet/` 和 `deployments/bsctest-core/`。用其中的 `deployment.json` 核对地址、交易和部署块。

| 网络 | 旧 Factory | 旧 Core |
| --- | --- | --- |
| BSC，56 | `0xE9DbB6D0625BDef8FB749aCaBe248FDd7d3BcEb9` | `0x175b9f8738E13744a42Ccf83f629fB2A93f4eFCc` |
| BSC Testnet，97 | `0x7d9aC10AfCcB8A92E0B5d98e4197840ba513b335` | `0x80A6AF4366Ed90166D38CA003F9BB01c606bEFcc` |

| 权益 | 只读核对 | 原合约领取 |
| --- | --- | --- |
| 持有人分红 | 旧 MEME 的 `pendingDividends(holder)` | 旧 MEME 的 `claimDividends()` |
| Dev | Core 的 `market(token)` 与 `accounting(token)` | Core 的 `claimDevIncome(token)` |
| Creator 发行仓位收益 | Core 的 `creatorClaimable(token)` 与 `launchPosition(token)` | Core 的 `claimCreatorIncome(token)` |
| 平台交易收益 | Factory 的 `tradeFeeRecipient()`，Core 的 `accounting(token)` | Core 的 `claimPlatformTradeFees(token)` |
| 原生发行费 | Factory 的 `issuanceFeeRecipient()`、`nativeIssuanceFeesAccrued()` | Factory 的 `claimIssuanceFees()` |

调用前按目标链和归档地址读取实际角色、余额或可领数。两份归档的 Factory/Core 部署块分别为 BSC 的 `130029555 / 130029546` 和 BSC Testnet 的 `137170132 / 137170112`。旧入口的 ABI 可直接从基线提交提取。

```sh
git show 74de1f4608784293f3fb6e082e2dc42bda7620cd:abi/ICookFactory.json
git show 74de1f4608784293f3fb6e082e2dc42bda7620cd:abi/ICookCore.json
git show 74de1f4608784293f3fb6e082e2dc42bda7620cd:abi/ICookToken.json
```

持有人用其旧 MEME 地址和 Token ABI。Dev、Creator、平台交易收款人用旧 Core 地址和 Core ABI。发行费收款人用旧 Factory 地址和 Factory ABI。由对应用户钱包在目标网络直接与原合约交互。旧交易、注册、部署、fork 和索引工具的源码可按上述 Git 基线查看。当前构建、部署预演和索引入口见 [Cook.fun V1](../../README.md)。

## 旧审计和评审归档

以下索引精确指向文档清理前的 Git 对象。

```sh
git show ec908aec84c4044ae44996b51d1085e64b5906c6:docs/external-audit/external-review-2026-10-13.md
git show ec908aec84c4044ae44996b51d1085e64b5906c6:docs/reviews/design-final-review.md
git show ec908aec84c4044ae44996b51d1085e64b5906c6:docs/reviews/economic-fix-recheck-2026-09-18.md
git show ec908aec84c4044ae44996b51d1085e64b5906c6:docs/reviews/economic-math-review-2026-09-18.md
git show ec908aec84c4044ae44996b51d1085e64b5906c6:docs/reviews/external-audit-remediation-2026-10-14.md
git show ec908aec84c4044ae44996b51d1085e64b5906c6:docs/reviews/p0-implementation-review-2026-09-18.md
git show ec908aec84c4044ae44996b51d1085e64b5906c6:docs/reviews/p1-implementation-review-2026-09-18.md
```
