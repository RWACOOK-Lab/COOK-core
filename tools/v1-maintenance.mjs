import assert from "node:assert/strict";
import { Contract } from "ethers";
import { abi, ERC20, KEY } from "./v1-fixture.mjs";
import { signForkPermit } from "./v1-permits.mjs";

const DAY = 86400n;
const COOLDOWN = 21600n;
const POSM = [
    "function nextTokenId() view returns (uint256)",
    "function ownerOf(uint256) view returns (address)",
    "function getPositionLiquidity(uint256) view returns (uint128)",
    "function modifyLiquidities(bytes,uint256) payable"
];
const BATCH_ABI = [
    "function execute(address vault,(bytes32,address,address,uint128,uint128,uint128,uint64,uint64,uint256,uint256) first,(bytes32,address,address,uint128,uint128,uint128,uint64,uint64,uint256,uint256) second,bytes sig1,bytes sig2) returns (uint8,uint256)"
];
const permitList = (p) => [p.poolId, p.meme, p.stock, p.amountIn, p.minMemeOut, p.minExecutionAmount,
    p.validAfter, p.deadline, p.nonce, p.policyVersion];
const material = (signed) => {
    const { signature, ...publicRecord } = signed;
    return publicRecord;
};

export async function requireRoutesTip(provider, checkpoint, lastReceipt, attempted) {
    const head = await provider.getBlock("latest");
    assert.ok(head?.hash, "missing fork tip");
    if (head.hash === checkpoint.blockHash && !attempted && lastReceipt?.blockNumber <= checkpoint.blockNumber) return;
    const saved = await provider.getBlock(checkpoint.blockNumber);
    const sameHistory = saved?.hash === checkpoint.blockHash;
    const confirmed = sameHistory && lastReceipt && await provider.getBlock(lastReceipt.blockNumber);
    const lastJournaled = confirmed && confirmed.hash === lastReceipt.blockHash
        ? { kind: lastReceipt.kind, txHash: lastReceipt.txHash, blockNumber: lastReceipt.blockNumber, blockHash: lastReceipt.blockHash }
        : undefined;
    let block = head;
    // Look back across empty UTC warp blocks, staying on the verified checkpoint's branch.
    for (let i = 0; sameHistory && i < 32 && block.number > checkpoint.blockNumber
        && block.transactions.length === 0 && block.number > (lastJournaled?.blockNumber ?? -1); ++i) {
        block = await provider.getBlock(block.parentHash);
        assert.ok(block?.hash, "missing fork ancestor");
    }
    const lastOnchain = sameHistory && block.number > checkpoint.blockNumber && block.transactions.length > 0
        ? { txHash: block.transactions.at(-1), blockNumber: block.number, blockHash: block.hash }
        : undefined;
    const code = sameHistory && (attempted || head.number > checkpoint.blockNumber)
        ? "MAINTENANCE_MAY_BE_PARTIAL" : "ROUTES_CHECKPOINT_MISMATCH";
    throw Object.assign(new Error(
        "Resume requires the verified routes tip and an unattempted maintenance stage. Preserve this run and volume. Start a new isolated Compose project and evidence directory (README)."
    ), { code, details: { checkpoint, head: { blockNumber: head.number, blockHash: head.hash }, lastJournaled, lastOnchain } });
}

