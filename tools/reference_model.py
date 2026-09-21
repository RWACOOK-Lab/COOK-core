#!/usr/bin/env python3
"""Independent integer/decimal reference model for COOK P0 regression vectors.

This intentionally does not import or call Solidity artifacts. It separates
product-continuous formulas from raw-unit integer rules and V4 tick quantization.
"""

from dataclasses import dataclass
from decimal import Decimal, ROUND_FLOOR, getcontext
from typing import Iterable

getcontext().prec = 90

BPS = 10_000
TICK_BASE = Decimal("1.0001")
SUPPLIES = (21_000_000, 1_000_000_000, 10_000_000_000)
FDVS = (10, 100, 10_000)
BASE_DECIMALS = (6, 8, 18)
HOUR = 3600
Q96 = 1 << 96


def ceil_div(numerator: int, denominator: int) -> int:
    return (numerator + denominator - 1) // denominator


def settle_buy(gross: int, actual_pool_input: int, fee_bps: int) -> tuple[int, int, int]:
    requested_fee = ceil_div(gross * fee_bps, BPS)
    maximum = gross - requested_fee
    if actual_pool_input <= 0 or actual_pool_input > maximum:
        raise ValueError("invalid fill")
    if actual_pool_input == maximum:
        spent = gross
    else:
        spent = ceil_div(actual_pool_input * BPS, BPS - fee_bps)
    return spent - actual_pool_input, spent, gross - spent


def vested(amount: int, bucket_start: int, timestamp: int) -> int:
    elapsed = timestamp - (bucket_start + HOUR)
    if elapsed <= 0:
        return 0
    if elapsed >= HOUR:
        return amount
    return amount * elapsed // HOUR


