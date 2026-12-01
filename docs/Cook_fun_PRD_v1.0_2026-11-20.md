# Cook.fun Product Requirements

## Document Status

**The V1 product rules are final and ready for implementation planning.** Section 20.2 lists the parameter calibration, target chain verification, and deployment configuration required before launch.

Creators choose an initial MEME supply of 21 million, 1 billion, or 10 billion tokens and bind one or two 18-decimal stock tokens as quote assets. Trading takes place in hookless pools on the official Uniswap V4 deployment on BSC. The initial launch inventory goes directly into the final trading pools, and the principal in the launch LP positions stays locked permanently. Cook allocates the proceeds actually received by its own launch positions, including trading fees and their share of donations to V4 pools. The platform receives a fixed 10%, and 20% goes to compounding in the original launch positions. The creator allocates the remaining 70% to holder dividends, buybacks, and Dev rewards.

Holders claim dividends themselves. Anyone can trigger a buyback through a separate entry point. Buybacks require a signed quote and a minimum amount and are limited to one pool per transaction, a six-hour cooldown per pool, and at most 10% of the current buyback budget per execution.

## 1 Product Goals and Scope

### 1.1 Product Goals

1. Let users launch MEME tokens from templates without writing hooks, trade routing, or dividend logic.
2. Allow one or two quote assets per MEME and initialize and seed all launch pools in one creation transaction.
3. Use native Uniswap pools from the first trade, with the same markets for launch and trading.
4. Permanently lock the principal of the launch LP positions and allocate their actual proceeds to the platform, long-term liquidity, holders, burns, and Dev rewards.
5. Preserve native Uniswap compatibility for ordinary trades and process proceeds separately from user swaps.
6. Serve all MEME tokens through a small set of shared contracts with per-pool ledgers.

### 1.2 V1 Features

| Area | V1 scope |
| --- | --- |
| Launch | One of three supply tiers, a single mint, zero creator reserve, and one or two 18-decimal stock tokens |
| Trading | Hookless pools on official Uniswap V4, with support for composing native routes |
| Custody | Permanent custody of launch positions, with fee collection and increases to original position liquidity as the only supported operations |
| Allocation | Fixed shares of 10% for the platform and 20% for LP, with the remaining 70% allocated among dividends, buybacks, and Dev rewards |
| Dividends | Users can enable, disable, or re-enable eligibility, accrue weight based on wallet holdings over eligible periods, and claim stock rewards themselves |
| Compounding | Pair the allocated balances of both tokens and add them to the original launch position |
| Buybacks | Separate public entry point that swaps actual stock for MEME and burns the acquired MEME |
| Backend | Reference prices, launch previews, indexing, public quotes, and maintenance status |
| Display | Launch details, data for both pools, a rewards dashboard, and public buyback and compounding history |

### 1.3 Scope Boundaries

V1 excludes basket tokens, custom multi-asset AMMs, Uniswap hooks, MEME transfer taxes, graduation migrations, and full-range backup positions. Cook neither operates USDT–stock pools nor allocates proceeds from those upstream markets. Cross-DEX routing and launch integrations with other DEXs are future extensions.

A dedicated market maker is optional. The initial MEME inventory supplies launch liquidity, and buyers subsequently add stock to the pool. Public buyback executors submit transactions without providing two-sided liquidity for each MEME.

## 2 Confirmed Decisions and Version Changes

### 2.1 Confirmed Core Decisions

| ID | Decision |
| --- | --- |
| C01 | Use the official Uniswap V4 deployment on BSC without forking Core. Set launch pool hooks to the zero address. |
| C02 | Each Cook MEME uses an ERC-20 contract with fixed 18 decimals and mints `S × 10^18` base units once for the selected supply tier. Supply can only decrease through burns thereafter. Holders can burn their own MEME, and each actual burn counts once toward total burned supply. |
| C03 | Creators choose one initial supply tier from 21 million, 1 billion, or 10 billion tokens. The free creator reserve is zero. |
| C04 | Bind at most two stock tokens and use two direct native stock–MEME pools. A launch with only one quote asset creates one pool. |
| C05 | There is no stock token allowlist. Each bound stock token must settle normally as an ERC-20 and satisfy `decimals() == 18`. |
| C06 | The creator chooses the initial inventory split. The backend provides value conversions, weight suggestions, and curve previews. |
| C07 | Both pools use the same valuation basis. With common reference prices, derive both prices from a single initial FDV. For manual pricing, the frontend and backend derive Pool B's starting price from Pool A's starting price and the creator's conversion rate. The contract receives each pool's initial price directly. |
| C08 | Create and seed all launch pools with single-sided MEME inventory in one transaction. At initialization, only dust from normal per-pool rounding can be burned. If any pool exceeds its limit, the entire launch reverts. |
| C09 | Principal in the initial launch position is permanently locked. External LPs can add liquidity, earn native fees, and withdraw their own positions normally. |
| C10 | Users choose a native LP fee of 1%, 2%, or 3%. Both pools for the same MEME use the same rate. |
| C11 | Cook allocates the actual proceeds received by its own launch LP positions during harvest, separately by currency. Proceeds include trading fees and each position's share of V4 pool donations. |
| C12 | The platform share is fixed at 10%, and the original launch position's compounding budget is fixed at 20%. |
| C13 | The creator configures dividend share D, buyback share B, and Dev share V. D+B+V must equal 70%. |
| C14 | Allocate by a token's registered role in its current launch pool. Allocate stock proceeds by purpose. Burn the D+B share of that pool's own MEME proceeds in the harvest transaction. |
| C15 | Dividends accrue holding-time weight only while eligibility is enabled. Users can disable and re-enable eligibility while retaining accrued weight and claim rights. Users claim rewards in stock tokens. |
| C16 | Stock dividends allocated on UTC day D fund the holding rewards for day D+1 and become claimable on day D+2. Cross-day rounding remainders follow the same rule when they produce a new dividend allocation. |
| C17 | Pair the assets in the 20% budget and compound them into the original launch range. Every compounding transaction requires a valid signed permit that the contract can verify on-chain. |
| C18 | Dividend claims and buybacks are separate. Claims do not execute swaps. |
| C19 | Anyone can trigger a buyback. The first buyback in a pool requires at least six hours after creation. Subsequent buybacks require at least six hours after that pool's last successful buyback. |
| C20 | At most one pool can execute a successful buyback in an EVM transaction, and total stock spending per execution cannot exceed 10% of the pool's current buyback budget. After the first success, a subsequent buyback for another eligible pool is skipped and the first result is retained. |
| C21 | Skip buybacks below the minimum amount. Skipped and failed calls do not consume the cooldown for a successful buyback. |
| C22 | Anyone can submit a buyback quote signed by the backend. The contract checks validity, requires the entire signed stock input to be filled, and enforces the signed minimum actual MEME output. |
| C23 | Cook does not manage USDT–stock markets. Existing upstream Uniswap V3 or V4 markets can be combined with launch pools through the official Router. |
| C24 | The launch fee is charged once per MEME at the same rate for a one- or two-pool launch. Deployment requires an explicit fee. The standard configuration is 0.01 BNB, `0` makes issuance free, and an omitted fee fails deployment. The amount is fixed after deployment. |
| C25 | The issuance fee recipient and the platform trading fee recipient are configured and accounted for separately and claim separately. The same address can hold both roles. Only the current recipient can transfer its role. Changing an address affects only that role. |
| C26 | Set a restricted quote manager address at deployment. It can be a multisig. The manager can rotate the signer and increment policyVersion, or increment the version while keeping the signer. Both operations immediately revoke all prior buyback and compounding permits. |
| C27 | A MEME launch must register a nonzero Dev recipient, which is permanently fixed upon successful creation. |

## 3 Asset Model and Roles

### 3.1 Terminology

| Term | Definition |
| --- | --- |
| MEME | An 18-decimal ERC-20 created by Cook with a fixed initial supply, such as CAT |
| stock | A MEME quote asset. It can be a tokenized stock or a regular ERC-20 created by a user. The name carries no Cook certification of real-world asset value. |
| Pool | A market identified by the official V4 PoolKey, which includes both currencies, the fee, tickSpacing, and hooks |
| Launch position | The LP position formed by seeding a pool with Cook launch inventory. Its principal is permanently locked. |
| Launch LP proceeds | Actual proceeds received in both currencies when the original launch position is harvested, including trading fees and its share of pool donations |
| Dividend budget | Allocated stock reserved for future full reward epochs |
| Buyback budget | Stock allocated to buybacks in a particular pool and still available to spend |
| LP budget | Stock and MEME allocated to compounding for a pool and still available to add to the original position |
| Initial FDV | Initial reference price per MEME multiplied by the entire initial supply. It measures valuation independently of actual funds and redeemable amounts. |
| Public execution | Anyone can submit the transaction, subject to the contract's checks for that operation. Buybacks and compounding require valid signed permits. Standalone harvests and empty-epoch rollovers require no price signature. |

### 3.2 Participant Roles

| Role | Actions |
| --- | --- |
| Creator | Choose launch parameters and the Dev recipient, pay the issuance fee, and create the MEME |
| Dev recipient | Claim and receive the project's Dev proceeds. This may be the creator, a separate wallet, or a multisig. |
| Trader | Buy or sell MEME through Uniswap or a compatible entry point |
| Holder | Enable dividend eligibility, claim matured stock rewards, or burn their own MEME |
| External LP | Manage their own positions and earnings using native Uniswap functions |
| Public executor | Submit fee harvests, compounding transactions, and buybacks that meet quote conditions. This can be an externally owned or contract account. |
| Cook quote service | Provide reference prices, launch previews, buyback limits, and compounding protections. The service has no ownership of launch principal. |
| Issuance fee recipient | Claim accrued one-time native issuance fees |
| Platform trading fee recipient | Claim the 10% share of launch LP proceeds allocated to the platform |

### 3.3 Asset Compatibility

MEME must preserve standard ERC-20 transfer semantics, with no buy or sell taxes, trading-address allowlist, additional minting, or arbitrary forced burning of other holders' balances. MEME may account for holding time internally. Normal transfers must avoid external calls to stock contracts, reward claims, and swaps.

When a holder calls `burn(amount)`, the contract deducts that amount from the caller's own balance and reduces totalSupply by the same amount. A burn exceeding the balance reverts. For eligible holders, record the burn timestamp as specified in Section 9.4 and preserve holding time accumulated before the burn.

At creation, the Factory reads `decimals()` from each bound stock token by contract address. If any call fails, returns undecodable data, or returns a value other than 18, the entire creation reverts. This precision requirement applies to stock tokens bound to launch pools.

Assets that interfere with native settlement, including fee-on-transfer, rebasing, or arbitrary transfer limits, are outside V1's compatibility guarantees. Frontend compatibility checks can flag known issues. Future changes to upgradeable or pausable tokens remain possible. Contain failures to the affected pools and reward assets.

## 4 Launch Parameters and Inventory Recommendations

### 4.1 Launch Form Fields

| Field | Input or source | Rule |
| --- | --- | --- |
| Name and symbol | User input | Write both to the MEME contract. Specify limits and character validation in the release configuration. |
| Initial supply S | Choose one of three tiers | 21,000,000, 1,000,000,000, or 10,000,000,000 tokens. S is measured in whole tokens. Each tier mints `S × 10^18` base units in one operation. |
| MEME decimals | Template constant | Fixed at 18, with no setting in the launch form |
| stock A | Contract address | The first quote asset in the initial form. A single-pool launch requires only the selected stock token. All bound assets must meet Section 3.3. |
| stock B | Contract address | Optional. The same compatibility requirements apply as for A. The address must differ from both A and MEME. |
| Inventory weights | User selection | 100% for a single pool. Two pool weights must total 100%. |
| Initial pricing | Reference FDV or a manually entered price in quote currency | Use a shared FDV when common reference prices are available. For manual pricing, use the selected stock starting price for one pool. For two pools, enter Pool A's starting price and how many B tokens equal one A token. |
| Fee rate | User selection | Choose 1%, 2%, or 3%. Both pools use the same fee. |
| D B V | User configuration | Nonnegative shares totaling 70%. The platform and LP shares are fixed. |
| Dev recipient address | Defaults to the creator's wallet | Change to another wallet or multisig before submission. The address must be nonzero and is permanently fixed upon successful creation. |
| Description, avatar, and social links | Optional before launch | The frontend and backend freeze these fields when issuance succeeds. No role can edit them after creation. Omitted fields remain blank. |

All final confirmations involving amounts must show human-readable quantities, original contract addresses, the selected network, and actual on-chain parameters. Match assets by more than their ticker.

### 4.2 Inventory Allocation

Let S be the initial total supply and wA and wB the inventory weights.

$$
Q_A=w_AS,\qquad Q_B=w_BS,\qquad w_A+w_B=1
$$

The contract allocates inventory using integer weights. In a dual-pool launch, round the first pool's allocation down and give the remainder to the second pool. Both allocations sum to the amount minted.

At pool initialization, verify each pool in MEME base units. Its remainder equals the allocation minus the amount actually deposited. It must match ordinary rounding from the liquidity calculation for that allocation and range, and it must be at or below the pool's cap. Burn dust only when both conditions hold and record the source pool and amount. Revert the entire launch if any pool fails. Dust allowances cannot be offset between pools. P11 determines the cap.

On successful launch, actual deposits plus burned dust across all pools equal the amount minted. Both currencies left over during subsequent compounding stay in that pool's LP budget.

Each launch pool must receive a positive amount of MEME and have a launch position with L > 0. Setting either weight to 0% switches to a single pool. For example, setting A to 0% gives B 100% of inventory. The creation transaction binds only B, initializes Pool B, and creates its launch position. Both the preview and the contract verify the minimum effective position and numeric limits.

### 4.3 Basis for Recommended Weights

Each bound stock token represents `10^18` raw units. The backend uses reference prices per stock token to estimate how much capital each pool can absorb. A price alone is insufficient to determine a suitable inventory weight. Without reliable demand data, offer an editable 50/50 baseline and avoid claiming an exact optimal split.

If the target net reference capital for the two markets at the same launch progress is RA and RB, the recommended weights are given by