export async function runMaintenance(c) {
    const { provider, fixture, users, factory, vault, policy, signer, pools, state, clients, currentBlock,
        submit, reverted, deploy, append, save, named, vaultInterface } = c;
    const v = await vault.getAddress();
    const creator = await users[0].getAddress();
    const buyer = await users[1].getAddress();
    const dev = await users[2].getAddress();
    const a = pools[0];
    const b = pools[1];
    const d = pools[2];
    const byAsset = new Set(pools.flatMap((pool) => [pool.stock, pool.meme]));
    const currencies = [...byAsset];
    const poolManager = fixture.contracts.poolManager.address;
    const posm = new Contract(fixture.contracts.positionManager.address, POSM, provider);
    const token = (asset) => new Contract(asset, ERC20, provider);
    const time = async () => BigInt((await currentBlock()).timestamp);
    const posmAddress = await posm.getAddress();
    const donorDeployment = await deploy("PoolDonateTest", users[0], [poolManager]);
    const donor = new Contract(donorDeployment.address, [
        `function donate(${KEY} key,uint256 amount0,uint256 amount1,bytes hookData) payable returns (int256)`
    ], provider);
    const permit2Address = fixture.contracts.permit2.address;

    const action = async (kind, wallet, actions, parameters) =>
        submit(kind, async () => posm.connect(wallet).modifyLiquidities(
            abi.encode(["bytes", "bytes[]"], [actions, parameters]), (await time()) + 600n,
            { gasLimit: 2_000_000 }
        ));
    const accept = async (wallet, asset, spender, required) => {
        const erc20 = token(asset);
        const account = await wallet.getAddress();
        const balance = await erc20.balanceOf(account);
        assert.ok(balance >= required);
        if (await erc20.allowance(account, spender) < required) {
            await submit("MaintenanceApproval", () => erc20.connect(wallet).approve(spender, balance));
        }
        return balance;
    };
    async function donate(p, stockAmount, memeAmount, wallet = users[0]) {
        for (const [asset, amount] of [[p.stock, stockAmount], [p.meme, memeAmount]]) {
            if (amount !== 0n) await accept(wallet, asset, donorDeployment.address, amount);
        }
        const memeIs0 = p.meme === p.key.currency0;
        return submit("NativePoolDonation", () => donor.connect(wallet).donate(p.key,
            memeIs0 ? memeAmount : stockAmount, memeIs0 ? stockAmount : memeAmount, "0x", { gasLimit: 1_000_000 }));
    }
    const harvest = (which) => submit("Harvest", () => vault.connect(users[2]).harvest(
        which.map((p) => p.id), { gasLimit: 3_000_000 }
    ));
    const fee = async (p, asset) => {
        const l = await vault.feeLedger(p.id, asset);
        return { received: l.received, allocated: [...l.allocated], rounding: l.rounding,
            lpAvailable: l.lpAvailable, buybackAvailable: l.buybackAvailable };
    };
    async function snapshot(label) {
        const block = await currentBlock();
        const all = [];
        for (const p of pools) {
            const [sqrtPrice, tick, protocolFee, lpFee] = await state.getSlot0(p.id, { blockTag: block.number });
            const [compoundNonce, buybackNonce, lastBuyback] = await vault.poolExecution(p.id, { blockTag: block.number });
            all.push({ poolId: p.id, sqrtPrice, tick, protocolFee, lpFee, originalPositionLiquidity:
                await posm.getPositionLiquidity(p.tokenId, { blockTag: block.number }),
                activeLiquidity: await state.getLiquidity(p.id, { blockTag: block.number }),
                owner: await posm.ownerOf(p.tokenId, { blockTag: block.number }),
                stock: await fee(p, p.stock), meme: await fee(p, p.meme),
                compoundNonce, buybackNonce, lastBuyback });
        }
        const walletBalances = {};
        for (const who of [creator, buyer, dev, v]) {
            walletBalances[who] = { bnb: await provider.getBalance(who, block.number) };
            for (const asset of currencies) walletBalances[who][asset] = await token(asset).balanceOf(who, { blockTag: block.number });
        }
        append("fund-rounds", { label, blockHash: block.hash, blockNumber: block.number,
            epoch: BigInt(block.timestamp) / DAY, pools: all, walletBalances });
    }

    await snapshot("before-maintenance");
    const original = await posm.getPositionLiquidity(a.tokenId);
    assert.equal(original, a.initialLiquidity);
    assert.equal(await posm.ownerOf(a.tokenId), v);
    const totals = [];
    for (const asset of [a.key.currency0, a.key.currency1]) {
        const limit = await accept(users[0], asset, permit2Address, 1n);
        totals.push(limit);
        await submit("LPExternalPermit2", async () => clients.permit2.connect(users[0])
            .approve(asset, posmAddress, limit, (await time()) + DAY));
    }
    const externalId = await posm.nextTokenId();
    const extLiquidity = original / 4_000_000n;
    assert.ok(extLiquidity > 0n);
    await action("ExternalLPMint", users[0], "0x020d", [
        abi.encode([KEY, "int24", "int24", "uint256", "uint128", "uint128", "address", "bytes"],
            [a.key, a.lower, a.upper, extLiquidity, ...totals, creator, "0x"]),
        abi.encode(["address", "address"], [a.key.currency0, a.key.currency1])
    ]);
    assert.equal(await posm.ownerOf(externalId), creator);
    assert.equal(await posm.getPositionLiquidity(externalId), extLiquidity);

    for (const p of pools) {
        const unassignedStock = 73n;
        const unassignedMeme = 71n;
        await submit("UnassignedStock", () => token(p.stock).connect(users[0]).transfer(v, unassignedStock));
        await submit("UnassignedMeme", () => token(p.meme).connect(users[0]).transfer(v, unassignedMeme));
        const tip = (await token(p.meme).balanceOf(creator)) / 150n;
        assert.ok(tip > 0n);
        await donate(p, 5n * 10n ** 13n, tip);
    }
    await harvest([a]);
    await harvest([b, d]);
    for (const p of pools) {
        assert.ok((await fee(p, p.stock)).received > 0n);
        assert.ok((await fee(p, p.meme)).received > 0n);
    }
    const protocolL = await posm.getPositionLiquidity(a.tokenId);
    const stockBeforeCollect = await token(a.stock).balanceOf(creator);
    const takePair = abi.encode(["address", "address", "address"], [a.key.currency0, a.key.currency1, creator]);
    await action("ExternalLPCollect", users[0], "0x0011", [
        abi.encode(["uint256", "uint256", "uint128", "uint128", "bytes"], [externalId, 0, 0, 0, "0x"]), takePair
    ]);
    assert.ok(await token(a.stock).balanceOf(creator) > stockBeforeCollect, "external LP receives own stock fees");
    await action("ExternalLPWithdraw", users[0], "0x0111", [
        abi.encode(["uint256", "uint256", "uint128", "uint128", "bytes"], [externalId, extLiquidity, 0, 0, "0x"]), takePair
    ]);
    assert.equal(await posm.getPositionLiquidity(externalId), 0n);
    assert.equal(await posm.getPositionLiquidity(a.tokenId), protocolL);
    await snapshot("real-donation-harvest-and-external-lp");

    async function buybackPermit(p, amount, { minimum = 1n, minOut } = {}) {
        const block = await currentBlock();
        const [, nonce] = await vault.poolExecution(p.id, { blockTag: block.number });
        const quoted = minOut ?? await clients.quoteV4(p.key, p.stock, p.meme, amount, block.number);
        assert.ok(quoted > 0n);
        const value = { poolId: p.id, meme: p.meme, stock: p.stock, amountIn: amount,
            minMemeOut: minOut ?? (quoted * 99n / 100n || 1n), minExecutionAmount: minimum,
            validAfter: block.timestamp, deadline: block.timestamp + fixture.candidate.quoteTtlSeconds,
            nonce, policyVersion: await policy.policyVersion({ blockTag: block.number }) };
        const result = await signForkPermit({ provider, policy, vault: v, signer, primaryType: "BuybackPermit", value, block });
        append("permits", { ...material(result), quoted, budget: (await fee(p, p.stock)).buybackAvailable });
        return result;
    }
    async function execute(signed, label, wallet = users[2]) {
        return submit(label, () => vault.connect(wallet).executeBuyback(signed.value, signed.signature,
            { gasLimit: 1_500_000 }));
    }
    async function compound(p) {
        const block = await currentBlock();
        const [spot] = await state.getSlot0(p.id, { blockTag: block.number });
        const [nonce] = await vault.poolExecution(p.id, { blockTag: block.number });
        const first = await fee(p, p.key.currency0);
        const second = await fee(p, p.key.currency1);
        assert.ok(first.lpAvailable > 0n && second.lpAvailable > 0n);
        const value = { poolId: p.id, tokenId: p.tokenId,
            amount0Max: first.lpAvailable, amount1Max: second.lpAvailable, minLiquidity: 1n,
            minSqrtPriceX96: spot * 999n / 1000n, maxSqrtPriceX96: spot * 1001n / 1000n,
            deadline: block.timestamp + fixture.candidate.quoteTtlSeconds, nonce,
            policyVersion: await policy.policyVersion({ blockTag: block.number }) };
        const sign = await signForkPermit({ provider, policy, vault: v, signer, primaryType: "CompoundPermit", value, block });
        append("permits", material(sign));
        const beforeL = await posm.getPositionLiquidity(p.tokenId);
        const [beforeNonce, beforeB, beforeTime] = await vault.poolExecution(p.id);
        const receipt = await submit("CompoundOriginalNft", () => vault.connect(users[2]).compound(value, sign.signature,
            { gasLimit: 2_500_000 }));
        const events = named(vaultInterface, receipt.logs, v, "CompoundExecuted");
        assert.equal(events.length, 1, "actual original NFT increased");
        const { args } = events[0];
        assert.equal(args.tokenId, p.tokenId);
        assert.equal(await posm.ownerOf(p.tokenId), v);
        assert.equal(await posm.getPositionLiquidity(p.tokenId) - beforeL, args.addedLiquidity);
        assert.ok(args.amount0 > 0n && args.amount0 <= value.amount0Max);
        assert.ok(args.amount1 > 0n && args.amount1 <= value.amount1Max);
        const [afterNonce, afterB, afterTime] = await vault.poolExecution(p.id);
        assert.deepEqual([afterNonce, afterB, afterTime], [beforeNonce + 1n, beforeB, beforeTime]);
    }
    async function givenCap(p) {
        const cap = (await fee(p, p.stock)).buybackAvailable / 10n;
        assert.ok(cap > 0n);
        return cap;
    }
    const execEvent = (receipt, label) => named(vaultInterface, receipt.logs, v, label);
    const clock = async (receipt) => BigInt((await receipt.getBlock()).timestamp);
    const setNext = (timestamp) => provider.send("evm_setNextBlockTimestamp", [Number(timestamp)]);
    const firstTime = a.createdAt + COOLDOWN;
    await c.warp(firstTime - 2n);
    const first = await buybackPermit(a, await givenCap(a));
    await setNext(firstTime - 1n);
    const early = await execute(first, "FirstBuybackBeforeCooldown");
    assert.equal(await clock(early), firstTime - 1n);
    assert.equal(execEvent(early, "BuybackSkipped")[0].args.reason, 2n);
    assert.deepEqual([...(await vault.poolExecution(a.id))], [0n, 0n, 0n]);
    await setNext(firstTime);
    const done = await execute(first, "FirstBuybackAtCooldown");
    assert.equal(await clock(done), firstTime);
    const doneEvents = execEvent(done, "BuybackExecuted");
    assert.equal(doneEvents.length, 1);
    assert.equal(doneEvents[0].args.amountIn, first.value.amountIn);
    assert.ok(doneEvents[0].args.burned >= first.value.minMemeOut);
    await compound(a);

    const bReady = b.createdAt + COOLDOWN;
    if (await time() < bReady) await c.warp(bReady);
    const batchDeployment = await deploy("BuybackBatch", users[0], [], "Execution.t.sol");
    const batch = new Contract(batchDeployment.address, BATCH_ABI, provider);
    const permitB = await buybackPermit(b, await givenCap(b));
    const permitD = await buybackPermit(d, await givenCap(d));
    const dBefore = await fee(d, d.stock);
    const grouped = await submit("SingleSuccessAcrossPools", () => batch.connect(users[2]).execute(v,
        permitList(permitB.value), permitList(permitD.value), permitB.signature, permitD.signature,
        { gasLimit: 2_500_000 }));
    assert.equal(execEvent(grouped, "BuybackExecuted")[0].args.poolId, b.id);
    const skipped = execEvent(grouped, "BuybackSkipped");
    assert.equal(skipped.length, 1);
    assert.equal(skipped[0].args.poolId, d.id);
    assert.equal(skipped[0].args.reason, 1n);
    assert.deepEqual(await fee(d, d.stock), dBefore);
    assert.deepEqual([...(await vault.poolExecution(d.id))], [0n, 0n, 0n]);
    const next = await execute(permitD, "OtherPoolNextTransaction");
    assert.equal(execEvent(next, "BuybackExecuted")[0].args.poolId, d.id);
    await compound(b);
    await compound(d);
    await snapshot("successful-buybacks-and-compounds");

    await harvest([a]);
    await c.warp(firstTime + COOLDOWN - 2n);
    const second = await buybackPermit(a, await givenCap(a));
    await setNext(firstTime + COOLDOWN - 1n);
    const secondEarly = await execute(second, "RepeatBuybackBeforeCooldown");
    assert.equal(execEvent(secondEarly, "BuybackSkipped")[0].args.reason, 2n);
    await setNext(firstTime + COOLDOWN);
    const secondDone = await execute(second, "RepeatBuybackAtCooldown");
    assert.equal(await clock(secondDone), firstTime + COOLDOWN);
    assert.equal(execEvent(secondDone, "BuybackExecuted").length, 1);

    const rewardDay = a.createdAt / DAY + 1n;
    await c.warp((rewardDay + 1n) * DAY + 1n);
    const rewardAssets = [b.stock, d.stock];
    const future = rewardDay + 2n;
    const oldBudgets = [];
    for (const asset of rewardAssets) {
        const [value] = await vault.rewardEpochs(b.meme, asset, rewardDay);
        assert.ok(value > 0n);
        oldBudgets.push(value);
    }
    const roll = () => submit("RollEmptyEpoch", () => vault.connect(users[2]).rollEmptyEpoch(
        b.meme, rewardAssets, [rewardDay], { gasLimit: 1_000_000 }
    ));
    await roll();
    await roll();
    for (const [i, asset] of rewardAssets.entries()) {
        const [source,, rolled] = await vault.rewardEpochs(b.meme, asset, rewardDay);
        const [target] = await vault.rewardEpochs(b.meme, asset, future);
        assert.equal(source, 0n);
        assert.equal(rolled, true);
        assert.equal(target, oldBudgets[i]);
    }
    const member = new Contract(b.meme, ["function setDividendEligibility(bool)"], users[1]);
    const epochs = [];
    const expected = [0n, 0n];
    for (let i = 0; i < 30; ++i) {
        const harvestDay = rewardDay + 1n + BigInt(i);
        if (i === 1) {
            await c.warp(harvestDay * DAY + DAY / 2n);
            await submit("DividendOptInHalfDay", () => member.setDividendEligibility(true));
        } else if (i > 1) {
            await c.warp(harvestDay * DAY + 1n);
        }
        await donate(b, BigInt(1001 + i) * 10n ** 7n, 0n);
        await donate(d, BigInt(2002 + i) * 10n ** 7n, 0n);
        await harvest([b, d]);
        epochs.push(harvestDay + 1n);
    }
    const maturity = (epochs.at(-1) + 1n) * DAY + 10n;
    await c.warp(maturity);
    await submit("DividendOptOut", () => member.setDividendEligibility(false));
    const userMeme = await token(b.meme).balanceOf(buyer);
    if (userMeme !== 0n) {
        await submit("TransferAllMemeAfterMaturity", () => token(b.meme).connect(users[1]).transfer(creator, userMeme));
    }
    for (const epoch of epochs) {
        for (const [i, asset] of rewardAssets.entries()) {
            const [budget] = await vault.rewardEpochs(b.meme, asset, epoch);
            assert.ok(budget > 0n);
            const [claimable, matured] = await policy.dividendClaimable(v, b.meme, asset, epoch, buyer);
            assert.equal(matured, true);
            assert.equal(claimable, budget, "sole eligible wallet gets the full day");
            expected[i] += budget;
        }
    }
    const claim = (list) => vault.connect(users[1]).claimDividends(b.meme, rewardAssets, list, { gasLimit: 6_000_000 });
    await reverted("Dividend31EpochsRejected", () => claim([...epochs, epochs[0]]));
    const claimBefore = await Promise.all(rewardAssets.map((asset) => token(asset).balanceOf(buyer)));
    const paid = await submit("DividendClaim30DualAsset", () => claim(epochs));
    assert.equal(execEvent(paid, "DividendClaimed").length, 60);
    for (const [i, asset] of rewardAssets.entries()) {
        assert.equal(await token(asset).balanceOf(buyer) - claimBefore[i], expected[i]);
    }
    const duplicate = await submit("DividendClaimDuplicate", () => claim([epochs[0], epochs[0]]));
    assert.equal(execEvent(duplicate, "DividendClaimed").length, 0);
    save("dividend-claim-30", { hash: paid.hash, gas: paid.gasUsed, assets: rewardAssets, epochs, expected });

    const burned = new Contract(a.meme, ["function burn(uint256)"], users[0]);
    await submit("HolderSelfBurn", () => burned.burn(10n));
    await submit("IssuanceRecipientHandoff", () => factory.connect(users[0]).setIssuanceFeeRecipient(dev));
    await submit("TradeRecipientHandoff", () => factory.connect(users[1]).setTradeFeeRecipient(creator));
    const nativeOwed = await factory.nativeIssuanceFeesAccrued();
    assert.equal(nativeOwed, fixture.candidate.nativeIssuanceFee * 2n);
    const devBefore = await provider.getBalance(dev);
    const nativePaid = await submit("ClaimNativeIssuanceFee", () => factory.connect(users[2]).claimIssuanceFees());
    const gas = nativePaid.gasUsed * nativePaid.gasPrice;
    assert.equal(await provider.getBalance(dev) - devBefore + gas, nativeOwed);
    assert.equal(await factory.nativeIssuanceFeesAccrued(), 0n);
    for (const asset of currencies) {
        const amount = await vault.platformClaimable(asset);
        if (amount === 0n) continue;
        const old = await token(asset).balanceOf(creator);
        await submit("ClaimPlatformRevenue", () => vault.connect(users[0]).claimPlatform(asset));
        assert.equal(await token(asset).balanceOf(creator) - old, amount);
        assert.equal(await vault.platformClaimable(asset), 0n);
    }
    await reverted("CreatorCannotClaimDev", () => vault.connect(users[0]).claimDev(b.meme, d.stock, { gasLimit: 300_000 }));
    for (const p of pools) {
        for (const asset of [p.stock, p.meme]) {
            const amount = await vault.devClaimable(p.meme, asset);
            if (amount === 0n) continue;
            const old = await token(asset).balanceOf(dev);
            await submit("ClaimDevRevenue", () => vault.connect(users[2]).claimDev(p.meme, asset));
            assert.equal(await token(asset).balanceOf(dev) - old, amount);
            assert.equal(await vault.devClaimable(p.meme, asset), 0n);
        }
    }
    const revocable = await buybackPermit(a, await givenCap(a));
    await submit("RevokeQuotePermits", () => policy.connect(users[1]).revokeQuotePermits());
    await reverted("RevokedQuoteRejected", () => vault.connect(users[2]).executeBuyback(revocable.value,
        revocable.signature, { gasLimit: 2_000_000 }));
    await snapshot("after-maintenance-claims");
    return { externalTokenId: externalId, externalInitialLiquidity: extLiquidity, claimTxHash: paid.hash,
        claimGas: paid.gasUsed, claimAssets: rewardAssets, claimAmounts: expected };
}