def cumulative_split(total: int, weights: tuple[int, ...]) -> tuple[tuple[int, ...], int]:
    if (
        len(weights) != 5
        or weights[0:2] != (30, 10)
        or weights[3] < 20
        or sum(weights) != 100
        or any(weight < 0 for weight in weights)
    ):
        raise ValueError("invalid weights")
    allocations = tuple(total * weight // 100 for weight in weights)
    return allocations, total - sum(allocations)


def launch_revenue_split(total: int, weights: tuple[int, int, int]) -> tuple[tuple[int, ...], int]:
    if sum(weights) != 60 or weights[1] < 20 or any(weight < 0 for weight in weights):
        raise ValueError("invalid launch weights")
    allocations = tuple(total * weight // 60 for weight in weights)
    return allocations, total - sum(allocations)


def buyback_bounds(budget: int) -> tuple[int, int]:
    if budget < 0:
        raise ValueError("negative budget")
    target = budget // 10
    return (1 if target else 0), target


def buyback_income_refresh_allowed(
    consecutive_buybacks: int,
    income_checkpoint: int,
    cumulative_income: int,
    refresh_minimum: int,
) -> bool:
    if min(consecutive_buybacks, income_checkpoint, cumulative_income, refresh_minimum) < 0:
        raise ValueError("negative buyback state")
    if cumulative_income < income_checkpoint:
        raise ValueError("income moved backwards")
    return consecutive_buybacks < 2 or cumulative_income - income_checkpoint >= refresh_minimum


def exact_buyback_limit(twap_sqrt_x96: int, start_sqrt_x96: int, meme_is_token0: bool) -> int:
    sqrt_twap_cap_x96 = int(Decimal("1.01").sqrt() * Q96)
    sqrt_impact_cap_x96 = int(Decimal("1.0025").sqrt() * Q96)
    if meme_is_token0:
        twap_cap = twap_sqrt_x96 * sqrt_twap_cap_x96 // Q96
        impact_cap = start_sqrt_x96 * sqrt_impact_cap_x96 // Q96
        limit = min(twap_cap, impact_cap)
        if limit <= start_sqrt_x96:
            raise ValueError("start outside twap cap")
        return limit

    twap_floor = ceil_div(twap_sqrt_x96 * Q96, sqrt_twap_cap_x96)
    impact_floor = ceil_div(start_sqrt_x96 * Q96, sqrt_impact_cap_x96)
    limit = max(twap_floor, impact_floor)
    if limit >= start_sqrt_x96:
        raise ValueError("start outside twap cap")
    return limit


@dataclass
class HourlyStream:
    """O(1) reference scheduler retaining only collecting/releasing/reserve state."""

    current_start: int
    last_update: int
    current_collected: int = 0
    releasing_start: int = 0
    releasing_amount: int = 0
    released: int = 0
    reserve: int = 0
    active: bool = False
    delivered: int = 0

    def collect(self, amount: int, timestamp: int) -> None:
        self.advance(timestamp)
        self.current_collected += amount

    def set_active(self, active: bool, timestamp: int) -> None:
        self.advance(timestamp)
        was_active = self.active
        self.active = active
        if active and not was_active:
            self.current_collected += self.reserve
            self.reserve = 0

    def advance(self, timestamp: int) -> int:
        if timestamp < self.last_update:
            raise ValueError("timestamp regression")
        due = 0
        if self.releasing_amount:
            now_vested = vested(self.releasing_amount, self.releasing_start, timestamp)
            due += now_vested - self.released
            self.released = now_vested

        target_start = timestamp - timestamp % HOUR
        if target_start > self.current_start:
            now_vested = vested(self.current_collected, self.current_start, timestamp)
            due += now_vested
            if now_vested < self.current_collected:
                self.releasing_start = self.current_start
                self.releasing_amount = self.current_collected
                self.released = now_vested
            else:
                self.releasing_start = 0
                self.releasing_amount = 0
                self.released = 0
            self.current_start = target_start
            self.current_collected = 0

        self.last_update = timestamp
        if self.active:
            self.delivered += due
        else:
            self.reserve += due
        return due

    def outstanding(self) -> int:
        return (
            self.current_collected
            + self.releasing_amount
            - self.released
            + self.reserve
        )


@dataclass(frozen=True)
class LaunchVector:
    supply: int
    fdv: int
    base_decimals: int
    meme_is_token0: bool
    requested_price: Decimal
    aligned_tick: int
    actual_price: Decimal
    deviation_bps: Decimal


def _native_price(requested_price: Decimal, base_decimals: int, meme_is_token0: bool) -> Decimal:
    scale = Decimal(10) ** (18 - base_decimals)
    return requested_price / scale if meme_is_token0 else scale / requested_price


def _normalized_price(native_price: Decimal, base_decimals: int, meme_is_token0: bool) -> Decimal:
    scale = Decimal(10) ** (18 - base_decimals)
    return native_price * scale if meme_is_token0 else scale / native_price


def nearest_usable_tick(native_price: Decimal, spacing: int = 60) -> int:
    exact = native_price.ln() / TICK_BASE.ln()
    lower = int((exact / spacing).to_integral_value(rounding=ROUND_FLOOR)) * spacing
    upper = lower + spacing
    return lower if exact - lower < upper - exact else upper


def launch_vector(supply: int, fdv: int, base_decimals: int, meme_is_token0: bool) -> LaunchVector:
    requested = Decimal(fdv) / Decimal(supply)
    native = _native_price(requested, base_decimals, meme_is_token0)
    tick = nearest_usable_tick(native)
    actual = _normalized_price(TICK_BASE ** tick, base_decimals, meme_is_token0)
    deviation_bps = (actual / requested - 1) * BPS
    return LaunchVector(supply, fdv, base_decimals, meme_is_token0, requested, tick, actual, deviation_bps)


def all_launch_vectors() -> Iterable[LaunchVector]:
    for supply in SUPPLIES:
        for fdv in FDVS:
            for decimals in BASE_DECIMALS:
                for meme_is_token0 in (True, False):
                    yield launch_vector(supply, fdv, decimals, meme_is_token0)


def main() -> None:
    vectors = list(all_launch_vectors())
    worst = max(vectors, key=lambda item: abs(item.deviation_bps))
    print("vectors", len(vectors))
    print("worst", worst)
    for vector in vectors:
        if vector.fdv == 100 and vector.base_decimals == 18:
            print(vector)


if __name__ == "__main__":
    main()