$$
w_A=\frac{R_A}{R_A+R_B},\qquad w_B=1-w_A
$$

If the inputs are expected stock quantities NA and NB, use prices UA and UB to derive RA=NA×UA and RB=NB×UB first. Do not initialize both sides to one stock token and treat their price ratio as a depth ratio.

When the user adjusts the weights, the backend immediately updates inventory and reference price impact for each pool while maintaining one initial reference price for the MEME. The split is fixed after creation. The protocol does not move locked principal between pools.

## 5 Initial FDV and Launch Curve

### 5.1 Initial Price Conversion

Let M0 be the common initial FDV, S the full initial supply, and Ui the reference value per unit of the selected stock token. The initial reference price per MEME and each pool's starting exchange price are given by

$$
v_0=\frac{M_0}{S},\qquad P_{0,i}=\frac{M_0}{S U_i}
$$

P0i is denominated in stock/MEME. Use the full supply S as the denominator. The per-pool inventory wiS changes depth, and the two pools must share the same initial FDV for a given MEME.

For illustration, take S as 1 billion CAT, M0 as a USD 10,000 reference valuation, A at USD 100, B at USD 10, and a 70/30 inventory split. The initial reference price is USD 0.00001 per CAT. The starting prices in each quote currency are 0.0000001 A/CAT for Pool A and 0.000001 B/CAT for Pool B.

Reference prices are used for initial quotes and display. The deployed contracts do not use them to reset pool prices automatically. Price data must specify the exact token address, denomination, source, and timestamp. The price of a real-world stock with the same symbol does not establish an executable price for an arbitrary token.

### 5.2 Recommended Initial FDV

Base the recommended FDV on the launch depth the platform intends to provide. Stock face value and token supply alone are insufficient. The backend can work backward from a target sell-through and target net capital and also offer a custom value.

In the same curve scenario, where both pools sell at the same proportion u, and the upper limit of each pool is sufficiently high:

$$
R_{\mathrm{total}}\approx M_0\frac{u}{1-u},\qquad
M_0\approx R_{\mathrm{target}}\frac{1-u}{u}
$$

For example, if the two launch positions should receive about USD 10,000 in stock when each pool has sold 50% of its initial inventory, the corresponding initial FDV is about USD 10,000. That figure excludes fees and represents projected proceeds. It is neither prefunded nor withdrawable by the Dev recipient.

It is recommended that the default values and gears of FDV remain unchanged. See Section 20 for details. When a common reference market is unavailable, use the target starting price of the selected stock for a single pool. For a dual-pool scenario, enter the target starting price of Pool A (A/MEME) and the conversion rate r (B/A, i.e., the number of B corresponding to 1 A). Both the front-end and back-end values are converted using `Pool B target start price = Pool A target start price × r`. For example, if 1 CAT = 0.002 A and 1 A = 10 B, then 1 CAT = 0.02 B. The manually entered starting price and conversion rate must be positive. The results will be marked as the creator’s estimation.

When manual pricing is switched from dual pools to a single B pool, the confirmation page will retain the confirmed starting price for the B pool, along with the B/MEME unit. If the B price has not been determined yet, the creator can simply enter and confirm the starting price for the B pool. Both the frontend and backend will then generate a unique initialization price for the B pool based on this price.

Whether the price is derived from market conversions or manually set, the initial prices of each pool are directly used during the transaction creation process. The front-end and back-end systems are responsible for converting the minimum price of Pool B into the appropriate format, verifying the values of both pools, and generating the necessary transaction parameters. The contract only performs pool creation and range validation based on the parameters provided for each pool.

### 5.3 Single-Sided Launch Position

Create one wide-range launch position per pool. In the conceptual ordering with MEME as token0 and price expressed as stock/MEME, the range is [P0, Pmax] and the starting price is at the lower bound. Only MEME is needed to seed the position.

In practice, it’s necessary to sort the price directions based on the token addresses, handle decimal values properly, and ensure that the boundary values are aligned with the specified tickSpacing. If MEME is set to “token1”, then the direction of the unilateral intervals should be reversed. MEME cannot be hardcoded to always be “currency0”.

Read the launch position's liquidity L separately from the pool's active liquidity at the current tick. If MEME is token1 and the starting price is at the upper bound, the launch position can hold the full initial inventory while active liquidity at the current tick is zero. For both address orderings, verify that position L > 0 and MEME alone funds the initial deposit. After initialization, verify that a small stock → MEME buy executes and delivers a positive amount of MEME.

Tick alignment and integer precision can shift the executable starting price. The launch confirmation displays each pool's target price in its quote asset, aligned starting price, and relative deviation, which must pass the template's check. The chart and confirmation use the same position preview. Show the USD-equivalent FDV when a reliable USD reference price is available. Manual pricing retains quote-asset units and the creator-valuation label.

The width of the interval and tickSpacing are determined by the product template; they cannot be arbitrarily configured by ordinary creators. The template should verify the numerical range, the maximum liquidity per tick, and the availability of future compounding opportunities. It should not simply consider extremely strict tick intervals as the default safety measure for all launches. For specific parameters, please refer to Section 20. [U1][U9]

### 5.4 Native Curve Formulas

Plot each pool on the confirmation page using the position preview for the transaction about to be submitted. Include the aligned starting price, range endpoints, integer liquidity L, and estimated MEME deposited. On the horizontal axis, divide net MEME sold by the estimated amount deposited in that pool, excluding launch dust. At 0% sold, the chart shows the aligned starting price and the full estimated deposit still remaining. Section 5.1 always computes the target initial FDV from the entire initial supply S.

The following formulas describe the continuous model for concentrated liquidity. [U1] Ignoring integer rounding, the theoretical liquidity when all inventory Qi allocated to Pool i is deposited in [P0i, Pmaxi] is given by

$$
L_i=\frac{Q_i}{1/\sqrt{P_{0,i}}-1/\sqrt{P_{\max,i}}}
$$

Within the interval, the number of two coins in the launch position is:

$$
x_i(P)=L_i\left(\frac{1}{\sqrt P}-\frac{1}{\sqrt{P_{\max,i}}}\right)
$$

$$
y_i(P)=L_i\left(\sqrt P-\sqrt{P_{0,i}}\right)
$$

Let UI represent the percentage of the initial inventory that was sold. Thus, κi = √(P0i/Pmaxi). Then:

$$
P_i(u_i)=\frac{P_{0,i}}{[1-u_i(1-\kappa_i)]^2}
$$

If the reference price of the stock, Ui, remains unchanged, the reference value of the stock principal in the position is Ui × yi(P). Under the theoretical model where all allocated inventory is deposited into the position and the starting price equals the target starting price, this can be simplified to:

$$
R_i=w_iM_0\frac{u_i}{1-u_i(1-\kappa_i)}
$$

When the upper bound is far enough away, P/P0 approaches 1/(1-u)^2.

| Net sales ratio of raw inventory | Relative marginal price to the initial price |
| --- | ---: |
| 25% | 1.78 times |
| 50% | 4 times |
| 75% | 16 times |
| 90% | 100 times |

These formulas ignore fees, external LP participants, compounding, buybacks, and changes in stock reference prices. When the progress of the two pools is different, the values of Ri must be calculated separately and then added together. It is not possible to use the weighted average progress in the formula for a single pool. Actual transactions are based on the quotes of the native pool.

### 5.5 Limits of the Preview Curve

Initial FDV is a valuation figure and provides no proof of funds. P0 provides no guarantee of principal redemption. A pool initialized without stock has no pre-funded stock for sells.

Liquidity from external LPs and compounding into the original position can change the pool's active liquidity. The initial preview curve therefore cannot guarantee the terms of future trades. The original range has finite endpoints. If the inventory is exhausted or a direction has no liquidity, remove any indication that execution is guaranteed. Price and inventory conditions trigger neither a migration nor a principal withdrawal.

## 6 Atomic Launch and Permanent LP Custody

### 6.1 Single Creation Transaction

To create a transaction, it is necessary to perform the following actions completely and without any delays:

1. Verify that S belongs to one of the three levels, that the Dev payment address is non-zero, and that the precision of the bound stocks is verified individually. Also, verify the inventory weight, rates, and revenue allocation ratio.
2. Verify that the amount of native currency carried by the transaction is equal to the launch fee of this Factory. Record this as a transaction for the MEME launch.
3. Deploy MEME with a fixed precision of 18 digits, and transfer `S × 10^18` minimum units at a time to the launch process.
4. Create one or two hookless native PoolKeys based on the initialization prices provided by the caller. Then, verify the initialization status and expected prices for each pool individually.
5. Allocate the funds to the corresponding unilateral launch positions based on the inventory allocation.
6. The position is permanently held in a custody mechanism that does not allow withdrawals.
7. Register information such as MEME IDs, pools, positions, profit rules, and the contact information for dev team members.
8. According to Section 4.2, verify the actual deposited amount and the dust limit for each pool. After the verification is successful, burn the corresponding dust and trigger an indexable event.

Any failure reverts the entire issuance, including pool creation, fee payments, and mints. Official V4 supports creating a pool and adding liquidity in one transaction. [U2]

If any target PoolKey is already initialized, revert the entire launch. The Factory must let the same creator wallet keep the original launch parameters and retry with a different MEME address. Preview each pool's token ordering, PoolKey, and initialization parameters using the new address. The creator confirms the new preview before submission. The retry keeps the original target prices, paired assets, inventory weights, and revenue configuration and must pass each pool's initialization checks.

### 6.2 Permanent Lock

Cook's custody logic always owns the launch position. It can collect fees with zero liquidity change and add a positive amount of liquidity to the original position. It exposes no way to reduce launch principal, transfer the NFT, grant arbitrary approvals, or make arbitrary external calls to bypass the lock.

The non-upgradeable core must enforce principal custody, including against an administrator attempting recovery through an upgrade. Retain the NFT so the Vault can collect fees in the future. Official V4 can collect fees with zero liquidity change and leave principal in the position. [U3]

The lock removes the right to withdraw principal. The amounts of MEME and stock in the position still change as users trade. Added liquidity L and its principal are permanently locked under the same rules.

### 6.3 Creators and External LPs

The creator receives no free allocation and can buy MEME on ordinary market terms. Creation and the initial buy can be combined in a paid operation, with no free or discounted quota.

External LPs manage their positions using native Uniswap functions. Cook adds no restrictions to their principal, fees, or withdrawals and leaves the range choice to each LP. The official launch uses at most two bound stock tokens. Third parties can create other MEME markets.

### 6.4 One-Time Issuance Fee

The launch fee is paid in the native currency of the target chain, which is BNB on BSC. The deployment configuration must explicitly specify `nativeIssuanceFee`. A standard configuration example is 0.01 BNB. If this field is missing or empty, the deployment process will fail. Free launch is only available when `msg.value == 0` is explicitly set to 0. The fee amount remains fixed after deployment. Each successful issuance of MEME is settled once only, regardless of the number of pools, launch tier, or stock market conditions.

When creating a transaction, the fee amount for the current Factory must be paid exactly as specified by `msg.value`. Any overpayment, underpayment, or failure to create any pool will result in a full rollback of the transaction. Once successful, the entire amount will be credited to the native currency account of the issuer `issuanceFeeRecipient`. The platform's transaction fees are distributed to the recipient `tradeFeeRecipient`, who will receive 10% of the actual proceeds from issuing LP tokens. Both payment addresses are configured separately; you can use the same address if desired, and each recipient will receive their respective balances from their respective accounts through the corresponding channels.

## 7 Trading and Uniswap Routing

### 7.1 Ordinary Trades

Users can directly use the stock to trade MEME, or they can use the official Universal Router to combine existing markets. MEME does not charge any fees through transfer taxes or exclusive trading interfaces. The transaction fees are collected by the native swap mathematics of the launch pool.

Native trading fees are charged on the input asset. A stock → MEME buy produces stock fees, and a MEME → stock sell produces MEME fees. Subsequent allocation of Cook's own LP proceeds does not change how an ordinary swap routes. [U4]

### 7.2 Direct USDT and Multihop Routes

| Upstream markets | Cook Launch Market | Path |
| --- | --- | --- |
| No need for upstream markets | Uniswap V4 USDT/MEME | Buy or sell through the launch pool in one step |
| Uniswap V3 USDT/stock | Uniswap V4 stock/MEME | Official Universal Router supports one-click execution. |
| Uniswap V4 USDT/stock | Uniswap V4 stock/MEME | Official Universal Router supports one-click execution. |

All bound assets follow the same access rules defined by C05. The frontend identifies routes based on chainId and contract address. When the stock bound to a certain pool corresponds to the USDT configured in the target chain, the launch pool can provide a one-hop quote. For other stocks with upstream markets, `USDT → stock → MEME` or reverse paths can be created using the official Universal Router. Intermediate stocks are used by the Router for the second hop. User authorization for the input currency may occur independently, and two-hop swaps can be completed in the same transaction. [U5][U6]

For a buy, enforce the minimum MEME output actually received by the user. For a sell, enforce the minimum USDT received. If any hop fails or the final output is insufficient, revert the entire swap. Return residual assets after a successful swap. The frontend repository delivers transaction construction, display, and end-to-end acceptance for sales back to USDT using the official Router directly.

### 7.3 Verify Website Discovery and Contract Execution Separately

Routing requires an executable path. After a pool is created, the Uniswap website can take time to index or select it. Its filters consider assets, activity, liquidity, and intermediate tokens. [U7]

Verify three separate outcomes for V1. The official Router must execute the specified path. The Cook frontend must construct the standard transaction. The frontend must report whether the official website actually discovers the route for the target token and trade size. Pending discovery is a distinct status from contract incompatibility.

The front end will only indicate that the USDT path is temporarily unavailable when there are no viable quotes for direct connections or multi-hop paths in the selected direction. The project can still be launched, and original currency transactions will be displayed based on the quotes in this pool. Cook is not responsible for creating or maintaining the upstream market.

### 7.4 Fee Units

