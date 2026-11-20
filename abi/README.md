# Cook.fun V1 ABI

`CookV1Factory.json`、`CookV1Token.json`、`CookV1Vault.json` 和 `CookV1Policy.json` 供前后端与索引共用。发行参数、价格编码、许可和账务约定见 [V1 集成文档](../docs/integration/cook-fun-v1.md)。

```sh
make abi
make abi-check
```

官方 PoolManager ABI 位于 [subgraph/abis/PoolManager.json](../subgraph/abis/PoolManager.json)。旧市场查询和领取方法及 ABI 提取命令见 [历史部署说明](../docs/validation/legacy-deployments.md)。

独立的 Stove 股票申赎使用 [CookStoveGateway.json](CookStoveGateway.json) 和 [IStoveRouter.json](IStoveRouter.json)，同样由 `make abi` 导出。[Gateway 地址与调用方式](../src/stove/README.md)

含 `stocks` 的 `LaunchCreated` 采用新的事件 topic，仅用于采用新 Factory ABI 的部署及索引。清理前 V1 部署的原始 ABI 可以用 `git show ec908aec84c4044ae44996b51d1085e64b5906c6:abi/CookV1Factory.json` 取回，对应旧 manifest 为同提交的 `subgraph/v1/subgraph.template.yaml`。

上一轮报告中的 `make reconcile` 使用该提交的验收器和对应旧索引。新版验收器要求本轮的回滚场景清单、回执格式及事件绑定。保留旧运行目录，可通过 `git archive ec908aec84c4044ae44996b51d1085e64b5906c6` 导出对应工具另行复核。
