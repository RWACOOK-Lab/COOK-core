import importlib.util
import pathlib
import unittest


MODULE_PATH = pathlib.Path(__file__).parents[1] / "tools" / "reference_model.py"
SPEC = importlib.util.spec_from_file_location("reference_model", MODULE_PATH)
model = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
SPEC.loader.exec_module(model)


class ReferenceModelTest(unittest.TestCase):
    def test_partial_fill_counterexample(self):
        self.assertEqual(model.settle_buy(100, 49, 200), (1, 50, 50))

    def test_integer_stair_full_fill(self):
        self.assertEqual(model.settle_buy(51, 49, 200), (2, 51, 0))

    def test_hourly_boundaries(self):
        self.assertEqual(model.vested(3601, 7200, 10_800), 0)
        self.assertEqual(model.vested(3601, 7200, 10_801), 1)
        self.assertEqual(model.vested(3601, 7200, 14_400), 3601)

    def test_cumulative_split_reclaims_small_payment_reserve(self):
        weights = (30, 10, 30, 20, 10)
        self.assertEqual(model.cumulative_split(9, weights), ((2, 0, 2, 1, 0), 4))
        self.assertEqual(model.cumulative_split(10, weights), ((3, 1, 3, 2, 1), 0))

    def test_launch_revenue_has_no_lp_or_platform_second_charge(self):
        self.assertEqual(model.launch_revenue_split(60, (30, 20, 10)), ((30, 20, 10), 0))

    def test_buyback_weight_below_twenty_is_rejected(self):
        with self.assertRaises(ValueError):
            model.cumulative_split(100, (30, 10, 0, 19, 41))
        with self.assertRaises(ValueError):
            model.launch_revenue_split(60, (0, 19, 41))

    def test_lp_hourly_stream_empty_recovery_waits_until_next_hour(self):
        stream = model.HourlyStream(current_start=7200, last_update=7200)
        stream.collect(30, 7201)
        stream.advance(14_400)
        self.assertEqual(stream.reserve, 30)
        stream.set_active(True, 14_400)
        self.assertEqual(stream.advance(18_000), 0)
        self.assertEqual(stream.advance(21_600), 30)
        self.assertEqual(stream.delivered, 30)
        self.assertEqual(stream.outstanding(), 0)

    def test_new_income_does_not_extend_old_release(self):
        stream = model.HourlyStream(current_start=7200, last_update=7200, active=True)
        stream.collect(30, 7201)
        stream.collect(30, 12_600)
        stream.advance(14_400)
        self.assertEqual(stream.delivered, 30)
        stream.advance(16_200)
        self.assertEqual(stream.delivered, 45)
        stream.advance(18_000)
        self.assertEqual(stream.delivered, 60)

    def test_months_idle_requires_no_hour_loop(self):
        stream = model.HourlyStream(current_start=7200, last_update=7200, active=True)
        stream.collect(30, 7201)
        stream.advance(7200 + 180 * 24 * 3600)
        self.assertEqual(stream.delivered, 30)
        self.assertEqual(stream.outstanding(), 0)

    def test_buyback_integer_boundaries(self):
        self.assertEqual(model.buyback_bounds(0), (0, 0))
        self.assertEqual(model.buyback_bounds(1), (0, 0))
        self.assertEqual(model.buyback_bounds(99), (1, 9))
        self.assertEqual(model.buyback_bounds(100), (1, 10))
        self.assertEqual(model.buyback_bounds(101), (1, 10))

    def test_buyback_income_generation_requires_material_refresh_after_two_successes(self):
        self.assertTrue(model.buyback_income_refresh_allowed(0, 100, 100, 9))
        self.assertTrue(model.buyback_income_refresh_allowed(1, 100, 100, 9))
        self.assertFalse(model.buyback_income_refresh_allowed(2, 100, 108, 9))
        self.assertTrue(model.buyback_income_refresh_allowed(2, 100, 109, 9))
        with self.assertRaises(ValueError):
            model.buyback_income_refresh_allowed(2, 101, 100, 9)

    def test_exact_buyback_limits_round_inward_for_both_orderings(self):
        upper = model.exact_buyback_limit(model.Q96, model.Q96, True)
        lower = model.exact_buyback_limit(model.Q96, model.Q96, False)
        self.assertEqual(upper, 79_327_135_897_655_774_786_014_198_609)
        self.assertEqual(lower, 79_129_312_616_115_486_070_837_105_847)
        upper_ratio = (model.Decimal(upper) / model.Q96) ** 2
        lower_ratio = (model.Decimal(model.Q96) / lower) ** 2
        self.assertLessEqual(upper_ratio, model.Decimal("1.0025"))
        self.assertLessEqual(lower_ratio, model.Decimal("1.0025"))

    def test_all_launch_vectors_fit_tick_domain_and_alignment_bound(self):
        vectors = list(model.all_launch_vectors())
        self.assertEqual(len(vectors), 54)
        for vector in vectors:
            self.assertGreaterEqual(vector.aligned_tick, -887_220)
            self.assertLessEqual(vector.aligned_tick, 887_220)
            self.assertEqual(vector.aligned_tick % 60, 0)
            self.assertLess(abs(vector.deviation_bps), model.Decimal("30.1"))

    def test_both_token_orderings_are_reciprocal(self):
        left = model.launch_vector(1_000_000_000, 100, 18, True)
        right = model.launch_vector(1_000_000_000, 100, 18, False)
        self.assertEqual(left.aligned_tick, -right.aligned_tick)
        self.assertEqual(left.actual_price, right.actual_price)


if __name__ == "__main__":
    unittest.main()