1%, 2%, 3% refer to the native LP fees configured in Cook’s launch pool settings. The actual transaction costs may include upstream pool fees and Uniswap protocol fees. In V4, the protocol fees and LP fees are independent parameters, and the actual effective fees are calculated according to on-chain rules. [U8]

| Numerical system | Denominator | Example/Example sentences |
| --- | ---: | --- |
| V4 Native LP Fee | 1,000,000 | 1%=10,000；2%=20,000；3%=30,000 |
| Revenue allocation per basis point | 10,000 | Platform: 10% = 1,000; LP: 20% = 2,000 |
| Inventory weight in BPS units | 10,000 | 70/30 equals 7,000/3,000 |

It is necessary to ensure that native rate pips and revenue allocation bps are not used interchangeably.

## 8 Launch LP Proceeds and Revenue Allocation

### 8.1 Eligible Proceeds

V4 pool `donate` increases the accrued fees of active LPs. When Cook harvests its launch position, use the Section 8.2 ratios to allocate the sum of trading fees and the share of donations actually received, separately for each currency. External LPs collect their own share of donations. Third-party pool proceeds and Uniswap protocol fees are outside the Cook ledger. [U4]

Record actual proceeds separately by poolId and currency. Measure the actual amount received by the specific fee collection operation. The shared Vault's total ERC-20 balance cannot identify a pool's current proceeds. Keep ledgers separate when several MEME tokens use the same stock token.

### 8.2 Allocation Ratios

The creators must set values for D and B, both of which must be non-negative, and must satisfy the following conditions:

$$
D+B+V=70\%
$$

For each harvest, select the matching column below using the addresses of the launch MEME and bound stock registered for the current pool. If a DOG project uses an existing CAT token as stock, CAT received by the DOG pool funds dividends, buybacks, and other purposes denominated in CAT. Only DOG received by that pool is burned directly at the project's D+B rate.

| Uses | The returns received through stocks | Amounts actually received from MEME |
| --- | ---: | ---: |
| platform | 10% | 10% |
| Original Launch Position LP Budget | 20% | 20% |
| Holder's stock reward budget | D | 0 |
| Pool stock buyback budget | B | 0 |
| Burn directly to MEME | 0 | D+B |
| Dev revenue | V | V |

Both pools use the same set of ratios. The ratios cannot be changed after they are created. It is not allowed to change the distribution from dividends to Dev income after the launch.

For example, with D=40%, B=20%, and V=10%, a harvest of 100 stock allocates 10 to the platform, 20 to LP, 40 to dividends, 20 to buybacks, and 10 to Dev. A harvest of 1,000 CAT allocates 100 to the platform, 200 to LP, 600 to direct burns, and 100 to Dev. These figures are illustrative and do not set a default template.

### 8.3 Revenue Ledgers

At a minimum, distinguish between the following types of liabilities or usage balances:

| ledger/book | Affiliation dimension | Usage restrictions |
| --- | --- | --- |
| The platform is waiting for you to claim it. | Currency and revenue attribution | Only those who receive payment for platform transaction fees can claim a 10% share of the recorded fees. |
| LP pending investment | poolId × Currency | It can only increase the original launch position of this pool. |
| Dividend budget | MEME × Reward Assets × Epoch | Only used for rewards for holders during the corresponding period. |
| Buyback available | poolId × stock | Only the corresponding MEME available in the specified pool can be purchased and used. |
| Dev is waiting to be picked up. | MEME × Currency × Development | Only the designated beneficiaries can claim the benefits |
| Revenue Allocation and Rounding Remainder | poolId × Currency | I will retain my share of the subsequent distributions and not take any actions that would benefit myself at the expense of the platform. |

The platform and developers can aggregate revenue for the same currency at the presentation level. However, the underlying data must be traceable back to its sources. LP and buyback budgets remain within their respective source pools, and no subsidies are allocated across pools.

### 8.4 Rounding Across Frequent Small Harvests

For each poolId and each currency, the cumulative amounts actually received F and the cumulative allocated amounts Aj for each purpose are maintained separately. Under the condition that the cumulative amounts actually received F are the same for the same pool and the same currency, the cumulative allocations for each purpose must be consistent. When calculating the profits of Uniswap V4 settlement positions, the results are rounded to the nearest integer. Therefore, different claim points may result in different cumulative amounts actually received. Cook updates the F based on the actual amount received. [U4]

$$
\mathrm{Entitlement}_j=\left\lfloor\frac{F\times bps_j}{10,000}\right\rfloor
$$

$$
\mathrm{NewAllocation}_j=\mathrm{Entitlement}_j-A_j
$$

After the new allocation, update Aj. The remaining amount after rounding is retained in the dedicated rounding remainder. It is not allowed to give the remainder to the platform or Dev after each round of rounding. Otherwise, the caller can change the allocation result by splitting the harvest.

Each harvest is checked against the same poolId and the smallest unit of the same currency: `previous rounding remainder + fees received in this harvest = sum of new allocations + new rounding remainder`. The newly allocated amount includes the historical rounding remainder from this release. For example, according to the ratio in Section 8.2, if 9 stock units are received at first, 5 units are distributed and 4 remain. When 1 unit is received second, a total of 5 units can be distributed, and the rounding remainder becomes zero.

### 8.5 Harvesting and Burning

Collect fees using the standard zero-liquidity-delta operation. Changes in principal are excluded from fees. Record the proceeds under the fixed allocation rules. The platform, Dev recipients, and holders claim through their own entry points.

A harvest batch verifies proceeds and allocates them per pool within the same transaction. If any pool fails, revert the entire batch, including all earlier collections, allocations, reward budgets, and associated MEME burns. The keeper retries a failed batch as single-pool calls. For each pool, the UTC day of the successful allocation is determined by the block timestamp and funds the next day's rewards.

Calculate the number of MEME units that are newly allocated to D+B according to Section 8.4. If the amount is greater than zero, it must be burned in the same transaction, resulting in a corresponding reduction in totalSupply. If the burning fails, the revenue allocation for this harvest will be rolled back.

Any assets that are directly transferred to the shared Vault and cannot yet be assigned to a specific pool will not be automatically counted as fees for a certain pool. It is also not allowed to withdraw any funds that are recorded in the ledger through any sweep operation. The actual managed balance must cover at least all the liabilities associated with the corresponding ledger; unallocated transfers will be displayed separately.

Stock rewards are only awarded when actual stock gains are received, and the value of D is greater than zero. When continuous selling actions primarily result in MEME fees, no additional stock rewards will be offered.

## 9 Holding-Time Dividends

### 9.1 User Eligibility

Users can obtain the qualification to receive dividends from a certain MEME through an on-chain operation. Once the qualification is obtained, there is no need to pledge any assets. The balance in the wallet that meets the requirements will be weighted based on the duration of ownership. The qualification does not carry over from the time it was initially obtained.

Users can disable and re-enable their own dividend eligibility at any time. Disabling preserves previously accrued weights and historical claimable amounts, and accrual is zero while disabled. Re-enabling resumes weight accrual based on the actual balance from the new on-chain timestamp. Transferring or selling MEME also preserves previously accrued rights. Externally owned accounts and contract wallets that can make the calls can participate. Do not restrict smart wallets using tx.origin.

It clearly excludes the MEME held by PoolManager, the protocol Vault, the launch process inventory, the burn address, and other fixed system accounts. V4 PoolManager is a shared contract; therefore, each PoolId cannot be treated as an independent ERC-20 coin address.

The MEME underlying external LP positions is held in PoolManager. Holding an LP NFT does not make that underlying MEME eligible for wallet dividends. External LPs earn native fees. An unknown third-party contract contributes to the reward denominator only if it opts in.

### 9.2 Time Weight

For user i and cycle e:

$$
W_{i,e}=\int_e \mathbf{1}_{i,\mathrm{eligible}}(t)\,b_i(t)\,dt
$$

The time weight of all eligible positions is:

$$
W_e=\int_e S_{\mathrm{eligible}}(t)\,dt=\sum_i W_{i,e}
$$

If the fixed budget for rewarding asset a during the period e is Dea:

$$
\mathrm{Reward}_{i,e,a}=\left\lfloor D_{e,a}\frac{W_{i,e}}{W_e}\right\rfloor
$$

The denominator uses the time integral of qualified positions. It cannot use totalSupply, final balance, or balance at the time of claim. The same CAT weight is used for both A and B stock rewards, regardless of which pool the user purchased from.

For example, the weight ratio between 1,000 CATs holding for 24 hours and 1,000 CATs holding for 12 hours is 2:1. “Complete cycle” means that the reward budget covers the entire UTC day, without requiring users to hold the tokens from start to end. Users who join midway through the cycle will be counted based on the actual time they spent participating.

If only one wallet contributes positive weights on a certain day, then the individual's weight will equal the total weight for that day. After the cycle ends, the user can claim all the rewards for that day. For example, if the daily budget is 100 A, and the only wallet with positive weights held only half of the A, the user can still claim all 100 A.

The design uses established TWAB cumulative-balance accounting. The reference implementation's activity period, account field widths, and history retention limits do not carry over. [U10][U11]

### 9.3 UTC Epochs and Budget Attribution

| Time points | behavior |
| --- | --- |
| Claim and revenue allocation of stock earnings on Day D | Record the dividend shares in the budget for day D+1. |
| D+1 day, 00:00:00 UTC | The corresponding reward cycle begins. The budget will be locked in for the duration of this cycle. |
| D+1 day, throughout the day | Cumulative holding time for each user and the overall system |
| Starting from 00:00:00 UTC on D+2 day | When the cycle ends, users can claim their final rewards. |

The distribution of stock dividends is determined based on the actual date of claim. Any accumulated transaction fees and pool donations will be used to support subsequent cycles. It is not possible to roll back reward cycles that have already begun or ended.

The rounding remainder accumulated over multiple UTC days. This amount is recorded when the first distributable integer share is generated during this harvest. For example, if the dividend ratio is 40%, and the cumulative income is zero before now. On Monday, 9 stock units were received, with 3 units being allocated as dividends and credited to the rewards for Tuesday. On Tuesday, another 1 unit was received, bringing the total number of allocated dividends to 4. The newly received 1 unit is credited to the rewards for Wednesday.

The contract uses timestamps to determine its epoch, eliminating the need for transactions to occur exactly at midnight UTC. Balances that remain untransferred for a long time should still be able to be accurately calculated based on cumulative values. The boundary between Beijing Time UTC+8 and UTC midnight is marked at 08:00 every day.

### 9.4 Checkpoints and Historical Data Retention

When eligibility or balance changes, first update the holder's cumulative weight and, if needed, the global cumulative weight using the old balance and eligibility. Then update the current balances and eligibleSupply. Cover transfer, mint, burn, opt-in, opt-out, transfers to self, and transfers between eligible and ineligible accounts.

Balances borrowed and returned at the same timestamp do not generate any additional token-seconds. Transfers between two valid accounts do not change the total eligibleSupply amount, but both parties’ historical records must be updated correctly.

The mature rewards in V1 do not expire automatically. It is necessary to maintain on-chain records that can restore the rights and interests associated with all completed reward cycles, or use equivalent loss-resistant rights consolidation solutions. It is possible to compress the records of the current cycle, but the cumulative information related to the historical rights and interests cannot be overwritten.

PoolTogether: The circular records and limited epoch bitmaps used in the system do not match Cook's claim period. If it exceeds one year or 256 cycles, the claim should still be valid. The history is only stored in the backend to ensure on-chain claimability. [U10][U11]

### 9.5 Claim Operations

The claim only settles and pays rewards for completed cycles. It does not trigger buybacks, does not involve selling MEMEs to complete rewards, does not force the harvest of all launched positions, and does not rely on real-time buyback quotes for online operations.

Users select reward assets and a set of ended epochs. V1 accepts up to 30 epochs and one or two of the bound stock tokens per transaction. Claim more than 30 epochs in batches. Historical entitlements remain available. Under P09, measure gas for a 30-epoch two-asset claim on the target chain before launch.

The contract identifies each entitlement based on (user, MEME, reward currency, epoch). Batch claims allow skipping items that have already been claimed. Duplicates within the same request are processed only once, while the remaining items continue to be settled. Items that have been skipped will not trigger any transfers or change the corresponding liabilities.

The claim entry point prevents reentrancy. Update the claim flags and liabilities for all payable items before the first external transfer. Pay the calling user directly. If any payment fails, revert every new payment, claim flag, and liability change from that transaction. Earlier successful claims remain valid. The user can retry with a functioning asset.

### 9.6 Zero Denominator and Rounding

The budget for this cycle will only be carried over to the next complete UTC cycle when the entire cycle ends and the total weight We is zero. As long as We is greater than zero, the claim rights for that cycle will be determined according to the formula in Section 9.2. This carryover can be triggered by anyone, and it requires a bounded batch parameter.

Each MEME is transferred separately based on the reward currency and the cycle of its origin. The adjustments involve deducting from the source budget, adding to the target budget, and marking those items as having been transferred within the same transaction. When the same item is submitted again, neither of the budgets will change. After transferring A currency, it is still possible to transfer B currency separately.

Unclaimed rewards in an eligible epoch cannot be recovered as dust. Remainders from rounding down per holder and unclaimed entitlements stay in their respective ledgers. They are never automatically assigned to the platform, Dev, buyback, or compounding. V1 exposes no administrator sweep for expired rewards.

## 10 Compounding into the Original Launch Position

### 10.1 Compounding Target

Each pool has one registered original launch position. Allocate 20% of the launch LP proceeds actually received to that pool's compounding budget. Use it to increase liquidity L in the same PoolKey, NFT, and tickLower/tickUpper range. Added principal is permanently locked.

V1 creates neither a full-range position nor a backup wide-range position and provides no migration or withdrawal of original principal for reallocation.

### 10.2 Sources and Pairing of Funds

Use only the stock and MEME allocated to the pool's LP budget. Pair them in the ratio required by the current price and original position range. V1 performs no swap to fund compounding. If either balance is insufficient, wait for that currency to accumulate.

Determine the amounts from the current price and original range. An equal-value split is not a general rule. Spending for each currency must stay within its LP ledger balance. Unused balances stay with the pool.

### 10.3 Execution Sequence

1. Read and display the state of the pool's original position and its LP budget.
2. Validate the compounding permit, target position, current range, and permitted price range.
3. Harvest the pool's position first and allocate the proceeds across all configured shares.
4. Credit the LP allocation to the available budget. Calculate added L from the post-allocation balances of both currencies, the current price, and the maximum inputs in the permit. If the available amounts alone are too small to meet the spending threshold or minimum added L, keep the harvest, allocations, and burns, and return with the original position's L unchanged.
5. Use the official liquidity increase action with explicit maximum inputs for both currencies to increase L in the original NFT.
6. When the increase succeeds, consume the compounding permit nonce in the same transaction, deduct the amounts actually spent from the LP budget, and record added L and the actual amounts of both currencies.

Harvest first so the PositionManager cannot realize unallocated fees during a liquidity increase and implicitly use amounts owed to the platform, dividends, or Dev as LP principal. Make no swaps that generate new fees between the last harvest and the increase. [U12]

If the liquidity increase fails, revert the entire compounding transaction, including its harvest, allocations, and burns. The standalone harvest entry point remains available.

Skipping the liquidity increase or reverting the transaction leaves the compounding permit nonce unconsumed. The caller can retry while the permit is valid. Each submission rechecks the permit, nonce, price range, input caps, and minimum added L. The same permit can succeed at most once even if multiple callers submit it.

### 10.4 Price and Amount Protections

Compounding can run immediately after a successful buyback when both LP balances and the compounding protections permit it. The six-hour cooldown and the 10% cap on the current buyback budget apply only to buybacks. Compounding draws from the pool's LP budget and leaves its last successful buyback timestamp unchanged.

Anyone can submit a compounding transaction. Before executing, the contract must verify a compounding permit issued by the quote service and reject requests without a valid signature.

The shared quote service signs short-lived compounding protections that bind poolId, tokenId, maximum spending for both currencies, minimum added L, acceptable price range, deadline, nonce, and policyVersion. These protections do not cause any swap to balance the assets. If the service is offline, holders of existing permits can still submit them subject to on-chain checks. After on-chain signer rotation, verify the new version under Section 14.3. Keep the budget when there is no valid permit.

Calibrate permit validity, acceptable prices, maximum inputs for both currencies, and minimum added L under P06. Hookless V4 provides no native TWAP. Do not present the current pool price as manipulation-proof. [U13]

### 10.5 Conditions for Deferring a Liquidity Increase

| conditions | behavior |
| --- | --- |
| After the revenue allocation for this harvest, the budgets on both sides are still insufficient to effectively increase the inventory. | Keep the revenue allocation results and the LP budget of this pool, and skip the additional investment. |
| The current price is not within the valid range of the original launch position | V1 is postponed for now; the range will not be expanded. |
| The amount that can be invested is too small to meet the minimum requirement for adding L units or reaching the required amount. | Keep this revenue allocation for now, and show the reason for skipping it. |
| The offered price has expired, or the price is far from the acceptable range. | Reject the current execution and obtain a new quote. |
| Tick capacity or native value limits are not met. | No investments needed; keep the budget intact. |
| Failed to transfer stocks or call native contracts during the actual trading session. | The entire compounding investment transaction is rolled back, including this harvest and revenue allocation |

Compounding adds depth inside the original range. Trading outside that range and immediate deployment of the full accumulated 20% allocation are not guaranteed.

## 11 Public Buybacks and Burns

### 11.1 Independent Operation and Eligibility

A buyback is an independent on-chain operation, separate from a holder's claim. Anyone can submit an eligible transaction, including users or contract wallets with no MEME, no dividend opt-in, or no dividends to claim. Buybacks also work when the dividend share is zero.

Public execution still requires a valid quote signed by Cook. After verification, the contract executes stock → MEME in the specified native pool and burns the MEME acquired by that swap.

### 11.2 Buyback Budget

Let Bp denote Pool p's available buyback budget immediately before execution. It consists only of stock harvested by that pool, allocated at share B, and still unspent.

Exclude unharvested LP fees, other pools' budgets, platform and Dev proceeds, dividends, the 20% LP allocation, unallocated direct transfers to the Vault, and all PoolManager reserves. Use the per-pool budget Bp regardless of the total balance of the same stock token in the shared Vault.

### 11.3 Six-Hour Cooldown

Each pool has its own cooldown. The first buyback can execute at `createdAt + 21,600 seconds`, measured from the on-chain creation timestamp. Subsequent buybacks become eligible at `lastSuccess + 21,600 seconds` after the last successful buyback for that pool. At or after that time, check the budget, quote, and other conditions. A buyback in Pool A does not reset Pool B's cooldown.

Only a completed swap and successful burn update lastSuccess. Reads, premature attempts, skips for small amounts, invalid signatures, and failed swaps or burns leave it unchanged. Passing the cooldown grants eligibility. Execution still depends on the other checks and requires a submitted transaction.

### 11.4 Per-Execution Cap of 10% of the Current Budget

The signed quote specifies the stock input q. The contract reads Bp again immediately before execution and checks the following bound.

$$
0<q\le\left\lfloor\frac{B_p}{10}\right\rfloor
$$

q is total stock spending including Uniswap swap fees. The budget pays no fee in addition to q. The executor pays its own BNB gas outside the stock buyback budget. V1 offers no executor subsidy and makes no deductions from dividends to fund one.

If Bp=1,000 and q=100 at signing, an increase to Bp=2,000 still permits only the signed input of 100. If Bp falls to 900, the quote exceeds the current cap of 90 and must be rejected. Do not change q to 90 and reuse the signature.

V1 has no separate fixed daily cap. With no new fees, four executions each spending 10% of the current balance spend 34.39% of the original balance in total. A future independent daily cap would need a defined measurement window and rules.

### 11.5 Minimum Amount and Skips

Define the minimum execution amount in base units of the pool's stock token. One stock token equals `10^18` base units. Avoid a uniform face-value threshold such as 100 tokens for every stock token.

The quote policy sets a minimum execution amount based on stock units, actual trade size, estimated gas, and minimum meaningful burn quantity. Include this positive threshold in the signed permit. Calibrate production parameters under P04 and P05.

If floor(Bp/10) is below the minimum execution amount or the quote's valid q is still too small, return a skip reason and retain the budget. A residual balance may persist. It provides no exception to the 10% cap and cannot be spent all at once to clear it.

### 11.6 One Successful Pool Buyback per Transaction

Each call accepts a single poolId. Across the platform, at most one pool can execute a successful buyback within the same EVM transaction. If Pools A and B both qualify and A swaps and burns first, B returns Skipped with the reason that a buyback has already succeeded in the transaction. A's result is retained. B's stock budget, permit nonce, and cooldown stay at their pre-call values.

Restricting function arguments or using ordinary nonReentrant cannot prevent sequential calls. The shared buyback executor can use a transaction-scoped flag. A success flag persists until the transaction ends. A revert or skip does not consume it. EIP-1153 provides transaction-scoped storage, and target environments on BNB Chain must be tested for BEP-343 support. [U15][U16]

The rule leaves ordinary user swaps available and permits a separate subsequent transaction to process another eligible pool.

### 11.7 Valid Quotes and Trust Boundaries

The backend issues an EIP-712 structured permit that binds at least the following fields.

| Fields | Purpose of constraints |
| --- | --- |
| Verify the contract version using chainId. | Prevent misuse across chains, contracts, and strategies. |
| poolId MEME stock | Fixed markets and assets involved in input/output processes |
| amountIn | Confirm the total amount of stock to be input this time: q |
| minMemeOut | Determined the minimum actual amount of MEME to be transferred. |
| minExecutionAmount | The minimum execution threshold in the original currency that this permit complies with |
| validAfter deadline | Effective time window, using absolute time. |
| nonce policyVersion | Prevent replaying of content, and support clear versions of quotation strategies. |

The contract determines the Router, native pool, output recipient, and burn destination. Callers cannot supply an arbitrary Router, calldata, or recipient. EIP-712 alone provides no replay protection. The application must check and consume the nonce. [U14]

The backend simulates the specified single-pool swap at a fixed block and checks it against that pool's historical observations, data freshness, abnormal price moves, and actual market depth. It withholds a valid quote if the history is insufficient, price data is abnormal, or the amount is too large. Cook can do this without operating a USDT–stock pool or requiring a USD price feed for every stock token.

This protection relies on a trusted off-chain quoting service. A signature attests that the service approved the quote. It does not establish a fair market price. A short deadline and minimum output cannot rule out sandwich trades within the permitted bounds. If the service goes offline, it stops signing new quotes. Anyone can still submit an existing quote. The contract checks validity, signer, policy version, nonce, cooldown, budget, and execution protections at execution time. Ordinary trades, standalone harvests, empty-epoch rollovers, and matured dividend claims can continue while the service is offline.

### 11.8 Buyback Execution and Success Criteria

1. Verify the pool registration, call parameters, signed quote, and nonce. If this transaction already contains a successful buyback, return Skipped under Section 11.6 before deducting from the budget.
2. Read Bp immediately before execution and check the six-hour cooldown, 10% cap, and minimum amount.
3. In an atomic, reentrancy-protected operation, deduct q once from the pool's available buyback budget and set the preliminary execution state.
4. Use the fixed official swap path to trade stock for MEME in this pool.
5. Measure the actual stock spent and the MEME newly received by this swap. The Vault's total MEME balance is excluded from output accounting.
6. Require a full fill. Actual total stock spending must equal signed q, and new MEME received must be at least minMemeOut. Revert the whole transaction if either condition fails.
7. Call burn on the MEME newly received in this buyback.
8. On success, retain the budget balance after step 3, consume the nonce, update lastSuccess, and emit the success event.

The swap and burn succeed or revert atomically. Preliminary state persists only on success. A failure rolls back the budget deduction and all other changes.

A buyback pays native swap fees and can generate new income for the launch position. Allocate it at a later ordinary harvest. The current transaction does not recursively harvest or buy back again.

### 11.9 Return Status and Records

| situation | Processing methods | Should the success time or budget be changed? |
| --- | --- | --- |
| Another pool within this transaction has been successfully repurchased. | This pool returns “Skipped”; the successful results from the previous pool are retained. | No (this pool) |
| Not cooled down yet | Preview message: “Skipped” will be returned when submitting the request. | No |
| No budget available, or the required amount is too small. | Return the specific reasons for skipping the operation. | No |
| No valid quotes available | The interface does not generate any executable transactions. | No |
| Invalid signature. Expired nonce has been used. | Refusal to execute | No |
| The input exceeds the 10% limit at the time of execution. | Rejected. Please provide a new quote. | No |
| Incomplete transaction details, insufficient output, or transfer failures have occurred. | The entire buyback amount will be returned. | No |
| Both “swap” and “burn” operations were successful. | Record the actual expenditures and the amount burned | Yes |

Events from a reverted transaction are also reverted. Explain failures with previews, simulations, and transaction receipts instead of relying on an on-chain failure event. Repeated failed or expired permit submissions must never extend the pool's cooldown.

## 12 Claiming Platform and Dev Proceeds

The platform and Dev recipients claim their recorded proceeds in the currencies actually received, with no automatic conversion to USDT or stock. Each entry point spends only the ledger amounts the calling recipient is entitled to claim. The overall Vault balance does not determine the payment.

Allow single-asset claims so an abnormal token cannot block other currencies. The two platform recipient roles can be transferred independently. Only the current recipient of a role can transfer it. When a transfer takes effect, the new address assumes the authority to transfer the role, all historical unclaimed proceeds, and future income. The old address loses authority over that role. The other role's recipient, permissions, and ledger are unaffected.

Only the nonzero Dev recipient registered at creation can claim the project's Dev proceeds, and payment goes directly to that address. If creator wallet X designates Y, only Y can claim and receive the payments. Once the project is created, the recipient is fixed, including for the creator, platform, and Dev.

Deduct the claim entitlement before the external transfer and revert the deduction if the transfer fails. Repeated claims must not pay twice. Platform and Dev recipients who hold MEME proceeds in eligible wallets can opt in to dividends and accrue weights under the same rules without a multiplier.

The one-time launch service fee and the 10% share of the platform’s revenue from the amounts actually received from launching LP are displayed separately.

## 13 User Pages and Workflows

### 13.1 Pages

| pages | Required information and operations |
| --- | --- |
| Project List | MEME identity, bound assets, base rates, creation date, verifiable prices, and transaction status. |
| Create Page | Stock address and precision verification, three-level selection for launch, inventory ratio, initial pricing and curve preview, rates, D/B/V, service fees, final confirmation |
| Project details | Pool list, source of prices, initial configuration, current supply, stock levels of each pool and project MEME trading volumes, USD transaction amounts and valuation coverage status, original currency trading and USDT buying/selling interfaces when prices are available, amounts actually received from LP launches, and purposes of the funds received |
| My dividends | Qualification status, current holdings and their weights, future budgets for each stock, as well as available rewards and claims. |
| Public buyback | Budget per pool, maximum amount of 10%, cooling status, availability of offers, execution button, and historical data. |
| Compounding records | Original allocation information, budget for two cryptocurrencies to be invested in, feasibility, cumulative actual investment, and additional funds available for investment. |
| Dev revenue | Display the claimed income and claims by project and currency |

### 13.2 Creation Process

The user enters the MEME information, selects a supply tier, and enters the stock addresses. The creation form checks each stock token's decimals. If a token does not have 18 decimals or its decimals cannot be read, show the reason on that field and block submission. Once the user selects the inventory weights, preview each pool's inventory and starting price under Section 5. For manual two-pool pricing, show Pool A's starting price, the creator-entered conversion rate, and the derived starting price for Pool B together on the confirmation page.

Next, select the shared fee rate and D/B/V. The interface displays the fixed 10% platform share and 20% LP share and verifies in real time that D/B/V totals 70%. Preview how proceeds are allocated for both stock and MEME receipts.

Before submission, confirm the actual contract addresses, amounts, initial prices, inventories, range summaries, and immutable rules. Show the Dev recipient separately and explain that it becomes permanent on successful creation. Read the actual fee from the target Factory. Display the issuance fee and estimated gas separately, and use the issuance fee as the transaction's native value. Paying it requires no stock approval. Show the expected amount deposited, expected dust burn, and applicable cap for each pool.

After broadcasting the launch transaction, store its chain ID and original hash. If receipt lookup times out or returns no receipt yet, display “Pending confirmation” and continue tracking the original transaction after refresh. While it is pending, do not prompt the user to retry with a different address.

After a successful receipt confirms, show the newly created MEME address, transaction link, and each actual pool's stock address, PoolId, and LP position identifier. If the confirmed receipt indicates failure, show the reason. Retry with a new address under Section 6.1 only after confirming that the broadcast transaction reverted because a target pool was already initialized.

### 13.3 Dividend Distribution Process

When the qualification is not enabled, the activation process and effective time are displayed. After activation, the current cycle's weight and the disablement option are shown. If disabled, it can be re-enabled later. The page also displays the cumulative weight accumulated so far, as well as the amount that can be claimed once it becomes available. The estimated rewards for the current cycle are displayed separately.

When claiming, you can select the “stock” option as well as those cycles that have already ended. The expected amount received will only include those items that have not yet been claimed. The page will display the estimated amount of gas required. After successful payment, please report the actual amount paid. The “buyback” button is not included in the process of claiming these items.

### 13.4 Buyback Flow

Anyone can view the buyback details. A connected wallet can submit an eligible buyback. Compute the current 10% maximum from the pool ledger and show the earliest next execution time, minimum threshold, signed input, minimum burn output, validity window, and estimated gas.

Show why a buyback is unavailable during the cooldown or below the minimum amount. Do not prompt users to send a transaction that cannot succeed. After success, show the stock actually spent, the MEME burned, and the new cooldown. The workflow requires neither token ownership nor a prior claim.

### 13.5 Display and Copy Requirements

| It can display the information accurately. | It shouldn’t be displayed in that way. |
| --- | --- |
| Launch of LP and amounts actually received (transaction fees and contributions from the pool) | The mandatory taxes applicable to all MEME transactions |
| Initial FDV and price sources | The required amount of funds has been raised or deposited. |
| The remaining amount for compounding and the principal amount already invested should be displayed separately. | All 20% have been automatically credited as LP. |
| Actual stock rewards under the fixed allocation rules | Guaranteed yield or fixed daily dividends |
| The earliest time when buyback can be carried out | Ensures automatic transactions every 6 hours. |
| Contract compatibility and actual status found on the official website | Any new token can be detected by the official website immediately |
| Address and source of the assets to be bound | Cook affirms the identity of stock tokens with the same name |

If both pools imply different prices after conversion using reference quotes, show their market data separately and identify price sources. Current FDV uses current totalSupply and the selected price source. Initial FDV retains the original launch parameters.

Include projects created directly through the Factory even when there is no corresponding off-chain preview. Read each pool's actual on-chain initialization price in its quote currency and mark the valuation source as “Not provided.” If displaying the ratio between the two initial prices, label it “Derived from on-chain initial prices.” The creator did not supply that ratio.

## 14 Backend Services and Data Interfaces

### 14.1 Service Responsibilities

The backend provides price references, launch previews, on-chain data indexing, dividend inquiries, buyback and compounding quotes, as well as maintenance status information. User assets and final rights are determined by on-chain rules. The backend cannot modify dividend amounts or withdraw LP capital through the database.

The frontend and backend treat the description, avatar, and social links of a successful launch as fixed display data for that project. The frontend only accepts them during creation. The backend disallows adding or rewriting them after launch, including for creators, Dev recipients, and platform administrators. The frontend and backend repositories deliver this feature.

The trading volume is only calculated based on the Swap events reported by the official PoolManager. It is filtered by the PoolId of the launch pool. This includes transactions that occur directly on Uniswap as well as those that occur through the Cook frontend. Pool donations and harvests are not included in the trading volume calculation. [U17]

For the same reporting period, compute per-pool volume in that pool's stock units by summing the absolute stock-side amount of each Swap. Compute project volume in its MEME units by summing the absolute MEME-side amount of each Swap across its launch pools. Include buys and sells. Count each Swap once per applicable metric.

For each Swap, multiply the absolute stock amount by a reliable USD reference price for that stock at the time of the trade, then sum across the reporting period. With complete coverage, show total USD volume. With partial coverage, keep showing volume in native token units and label the USD subtotal “Valued trade volume.” With no price coverage, show USD volume as unavailable.

### 14.2 Required Interface Semantics

| Ability | Requirements for Input and Output |
| --- | --- |
| Asset information | Return the following information based on chainId and address: decimal value, identifier, reference price, source, time, and compatibility hints. |
| Create a preview. | Verify the launch volume, stock accuracy, weights, rates, and D/B/V. Input values based on the common reference FDV or manual pricing. For each pool, return the allocated inventory, estimated actual deposited amount, dust level, target and aligned starting price, range, and L. Use the results from the preview on the confirmation page. The interface also returns the fees. If the verification fails, indicate the fields and reasons. |
| Create transaction structure | Return to the target Factory, structured parameters, the native coin value set according to the Factory’s launch fees, gas estimates, and simulation results. |
| Project and Pool Query | Return immutable configurations, PoolKey, positions, on-chain actual initial prices, supply volume, transaction status, and data blocks. The source of off-chain estimates can be marked as "not provided". According to Section 14.1, return the trading volume of each pool, the trading volume of project MEME, the USD transaction volume, and the market coverage status. |
| Account book query | Returned income, balance by pool currency, actual claims or contributions history |
| Reward Inquiry | Returns information on qualifications, cycles, weights, budgets, as well as amounts received and remaining to be received. Estimated values are not considered to be finalized yet. |
| Buyback preview | Returning values for Bp, 10% upper limit, cooldown, minimum threshold, availability, and reasons for availability. |
| Buyback permit | Returns the structured signature content, deadline, nonce, and policyVersion. No executable targets are returned. |
| Compounding Preview and Permit | Return the original position, two-currency budget, estimated investment, minimum additional L, and protection conditions. The issued permit is bound to the current policyVersion. |
| Transaction quotes | Returns the standard Uniswap path, minimum output, total costs, and authorization details. |

The name of the interface path can be determined during the technical design process. The aforementioned business semantics must not be omitted.

### 14.3 Pricing and Permit Services

Keep initial stock reference prices separate from buyback execution prices. Use the former for valuation conversions. For the latter, simulate the actual swap for the exact stock–MEME pool and input amount.

Use a fixed block, limited validity, and strict typed encoding for permits. Bind each permit to the target pool and use of funds. For buybacks, verify the six-hour cooldown and 10% spending cap under Section 11. For compounding, verify input caps for both currencies, minimum added L, and the allowed price range under Section 10.4. The quote service may decline to sign if it lacks data. Users can still create markets with compatible stock tokens.

Specify a restricted quote manager at deployment, optionally a multisig. Only this address can rotate the signer on-chain or independently revoke permits while keeping the current signer. Either operation increments `policyVersion` and emits an event in the same transaction. Buybacks and compounding accept only permits from the current signer and current version. A version change immediately invalidates all unexecuted old permits, including those with unexpired deadlines and unused nonces. Never reuse historical versions. Rotating back to an old signer does not restore old permits. An offline signing service alone does not change the on-chain version.

Keep signing keys out of the frontend, public repositories, and routine logs. Signer rotation governs quote authorization only. It cannot change launched MEME economics, user claims, or LP principal custody.

### 14.4 Indexing and Operations

Deduplicate indexed events using chainId, blockHash, txHash, and logIndex. Handle reorgs, backfills, and restarts. If the database cache disagrees with on-chain state, mark it stale and reverify. Avoid reporting incorrect claimable amounts or repeating maintenance actions.

Deployments can enable a shared keeper job to harvest fees periodically, roll over empty epochs, or submit eligible compounding and buyback transactions. After a failed batch harvest, retry pools individually under Section 8.5. Keeper jobs follow the same constraints as any public caller and have no special spending authority.

Follow project conventions. Use Docker, keep ordinary settings in config.yaml, and store secrets in .env or a secret manager. Produce structured logs and use UTC for service timestamps. Define Makefile up, down, and delete semantics explicitly. Production delete must never silently erase data.

## 15 Contract Responsibilities and Permissions

### 15.1 Logical Components

The responsibilities are divided as follows. It’s not necessary for each row to represent a separate contract. Shared logic can be merged into one contract or library. The final number of contracts will depend on factors such as code size, audit requirements, and gas consumption.

| Components | Range | Core responsibilities |
| --- | --- | --- |
| MemeToken | One MEME per item | Once minted, it follows the standard ERC-20 protocol. The burn process is also standard, and the holding time is recorded properly. |
| Factory | Shared across all platforms | Parameter verification, atomic creation, launch registration, and initialization configuration |
| LP Hosting and Cost Controller | Shared across all platforms | Permanent holding, zero L fees, revenue allocation based on pools, compounding of original positions |
| Reward module | Shared across all platforms | Qualifications, cycle budget, historical weights, stock claims |
| Buyback Execution Module | Shared across all platforms | Verify the quote, 6 hours, 10%, single transaction pool, exchange and burn |
| Official Uniswap contract | Reuse | PoolManager、PositionManager、Universal Router、Permit2 |

It is recommended to prioritize the use of a small number of shared business contracts, thereby avoiding the need to deploy separate instances of FeeVault, BuybackVault, and RewardVault for each pool. Any splits or mergers must ensure that the ledgers remain isolated, and that the principal funds remain intact throughout the process.

### 15.2 Immutable project parameters

After creation, the MEME address, initial supply, bound stock, inventory allocation, PoolKey, launch range, native rates, D/B/V, launch position identity, Dev payment address, and beneficiary rules are fixed. It is not possible for the backend or administrators to re-select assets, reallocate inventory, or use user rewards for other purposes.

The new product version can serve subsequent new launches, without changing the constraints on locked principal through upgrading the old managed logic.

### 15.3 Minimum Administrative Permissions

Public calls do not require a keeper white list. The on-chain bidding management address can only rotate the bid signers or increment the version to revoke old permits. Platform operations can maintain service configurations, and the project's fixed display information remains read-only as per Section 14.1.

| Operation/action | Permitters or Restraints |
| --- | --- |
| Creating a compatible asset market | Any user that meets the launch parameters and service fee rules |
| buying and selling | Native Uniswap traders |
| harvest | Any user can participate, and funds will only be deposited into the designated account. |
| Natural compounding | Any user can submit a valid signature permit, and only the LP budget in this pool can be consumed. |
| Buyback | Any user can submit a valid permit and meet the strict requirements. |
| Enable or disable the ability to receive dividends. | The user himself/herself |
| Claim dividends | The beneficiary himself/herself; the acceptance rules are fixed. |
| Claim launch fees or platform transaction revenues | They will be claimed by issuanceFeeRecipient and tradeFeeRecipient through their respective interfaces. |
| Role of transferring launch fees or platform transaction revenue collection | This role can be transferred only to the current payee associated with that role. The new address will assume the permissions and benefits associated with that role. See Section 12 for more details. |
| Claim Dev benefits | The Dev payment address registered for the project has been called upon to receive payments. |
| Replace the key or revoke the permit independently | It refers to the quotation management address specified during deployment. Multiple signatures are allowed. Changing the signer requires an incremental update to policyVersion, and both actions generate corresponding events. |
| Liquidate the principal and modify the economic rules that have been implemented | There is no legal way to get in. |

Permit expiration can pause only the associated buyback or compounding operation. Ordinary MEME transfers, Uniswap swaps, and matured dividend claims remain available. Quote signers cannot choose arbitrary execution targets, replace fund custody logic, or spend beyond the authorized budget.

### 15.4 Official Deployment References

During implementation, it is necessary to select the appropriate BSC contract version from the official deployment list. Additionally, ensure that the chainId, address, code hash, and dependencies are fixed, and verify these values in the target chain. It is not allowed to use addresses from other networks or older versions of the Universal Router command list.[U18]

The official Instant Launch and FeeSplitter are structural references, not actual BSC dual-stock solutions that can be used directly in this requirement. Cook still needs to implement compatibility with bound stocks, three-tier issuance, dual pools, rewards, and custom ledgers, and verify these aspects separately. [U19]

## 16 State Model and On-Chain Events

### 16.1 Required Entities

| Entity | Minimum fields |
| --- | --- |
| Launch | MEME, creator, Dev payment address, initial supply, time, bound assets, weight, common rates, D/B/V. The front-end displays the pricing basis and available reference FDVs. |
| LaunchPool | PoolId, PoolKey, stock, tokenId, initial inventory, initial price, price range, initial value and current value of L |
| FeeLedger | poolId, currency, amounts actually received, cumulative distributions for each purpose, rounding remainder, rounding remainder |
| RewardAccount | MEME, users, qualifications, cumulative personal history, periods of received benefits for each asset |
| RewardEpoch | MEME, reward tokens, UTC epoch, budget, whether the process has completed, whether it involves rolling over empty cycles. |
| BuybackState | poolId, budget for stocks, createdAt, lastSuccess, nextNonce, total expenditures that have been successful, and burn amount. |
| QuotePermit | Type, pool, amount boundaries, price protection, validity period, nonce, policy version, signature |
| ExecutionRecord | Transactions, blocks, log indexes, actions, actual asset changes, status, and explanations for those changes. |

### 16.2 Statuses

Successful launch requires no graduation state. A launch position can be at its single-sided starting point, in range, close to inventory exhaustion, or temporarily inactive. These statuses describe trading availability and trigger neither migration nor unlocking.

Distinguish at least upcoming, active, ended and claimable, zero weight awaiting rollover, and rolled over epochs. Do not backfill a budget after the epoch starts. Track claim deduplication separately by asset.

Compute buyback eligibility from the budget, cooldown, minimum threshold, quote, and market conditions. Distinguish cooldown, insufficient budget, no valid quote, executable, and execution failed in the UI.

### 16.3 Event Semantics

The following table lists the names of V1 business events and the fields required for their acceptance.

| Events | Key content |
| --- | --- |
| LaunchCreated | MEME, Creator, Supply Quantity, Bound Assets, and Invariant Configurations Summary |
| PoolRegistered | PoolId, PoolKey, stock, inventory, original position, tokenId, and range |
| CreationFeePaid | Each successfully launched MEME is recorded once, including the MEME address, payer, amount of native currency, and the distribution fee allocation. |
| FeesHarvested | The launch of a single pool will result in the claim of actual earnings based on the currency used. This includes the portion of the pool donation allocated to this launch. |
| RevenueAllocated | poolId, currency, additional allocations for each purpose, and rounding remainder |
| DividendEligibilityChanged | MEME, Users, Effective Dates, and Changes in Qualifications |
| RewardBudgetFunded | Source pool, MEME, stock, target epoch, actual budget increment |
| EmptyEpochRolled | Empty cycles, assets, amounts, and target cycles that have not yet begun. |
| DividendClaimed | Users, MEMEs, stocks, cycles, and actual payments |
| CompoundExecuted | Original inventory, actual investment in both currencies, and actual additional resources available |
| BuybackExecuted | poolId, actual expenses, MEME burn amount, nonce, successful time |
| BuybackSkipped | Having a pool of explainable tasks without any execution issues doesn’t mean success. |
| MemeBurned | Each actual burn corresponds to a burn record, which includes MEME, source type, quantity, and the latest totalSupply. When the source type is “holder”, the burner is recorded; the source pool is left blank. Records related to issuance dust, revenue allocation, and buyback burns correspond to the source pool. |
| RevenueClaimed | Beneficiaries, currency, amount, and source of funds |
| QuotePolicyChanged | Replacing the key or performing an independent revocation. The signature and new policyVersion will take effect after this operation is completed. |

Reverted on-chain transactions retain no events. Derive failure status from simulation and receipts. Retain the source block for every indexed record so the indexer can handle reorgs.

The cumulative amount of burns is only summarized based on actual burn records. The number of burns recorded in BuybackExecuted is used to explain the corresponding buybacks, and the corresponding MemeBurned is counted once in the total. When multiple actual burns occur within the same transaction, they are counted individually. By comparing with the same confirmed block, the cumulative amount of a MEME should be equal to its initial minting amount minus the current totalSupply.

## 17 Handling of Exceptions and Economic Boundaries

### 17.1 Failure Isolation

| situation | Product behavior |
| --- | --- |
| Any pool in the batch harvesting process failed. | Rollback for the entire batch. The maintenance end is split into individual pools for retry. The revenue allocation is calculated based on the UTC date of the actual retry attempt. |
| Failed to initialize or add funds to the second pool. | The entire creation process is reversible. No unfinished products are left behind. |
| The target pool has been initialized. | This launch will be rolled back. Wallets created previously can retain the launch parameters. Preview the new MEME address and try again. |
| A stock is currently paused from being transferred. | Related operations failed. Other pools and other reward assets continue to have their own separate access points. |
| Quotation issuance service operates offline. | Stop issuing new offers. Buybacks or compounding permits still can be submitted, but they must be verified on-chain during execution. Independent harvest, empty cycle transfers, regular transactions, and mature claims remain available. |
| The LP budget consists of two components that do not match each other. | The original currency remains retained, and the page indicates that it will be compounded in the future. |
| The launch is inactive, or there is insufficient capacity at the endpoints. | The compounding will be postponed. The range will not be expanded, and the principal will not be withdrawn. |
| No maintenance actions have been triggered. | Pending funds remain in their respective accounts; no false claims of completion of tasks are made. |
| The amount of shares repurchased is too small. | Skip this step. No cooldown, no consumption of nonce resources. |
| The buyback transaction failed. | Input, output, budget, nonce, overall rollback of the clock. |
| The total weight of eligible positions in completed periods is zero. | Transfer the budget for this cycle to the complete cycle that has not yet begun. |
| Index is outdated or needs to be reorganized | Mark data blocks as delayed or obsolete, avoiding duplication of benefits that occurs through caching. |
| No quotes available for this route. | The displayed path is currently unavailable. Please keep the original currency trading entrance. |

### 17.2 Economic Links Between the Two Assets

The two pools share the same MEME token. Therefore, they cannot be considered assets that offer economic risk isolation. If B token becomes subject to malicious issuance or loses its market value, someone might use B to exchange for MEME tokens. Then, they could sell those MEME tokens back into Pool A, thereby obtaining the A tokens that have already been accumulated there.

Independent accounting can prevent contracts from misusing rewards or budgets from other pools. However, it cannot completely eliminate the impact of cross-pool price fluctuations caused by normal trading activities. The 80/20 inventory ratio doesn’t mean that losses in one market can be limited to 20% of the total inventory. By choosing assets to bind with, the creator determines the risk level that this MEME is willing to take.

### 17.3 Sources and Limits of Proceeds

The revenue from external LP positions is determined by Uniswap’s native rules. Cook cannot extract any share of the platform or holder profits from this revenue. Third parties can create pools with different fees or other assets; these markets are not required to charge Cook any fees. The fewer transactions that occur through the official launch positions, the less revenue can be allocated to them.

Holder rewards come from the stock proceeds actually received by the launch LP and allocated to dividends. Buybacks, burns, and permanent LP custody do not guarantee price appreciation. A zero creator reserve does not establish a reliable value for any stock the creator controls.

### 17.4 Limits of Price Protection

The six-hour cooldown and 10% cap constrain frequency and per-trade exposure. They provide no evidence that the execution price is fair. A backend signature cannot make a price from a thin or manipulated market trustworthy. Simulate the actual input amount and reject abnormal conditions. Current spot or an arbitrary caller-supplied minOut cannot protect public funds.

A compromised signer can put budgets it can authorize at risk. Enforce hard caps, fixed execution targets, and separation of funds independently on-chain. The signing key cannot access launch principal, dividends, or Dev funds.

## 18 Non-functional Requirements and Performance Metrics

### 18.1 Gas and Scalability

Ordinary swaps never trigger harvesting, dividend payments, compounding, or buybacks. MEME time accounting must not iterate over holders. Claims accept an explicit bounded set of epochs. Compounding and buybacks operate on one pool at a time.

Measure actual proceeds per pool in batch harvests. Determine the batch cap by measuring P09 and apply the atomic settlement rules in Section 8.5. Accounts with unclaimed rewards more than 256 epochs old must still be able to claim in batches. Unbounded array iteration must never make claims permanently inaccessible.

Any gas target must be measured on the BSC target deployment, covering initial and subsequent transactions, different address sorting, external LP, cross-tick, dual reward claims, and historical duration. The document does not pre-commit to the values of gas that have not been measured.

### 18.2 Reliability and Accounting

Maintain the on-chain invariant that actual custody balances cover all recorded liabilities. The backend reconciles cumulative fees, allocations by purpose, actual payments, LP inputs, and burns per pool. On any discrepancy, pause the relevant quotes and alert operators. Do not alter user entitlements to hide a discrepancy.

Both successful buybacks and successful compounding use the actual asset changes to record results, without using transaction request values to replace the results. Inventory dust, fee rounding, unclaimed rewards, and unassigned transfers must be separated.

### 18.3 Observability

| indicators | Uses |
| --- | --- |
| Creation success rate and reasons for failure | Identifying parameters, performing preliminary initialization, and handling compatibility issues with assets. |
| The trading volume of each pool, the trading volume of MEME items, and the coverage rate of dollar-valued assets | Verify that the transaction is in original currency, and compare it with the US dollars converted at the transaction time. |
| Amounts actually received for self-owned LP and cumulative distribution for various purposes | Verifying income distribution |
| Remaining balance and maximum waiting time for compounding of stocks and MEME | Identify insufficient ratios and regions where activity is insufficient. |
| Per pool, the budget for buybacks, the success rate, as well as reasons for failures and skipped attempts. | Check the 6-hour deadline and 10% execution criteria. |
| Cumulative burn and sub-items | Check the items of launch dust, revenue allocation, buyback, and active burns by holders separately. The sum of all these items should equal the cumulative number of burns. |
| Reward cycle budget, received/received not yet, empty cycles, carryover information | Verifying the rights and interests of the holder |
| Quotation delay, rejection rate, signature validity period | Observe protection policies and availability levels |
| Index block height, reorganization, and reconciliation differences | Ensuring the correctness of displayed information |

## 19 Acceptance Checklist

The following are the acceptance criteria that must be met during subsequent development. The current document does not indicate that these scenarios have been implemented or passed. The amount testing is based on the original integer units, and the stock is counted based on each `10^18` original unit.

### 19.1 Launch and Trading

| Number | scene | Through standards |
| --- | --- | --- |
| AC01 | The three launch versions are distributed in separate pools. | The third batch reads `decimals() == 18` one by one, and the mint quantity is checked to be `S × 10^18` minimum units. The initial deposited into the position for the unique permanent launch position equals the mint quantity of that batch. The success page only lists the stock address, PoolId, and LP position identifier of this pool. |
| AC02 | Dual-tank configuration: 70/30 or 90/10 | Two pools of atoms were created, with the total inventory not exceeding the supply. The denominator of FDV remains to be all S. The success page lists the stock addresses, PoolId, and LP position identifiers for Pools A and B, which are consistent with the records on-chain. |
| AC03 | Initial dust boundary and launch rollback | When all other launch conditions are met, the normal rounding of the remaining amount equals the upper limit of the available tokens. If the amount exceeds the upper limit by 1 MEME unit, the transaction will be rolled back. Tests were conducted to check for situations where the amount exceeds the limit in a single pool, only in pool A or B in a dual pool, or the remaining amount is within the limit but does not match the normal rounding result. If any of the pool verification, initialization, or deposit operations fail, the entire pool creation, minting, depositing, burning, and service fees will be rolled back. |
| AC04 | Building pools and initial buying under two different address sorting methods | Set MEME to token0 and token1 respectively. When all other launch conditions are met, directly allocate tokens to each pool without the need for a stock conversion rate. Verify that the launch position L is greater than 0, that only MEME is initially invested, and that the stock amount is zero. Then, use a small amount of stock that can generate a non-zero output to complete the first purchase. The buyer will actually receive MEME in return. The coverage of MEME is token1, and the initial price should be above the upper boundary of the range. The current tick active L should be zero. The preview should show the actual initial price after alignment, with any deviations within the template limits. |
| AC05 | Accuracy of stock binding | Other conditions are met. It’s possible to create 18 non-recommended ERC-20 tokens. If either A or B consists of 6 or 8 characters, or if the precision reading fails (resulting in invalid values), the preview will indicate the specific asset. Direct invocation of the Factory function will also trigger a full rollback of the transaction. |
| AC06 | Same symbol, different addresses | Do not confuse market conditions, pools, balances, and budgets with each other. |
| AC07 | Retry after a target pool is already initialized | The first launch reverts and accrues no issuance fee. The same wallet keeps the name, symbol, supply, paired assets, target starting price, weights, fee, allocations, and Dev recipient and previews a different MEME address. With the new address and all other checks passing, the actual deployed address matches the new preview and the successful launch fee is charged once. |
| AC08 | Three types of rates | 1%, 2%, 3% values can be used for creation. These values are consistent with those used in the MEME pool and cannot be changed. |
| AC09 | Invalid parameters | Preview and on-chain creation both reject supply outside the supported tiers, such as 100 million tokens. They also reject duplicate stock tokens, excessive weights, invalid ranges, or D+B+V other than 70%. |
| AC10 | External LPs | It is possible to continuously add positions, claim one's own fees, and withdraw one's own principal. |
| AC11 | Permanent custody | No entry point can decrease launch liquidity L, transfer the NFT, grant arbitrary allowances, or recover principal through an upgrade. |
| AC12 | From V3 to V4 multi-hop connection | The official router can seamlessly convert USDT into stock and MEME. Users don’t need to access their wallets during this process. |
| AC13 | V4 to V4 multi-hop connections | The same process was completed, and ultimately, minOut took effect. All remaining assets have been properly handled. |
| AC14 | Failure in any of the key steps during the multi-hop process | The entire swap rollback process was completed successfully. No surprises here; it’s just the first step in the process. |
| AC15 | First authorization | The front end can accurately distinguish between USDT approval and multi-hop swaps. |
| AC16 | Found on the official website | Record the target assets, amounts, dates, and actual pricing results. Compatibility issues will not be automatically included in the records. |

### 19.2 Fees and Compounding

| Number | scene | Through standards |
| --- | --- | --- |
| AC17 | Received stocks | Rounding remainder: 10% for the platform, 20% for LP, and the remaining for D/B/V. Each pool and each currency should be checked according to the equations in Section 8.4. In the example where 9 units and 1 unit were received respectively, 5 units were distributed for the second time, and 4 units of the historical rounding remainder of the same currency in this pool were used. |
| AC18 | Received MEME | The platform 10%, LP 20%, and Dev V. In the same harvest, the totalSupply decreases by the amount newly allocated to D+B. MEME revenue allocation does not generate any stock liabilities. If the burn fails, the charges, revenue allocation, and supply changes will be rolled back together. |
| AC19 | Different roles can be assumed within the same currency, across different pools and projects. | When DOG is bound to CAT, the amounts actually received from DOG for CAT are allocated according to the stock. The dividend and buyback budgets are recorded under CAT. Only when DOG is actually received, will DOG be burned according to the D+B of this project. CAT's own launch pool is allocated separately according to its registered role. Each pool only consumes the balance allocated to its corresponding purpose. |
| AC20 | External LPs have been added. | Only the amounts actually received from the own positions are allocated. The total amount is not estimated based on the total trading volume, and any excess amounts are not recorded. |
| AC21 | Repeat harvest | With no new fees, the harvest makes no duplicate allocations. |
| AC22 | Revenue allocation for the same cumulative amounts actually received | Fixed the same pool, the same currency, and the revenue allocation ratio. When the cumulative amounts actually received for multiple harvests are the same as those for a single harvest, the allocated amounts for each purpose and the remaining rounding remainder will be consistent. If there are differences in the original amounts actually received, then each purpose will be reconciled according to the amounts actually received. Cross-day dividends are accepted according to the acceptance criteria specified in AC29. |
| AC23 | Donations to the Vault and direct transfer of funds to the Vault | After donating stock or MEME through the V4 pool, the amounts actually received are harvested according to the launch positions. AC17 or AC18 will be executed accordingly. The trading volume generated by the pool donation itself is zero. Any funds transferred directly to the Vault are only recorded as unassigned transfers. The distributable income of each pool remains unchanged. |
| AC24 | It will only be eligible for compounding after this harvest. | When the original stock LP budget is zero and there is sufficient resources on the MEME side, if the revenue allocated from this harvest allows both coins' budgets to reach the threshold for adding more tokens, and if the permit conditions are met, then the addition of tokens can be completed with the same amount of funds. The actual expenditure is subject to the budget of the LP in this pool after revenue allocation and the upper limit of permits. |
| AC25 | Success in compounding | The original NFT and range remain unchanged. The L value only increases, and the actual expenditure for both coins does not exceed the LP budget of this pool. The unused balance is retained and not burned as part of the launch process. |
| AC26 | Insufficient funds after harvesting, or failed additional investments. | When the amount is insufficient, keep the revenue allocation for each purpose, the distribution of dividends for the current day, and the corresponding MEME burn. The LP balance remains in this pool, and the original position L remains unchanged. If the amount meets the requirement but the additional positions fail to be added, the entire process will be rolled back. After verification, the position L, the account books for each purpose, the balance of both tokens, and the total supply of MEME will be restored to the state before the call was made. |
| AC27 | Interval inactivity or insufficient capacity | Compounding is postponed. Independent harvesting and mature claims will not be blocked. |
| AC28 | Buyback after the initial purchase, with protection against further buybacks | After the successful buyback, the LP budget for both tokens in this pool and the conditions for compounding can be used to request a permit for compounding. This can be done with a valid signature. Even if the amount invested from the LP budget exceeds 10% of the current buyback budget, the permit can still be granted. After the compounding is successful, the last successful buyback time will remain unchanged. Permits will be rejected if there is a lack of signature, the signature is invalid, or the permit protection boundaries are relaxed. |

### 19.3 Holding Time and Dividends

| Number | scene | Through standards |
| --- | --- | --- |
| AC29 | UTC Time Zone Boundaries and Cross-Day Rounding | The harvest events on UTC 23:59:59 and 00:00:00 of the next day will each receive funding for the following day. According to the 9+1 minimum unit example mentioned in section 9.3, the budget for Tuesday will increase by 3 units, and the budget for Wednesday will increase by 1 unit. The budgets that were already locked in on Tuesday will remain at 3 units (since there are no additional revenues in this case). |
| AC30 | Not called at midnight | Subsequent queries can still accurately retrieve the weights for each period, without the need for a dedicated “keeper” for each hour. |
| AC31 | Enable qualifications and unique positive weights during the process. | Only the actual holding time after the wallet is activated is considered. If the wallet contributes positive weights throughout the day, but only holds the assets for half the day, then the entire daily budget of 100 A can be claimed by that wallet. The amount carried over for the empty period will be zero. |
| AC32 | Disabling, re-enabling, and historical claims | Eligibility is disabled at 00:00 UTC and the balance stays at 1,000 CAT. Enable at 08:00, disable at 12:00, re-enable at 18:00, and stay enabled until midnight. Eligible time is 4 + 6 = 10 hours, giving a weight of 10,000 CAT·hours. Prior weight and earned entitlements remain available. The holder can still claim after disabling eligibility or selling all CAT. |
| AC33 | Eligible transfer combinations | Both individual and global denominators are synchronized correctly. Self-transfer operations are not counted twice. |
| AC34 | Repaid through borrowing in the same transaction | Balances at the same timestamp do not generate additional weights. |
| AC35 | Continue with the transfer after the cycle ends. | Unable to modify the weights of completed cycles. |
| AC36 | System address | PoolManager, Vault, etc. cannot be included in the denominator for dividend distribution. |
| AC37 | Dual stock mixed claim | On Monday, item A has been paid for. The other three items still need to be settled. When making an A/B split between Monday and Tuesday, item A on Monday can be skipped. The remaining three items will be paid for when the transaction is successful. If any of the payment requests fail, there will be no additional payments, no changes in status, or any liabilities incurred. Item A on Monday will still be considered as already paid for. Repeated attempts at making payments, repeated requests, or repeated transfers will not result in duplicate payments. |
| AC38 | A reward token has refused to be transferred. | The rights and interests will not be lost. You can choose another normal asset to claim independently. |
| AC39 | Division by zero and repeated carryovers | The 100 A units from the empty cycle can only be transferred to the next target cycle that has not yet started. When the second caller makes another submission, the source budget remains zero, and the target budget increases by only 100 A units. The B coins from the same source cycle can still be transferred independently. |
| AC40 | Long-term historical rights and claim limits | Up to two types of stocks can be claimed for each 30 completed epochs. Submissions of 31 epochs or more should be rejected. Submissions in batches can be processed normally. Rights that exceed one year or 256 epochs can still be claimed, with no need for reclamation or bitmap reuse. |
| AC41 | Reward margin | Funds that are not claimed will not be considered for recycling |
| AC42 | Quotation issuance service operates offline. | After obtaining a valid permit for compounding or additional investments in advance, the issuance of services can be stopped. However, this rule still applies when on-chain conditions are met. Permits that have expired, been revoked, or been consumed should be rejected. Independent harvesting, cycle-ending, and mature claims do not require price signatures. |

### 19.4 Public Buybacks

| Number | scene | Through standards |
| --- | --- | --- |
| AC43 | Non-holder status: Contract wallet with zero dividends. | All eligible independent buybacks can be submitted. There is no requirement to claim them first. |
| AC44 | Six-hour boundary | After the last successful attempt, it took 21,599 seconds to complete the process. After 21,600 seconds, other verifications can be carried out. |
| AC45 | First buyback | Starting from the on-chain time when the creation of this pool was successful. The 21,599 second is unreachable. The budget, nonce, and successful time remain unchanged. The 21,600 second meets the cooling conditions, and other on-chain conditions are also met, allowing for the first successful buyback. |
| AC46 | Small amount skipped | The budget, nonce, and cooling processes do not affect the execution of the task. There is sufficient budget available for the task to be carried out properly. |
| AC47 | Bp=1,000 | When executing the buyback with q=100 alone, the cost of the swap fee is already included in the total amount of 100. If the operation succeeds, the remaining balance will be 900; if it fails, the balance will remain at 1,000. The request with q=101 was rejected. |
| AC48 | Signatures for budget adjustments | Do not automatically adjust the signature; check the current 10% value during execution. |
| AC49 | Directly transfer funds to other purposes | Do not increase the cap for repurchasing assets from this pool. Keep the remaining funds for other purposes. |
| AC50 | Signature replay or modification | Unable to update chain information, contracts, pools, assets, amounts, output limits, or deadlines. |
| AC51 | Submit with two people who have permits | At most one success per time; no need to spend too much budget on repeated attempts. |
| AC52 | Call two eligible pools in the same transaction order. | Both A and B have valid permits, and they meet the buyback conditions respectively. When batch processing is called in sequence, A's actual expenses, burn, and successful status are retained, while B returns the message "This transaction has already completed a successful buyback." B's budget, nonce, and cooling time remain the same as before the call. |
| AC53 | Two pools for independent cooling | Once transaction A is completed, it will not affect the processing of the next transaction B. |
| AC54 | Failed to allocate sufficient memory for output processing; resulting in swap or burn errors. | All changes related to budgets, nonce values, time settings, and assets are rolled back. |
| AC55 | The Vault already holds CAT | Burn only the CAT newly received by this swap. Leave CAT allocated to LP and Dev intact. |
| AC56 | Only a portion of the buyback transactions were completed. | When 100 stocks are entered for signing, but only 80 are actually spent, even if the MEME output reaches minMemeOut, the entire transaction still needs to be rolled back. Assets, buyback budgets, nonce, and cooling clocks remain in their original states before the transaction was executed. |
| AC57 | Unprotected or expired offers | No downgrade to minOut=0; restrictions will not be sacrificed for the purpose of timely buyback. |
| AC58 | The buyback process incurs additional costs for LPs. | Rescheduled for the next harvest period. No recursive buyback during this transaction. |
| AC59 | Remaining balance | Not used for clearing trailing zeros, with 10% allocated for other purposes. |
| AC60 | Separate claims and buybacks | A claim does not call buyback. A failed buyback leaves independent claim transactions available. |

### 19.5 Frontend and Backend Acceptance

| Number | The delivery party and the scenario | Through standards |
| --- | --- | --- |
| FE01 | Frontend and backend components, manual pricing preview, and transaction processing | The starting price for using the selected stock in a single pool. For a dual-pool arrangement, enter 0.002 A/CAT and 10 B/A. The preview shows a price of 0.02 B/CAT; mark this as the estimated value for the creator. The transaction will be structured using the prices adjusted according to the proportions of each pool. |
| FE02 | Frontend repository, USDT routing | When the bound asset’s address matches the USDT address configured in the chain, trading MEME can be performed directly, even without an upstream pool. Qualified 18-digit assets with the same name but different addresses can be bound, and routing is determined based on the actual address. When there is an upstream quote, transactions can be completed in the sequence MEME → stock → USDT. The system ensures that the minimum amount of USDT received upon completion is properly verified. If any step fails or the final output is insufficient, the entire transaction will be rolled back. If there are no quotes for any of the paths, it will be indicated that that direction is currently unavailable. |
| FE03 | For both front-end and back-end development, you can directly use the Factory to create projects. | Even when there are no on-chain preview records available, it is still possible to query the project and display the actual initial prices of each pool. The source of the valuation is indicated as "not provided". If the ratio of the initial prices of two pools is displayed, it will be marked as "calculated from on-chain initial prices". |
| FE04 | The weight of A has been set to 0%. | Continue to use the confirmed B price of 0.02 B/CAT from FE01. Both preview and submission options only allow the creation of B pools with a weight of 100%. On-chain, only B pools and their positions are created. The success page only lists B. When the B/CAT price is not yet determined, the page requires input of B/CAT before submission. |
| FE05 | The launched item has been broadcasted, and the receipt is currently unavailable. | If the RPC simulation times out or the receipt is unavailable, refresh the page. The original chain, original transaction hash, and "Result Pending Confirmation" status should be restored. If the original transaction is later successful, only the original project should be displayed. If the rollback is due to the target pool being initialized, a prompt to try again with a different address will be displayed. |
| FE06 | The curves on the confirmation page match those shown in the position preview. | Use cases where there is positive dust present, and the starting price is aligned with the tick. Verify that the starting price at 0% of the position, remaining MEME, and preview are consistent. The graph uses the preview's range and L. The expected net sales amount is half of the deposited into the position, corresponding to 50%. The target FDV is still calculated based on the full launch volume S. |
| FE07 | Dual-tank trading volume and USD currency market coverage | During the same period, Pool A purchased 100 MEME for 10 A, while Pool B sold 200 MEME and received 20 B. The amounts in both pools are 10 A and 20 B respectively, with a total of 300 MEME involved in the transactions. If the exchange rate at the time of the transactions was 2 USD for A and 3 USD for B, the total transaction amount in USD would be 80 USD. If the market conditions at the time of the transactions for B are not available, it will only show “Estimated transaction amount: 20 USD”. The number of original currency units remains intact. |
| FE08 | The launch materials are fixed (both front and back ends) | You can fill in or leave blank the profile, avatar, and social media links before launching. After the launch is successful, there is no way to edit them. Any requests from creators, developers, or administrators to edit or modify the information will be rejected. The query results will remain as they were at the time of launch. |

### 19.6 Issuance Fees and Claim Permissions

| Number | scene | Through standards |
| --- | --- | --- |
| AC61 | Single Pool and Dual Pool Launch Fees | When 0.01 BNB is explicitly configured, both modes only collect amounts actually received once per MEME. Additionally, different positive fees are used to verify that the front-end read values are consistent with the amounts actually received. If there is an overpayment or underpayment of 1 wei, or if any pool creation fails, the increase in the launch fees will be zero. |
| AC62 | Two types of platform payees | When the two addresses are different, each can only claim their respective earnings through the corresponding entrance. If the same address is used for both purposes, the amount remaining after claiming the launch fee and transaction earnings will remain unchanged. The same applies to claiming in the reverse direction. |
| AC63 | Dev payment address and claim permissions | The factory refuses to grant a zero address and rolls back the creation. After X creates and assigns a non-zero address to Y, neither X nor Y can replace Y. X attempts to call the Dev claim interface but is denied, and the amount to be claimed remains unchanged. After Y successfully calls the interface, the funds are paid to Y, and the corresponding amount to be claimed is deducted once. |
| AC64 | After sharing the payment receipt address, separate URLs are used for each request. | X holds two roles, and both accounts have unclaimed balances. After X transfers the launch role to Y, only Y can claim the unclaimed balances from the past and any newly launched launch roles. X can still claim and transfer the platform trading income role. When transferring the trading income role separately, it must be verified item by item. |
| AC65 | Zero fees and omissions in filling out forms | When the explicit configuration value is 0, both single-pool and dual-pool versions can be launched with a zero value, along with a cost of 1 wei for rollback. If the cost field is omitted or left empty, a configuration validation error will occur, and the deployment will be terminated. |

### 19.7 Compounding Permits, Burn Accounting, and Signer Rotation

| Number | scene | Through standards |
| --- | --- | --- |
| AC66 | Compounding and permit reattempts for deduplication | The system will skip cases where the amount covered is insufficient, as well as cases where additional positions are added and then rolled back. Neither of these scenarios will consume the nonce. If retrying, the original permit verification must be re-performed. If the permit has expired or the price range has been exceeded, the request will be rejected. If two people submit the same permit, only one attempt can be successful and the nonce can be consumed. Subsequent attempts will not be allowed. |
| AC67 | Voluntary burn and statistical deduplication | The wallet burned 10 tokens. Both the balance and totalSupply decreased by 10. The source of the tokens was the "holder", and the source pool was empty. Another buyback operation burned 5 tokens. Although both buyback and burn operations were recorded, the total destruction amount increased by only 15 tokens. If the destroyed tokens exceed the wallet balance, the statistics will be rolled back, and the original values will remain. |
| AC68 | On-chain key exchange invalidates the old permit | Using signer A, each of the buyback and compounding transactions will be signed with a permit that is still valid and has not been used yet. After the on-chain transfer to B, both old permits will be rejected. The permit issued by B according to the new version can be executed when all conditions are met. When transferred back to A, the version will continue to increase, and the original two permits will still be rejected. |
| AC69 | No need to replace the key; the revocation can be performed independently. | Restricted management addresses (including those with multiple signatures) retain the signature of A, with only policyVersion being incremented. Old versions of buyback and compounding permits are immediately rejected. Permits issued by A according to the new version can be executed under normal conditions. Other addresses will fail in attempts to exchange keys or perform independent revocations. The version and signature remain unchanged. |

### 19.8 Batch Harvests and Retries Across UTC Days

| Number | scene | Through standards |
| --- | --- | --- |
| AC70 | One attempt failed; retrying the process. | On Monday UTC, pools A and B will be allocated the same harvest. If pool B fails, the amounts actually received, revenue allocation, reward budgets, and burn for both pools will be zero. The maintenance side will be split into two attempts. If A succeeds on Tuesday, its newly earned shares will be included in the Wednesday budget; if B still fails, the original records will remain unchanged. |

## 20 Confirmed Rules and Launch Parameters

### 20.1 Confirmed V1 Rules

| Number | Determined rules |
| --- | --- |
| R01 | Confirmed. For the first and subsequent buybacks, the 6-hour boundary periods are C19, AC44, and AC45. |
| R02 | Confirmed. The buyback must be completed successfully. Please refer to C22 and AC56 for details. |
| R03 | Confirmed. The skipping behavior for the same second pool is described in C20 and AC52. |
| R04 | The "claim" option allows selecting one or two stocks. It has been confirmed that any stocks already received will be skipped. This transaction represents a new payable item, as described in Section 9.5 and AC37. |
| R05 | Mature rewards do not expire automatically, and on-chain data that can restore historical rights are retained. A maximum of 30 epochs can be claimed at a time. See Section 9.5 for more details. |
| R06 | V1: Compounding requires a mandatory verification of the signature. Even when the service is offline, anyone can submit a valid permit. For parameter calibration, please refer to P06. |
| R07 | Confirmed. The Cook MEME has a fixed precision of 18 digits. The recipient address is non-zero and remains unchanged after creation. See C02 and C27 for more details. |
| R08 | I can close and reopen my eligibility status. The period during which I close it will not count towards my weight. The previous weight and the rights obtained in the past will be retained. See C15 and AC32 for more details. |
| R09 | The rounding remainder of the revenue allocation for handling fees will be retained and allocated according to Section 8.4. The initial dust generated during pool creation will be allocated according to the confirmed C08 rules. |
| R10 | Confirmed. The launch service fees and the attribution of funds will be specified in C24 and C25. |

### 20.2 Parameters Required Before Production Release

| Number | Parameters or policies | Current status | Confirmation methods |
| --- | --- | --- | --- |
| P01 | Recommended initial FDV values, optional settings, and custom boundaries are also provided. | To be calibrated | Start the process at the desired depth, based on typical order simulations. |
| P02 | Launch range width, tickSpacing, endpoint selection, and allowed initial-price deviation | Pending calibration | Verify native math, both address orderings, capacity, integer bounds, and rounding deviation from the target FDV. |
| P03 | The minimum effective inventory and liquidity for each pool under the three-tier launch scenario | To be calibrated | Under the condition of binding the stock value to 18 characters, the inventory weight boundaries, PoolManager numerical limits, and the bit width of the TWAB cumulative values are verified step by step. |
| P04 | Minimum original currency execution amount for buyback and conversion strategy | To be calibrated | Token units, actual transaction size, gas consumption, and effective output |
| P05 | Buyback signature validity period, historical observation duration, slip threshold, and abnormal deviation threshold | To be calibrated | This is a simulation of transactions in this pool, as well as verification of the scenario with low liquidity levels. No safe values have been pre-set without prior verification. |
| P06 | Minimum additional investment for compounding, validity period, price range, and maximum investment rules for both currencies | To be calibrated | The budget for this pool is based on simulations from the previous period. This ensures that public funds are not allocated at abnormal prices. |
| P07 | The launch fee for the Factory native coin, as well as the two initial payment addresses | Rules have been confirmed. They will be configured during deployment. | The fee amount must be filled in. The standard configuration is 0.01 BNB. Entering a value of 0 will result in no charge. The fee amount remains fixed after it is set. Both payment roles can transfer the rights under C25 independently. |
| P08 | Quotation management address and permit revocation | Rules have been confirmed. The specified address will be used during deployment. Multiple addresses are available. | Verify key replacement, independent version increments, and unauthorized calls using C26, AC68, and AC69. |
| P09 | Maintain the upper limit of batches, verify claimed capacity, confirm indexing strategies, and set operational goals. | The maximum amount for a single claim has been determined; the rest need to be adjusted later. | According to actual measurements, BSC can handle up to 30 epochs of data processing per transaction, involving both traditional currencies. The maintenance batch size and index operation parameters are determined based on actual usage scenarios. |
| P10 | Introduction, profile photo, social media links | Confirmed. Both front-end and back-end aspects have been delivered. | After successful creation, the information will be fixed. Please use FE08 to verify that all roles have no editing permissions. |
| P11 | Per-pool cap on MEME rounding dust burned at initialization | Pending measurement | Test supported price ranges for each supply tier of 21 million, 1 billion, and 10 billion tokens. Cover range endpoints, both token orderings, and inventory weights before setting the cap in MEME base units. |

The 10,000 USD FDV, with D=40%, B=20%, and V=10% in the example does not represent confirmed production default values. Formal configurations must not use zero or empty values to replace unconfirmed parameters; corresponding features must not be promised to be available before the configuration and acceptance processes are completed.

## 21 Launch Scope and Future Extensions

### 21.1 V1 Release Gate

Before the launch, it is necessary to complete the freezing of core parameters, conduct reviews, and meet the acceptance requirements specified in Section 19. Special attention should be paid to atomic dual pool launches, the irreplaceability of permanent lock-ups, budget repayment, the historical accuracy of TWAB, restrictions on public buyback quotes and batch processing, as well as the actual combined transactions conducted by the official Router.

Select real or test assets that can be traded to verify the native routing mechanism. Do not assume that local simulations are equivalent to what the official frontend has detected. The test environment must ensure that the corresponding Uniswap deployment and EVM capabilities are properly configured. Do not use the BSC mainnet address directly for other networks.

### 21.2 Topics for Separate Investigation

| Expansion | Prerequisites |
| --- | --- |
| Compounding after actively minting coins | Define separately the budget allocation, revenue allocation for secondary fees, price protection, and additional gas usage |
| Other DEX’s launch adaptations | Verify the custody of positions, the collection of fees, and the rates and routing separately. |
| Route transactions through DEX in USDT format | Independent routing adaptation is possible, without assuming that the Universal Router can handle any external pool. |
| No buyback price protection for backend servers that are not authorized to participate | The price source or calculation mechanism should be independent and verifiable. By default, it uses the TWAP method provided by V4. |
| Incentives or subsidies provided to executors. | It is necessary to clarify the source of funds separately, and we must not undermine the current distribution plan involving five categories of resources. |
| Rewards or income from automatic coin exchange operations | Newly added costs, slippage, and dependencies need to be re-evaluated. |

These are not features that must be implemented in V1. It’s important to avoid introducing any unnecessary features during the implementation process, such as support for all range types, migrations, hooks, or changes to fees-related aspects of the system.

## 22 Review Checklist

During the review process, you can directly refer to specific chapters, C numbers, R numbers, P numbers, or AC numbers to propose any necessary changes.

- [ ] The core architecture uses native V4 without any hooks. Both issuance and trading occur within the same pool.
- [ ] The Cook MEME has a fixed precision of 18 digits. All values are represented in terms of `S × 10^18` minimum units mint. The stock for each type of binding must have 18 decimal places. The launch preview follows the same validation rules as on-chain creation.
- [ ] The selection of assets to be stored in the double-asset inventory is done by the user themselves. The system provides recommendations based on value and expected depth of investment, rather than assigning assets mechanically based on their face value.
- [ ] The initial FDV is based on the total amount of tokens launched. The prices of the two pools in the original currency use the same value benchmark.
- [ ] The originally launched positions will be permanently locked. Only 20% of the funds will be compounded into the original positions, without creating any new positions across all ranges.
- [ ] 1%/2%/3% are the same native LP fees for two launch pools.
- [ ] Platform: 10%, LP: 20%, D+B+V: 70%. When receiving MEME, D+B will be directly burned.
- [ ] Dividends accrue from eligible holders' holding time over UTC epochs. Holders claim their rewards directly without staking.
- [ ] Historical rewards will not be lost due to selling items, canceling qualifications, or expiration of the cache duration.
- [ ] Buybacks are independent and publicly callable, subject to the trust limits of the quote service.
- [ ] Verify on-chain the six-hour cooldown, 10% of the current budget cap, skip for small amounts, and one successful pool buyback per transaction.
- [ ] Keep proceeds, dividends, LP, buyback, and Dev allocations separate, including across projects that use the same currency.
- [ ] Failed or skipped operations do not consume a successful buyback cooldown.
- [ ] USDT–stock is merely an external routing mechanism; it does not fall under Cook’s operational or financial management responsibilities.
- [ ] The rules for V1 have been verified according to Section 20, and the results of the parameter calibration are recorded.

## 23 Primary Sources and Formula References

The following information serves to support the protocol capabilities and mathematical calculations involved in the system. Aspects such as cost allocation ratios, dividend distribution schedules, buyback restrictions, and user procedures are designed as “cookbooks” for the product. These aspects do not represent functions that have already been implemented by the project itself. The verification date is 2026-11-20. When implementing the system, it is necessary to specify the exact versions used and conduct further verifications during deployment.

| mark | First-hand information | Purpose of this text |
| --- | --- | --- |
| U1 | [Uniswap V3 Whitepaper](https://uniswap.org/whitepaper-v3.pdf) | Focus on liquidity, virtual reserves, and the basis for launch preview formulas; convert FDV into the formulas derived in this article. |
| U2 | [Create a Pool on Uniswap V4](https://developers.uniswap.org/docs/protocols/v4/guides/create-pool) | PoolKey, Initialization, Creating Pools and Adding Funds in Existing Pools |
| U3 | [Collect Fees](https://developers.uniswap.org/docs/protocols/v4/guides/managing-liquidity/collect-fees) | The difference between the claim amount and the actual amount received due to zero liquidity changes |
| U4 | [Fees](https://developers.uniswap.org/docs/get-started/concepts/fees), [Pool.sol](https://github.com/Uniswap/v4-core/blob/main/src/libraries/Pool.sol), and [Position.sol](https://github.com/Uniswap/v4-core/blob/main/src/libraries/Position.sol) | Native pool fees, fee growth from donations, and integer rounding at position settlement |
| U5 | [Universal Router Overview](https://developers.uniswap.org/docs/protocols/universal-router/overview) | V3/V4 combined switching and Permit2 |
| U6 | [Universal Router Commands](https://developers.uniswap.org/docs/protocols/universal-router/concepts/commands) | Native transaction commands, balance processing, and error semantics |
| U7 | [Uniswap guidestar public](https://github.com/Uniswap/guidestar-public) | Finding official website paths, filtering assets and liquidity |
| U8 | [ProtocolFeeLibrary.sol](https://github.com/Uniswap/v4-core/blob/main/src/libraries/ProtocolFeeLibrary.sol) | Independent combination of native LP fees and protocol fees |
| U9 | [Minting a Position with the V4 SDK](https://developers.uniswap.org/docs/sdks/v4/guides/managing-liquidity/position-minting) | Position boundaries, ticks, and capacity limits |
| U10 | [PoolTogether TWAB Controller](https://dev.pooltogether.com/protocol/design/twab-controller/) | Time-weighted balances, periodic alignment, and historical retention boundaries |
| U11 | [PoolTogether TwabRewards](https://dev.pooltogether.com/protocol/reference/twab-rewards/twabrewards/) | Limitations regarding the calculation of rewards and examples for finite epochs |
| U12 | [PositionManager.sol](https://github.com/Uniswap/v4-periphery/blob/main/src/PositionManager.sol) and [Increase Liquidity](https://developers.uniswap.org/docs/protocols/v4/guides/managing-liquidity/increase-liquidity) | Unclaimed fee settlement on liquidity increases and constraints on explicit L |
| U13 | [Price Oracles](https://developers.uniswap.org/docs/protocols/v3/concepts/price-oracles) | The differences between V3’s historical data and V4’s absence of built-in oracle mechanisms |
| U14 | [EIP-712](https://eips.ethereum.org/EIPS/eip-712) | Structured signatures and domains; applications should implement replay protection mechanisms themselves. |
| U15 | [EIP-1153](https://eips.ethereum.org/EIPS/eip-1153) | Temporary storage that is shared within the same transaction and cleared upon the completion of the transaction. |
| U16 | [BNB Chain BEPs](https://github.com/bnb-chain/BEPs) | BEP-343: Verification of temporary storage capacity with the target chain |
| U17 | [PoolManager.sol](https://github.com/Uniswap/v4-core/blob/main/src/PoolManager.sol) | Initialization, exchange events, and settlement processes |
| U18 | [Uniswap V4 Deployments](https://developers.uniswap.org/docs/protocols/v4/deployments) | Official deployment and version selection for BSC. |
| U19 | [Liquidity Launcher Technical Reference](https://github.com/Uniswap/liquidity-launcher/blob/main/docs/TechnicalReference.md) and [FeeSplitter.sol](https://github.com/Uniswap/liquidity-launcher/blob/main/src/periphery/FeeSplitter.sol) | Structural reference for hookless single-sided launches, permanent custody, and fee handling |
