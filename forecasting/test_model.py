import io
import unittest
from datetime import date, timedelta
from unittest.mock import Mock

from app import ForecastHandler
from model import forecast_hourly


class ForecastHourlyTests(unittest.TestCase):
    def test_blends_recent_and_older_same_hour_demand(self) -> None:
        target = date(2026, 11, 16)
        recent = [{"date": target - timedelta(days=day), "hour": 9, "count": 10} for day in range(1, 8)]
        older = [{"date": target - timedelta(days=day), "hour": 9, "count": 2} for day in range(8, 31)]

        result = forecast_hourly(recent + older, target)

        self.assertEqual(result[9]["expectedTokens"], 6.4)
        self.assertEqual(result[9]["sampleDays"], 30)

    def test_blends_weekday_seasonality_for_the_same_hour(self) -> None:
        target = date(2026, 11, 16)
        history = [
            {
                "date": target - timedelta(days=day),
                "hour": 9,
                "count": 10 if day % 7 == 0 else 2,
            }
            for day in range(1, 31)
        ]
        history.extend(
            {"date": target - timedelta(days=day), "hour": 10, "count": 100}
            for day in (7, 14, 21, 28)
        )

        result = forecast_hourly(history, target)

        self.assertEqual(result[9]["expectedTokens"], 4.83)
        self.assertEqual(result[9]["sampleDays"], 30)
        self.assertEqual(result[10]["expectedTokens"], 100)

    def test_cold_start_returns_zero_for_unobserved_hours(self) -> None:
        result = forecast_hourly([], date(2026, 11, 16))

        self.assertEqual(len(result), 24)
        self.assertTrue(all(row["expectedTokens"] == 0 for row in result))

    def test_ignores_target_and_future_observations(self) -> None:
        target = date(2026, 11, 16)
        history = [
            {"date": target - timedelta(days=1), "hour": 9, "count": 8},
            {"date": target, "hour": 9, "count": 100},
            {"date": target + timedelta(days=1), "hour": 9, "count": 200},
        ]

        result = forecast_hourly(history, target)

        self.assertEqual(result[9]["expectedTokens"], 8)
        self.assertEqual(result[9]["sampleDays"], 1)

    def test_api_history_validation_rejects_non_object_entries(self) -> None:
        with self.assertRaisesRegex(ValueError, "Each history entry must be an object"):
            ForecastHandler._validated_history([None])

    def test_api_rejects_non_object_json_payloads(self) -> None:
        body = b"[]"
        handler = object.__new__(ForecastHandler)
        handler.path = "/forecast"
        handler.headers = {"Content-Length": str(len(body))}
        handler.rfile = io.BytesIO(body)
        handler._send_json = Mock()

        handler.do_POST()

        handler._send_json.assert_called_once_with(
            400,
            {"error": "Request body must be a JSON object"},
        )

    def test_includes_zero_count_days_in_historical_mean(self) -> None:
        target = date(2026, 11, 16)
        history = [
            {"date": target - timedelta(days=day), "hour": 9, "count": 0}
            for day in range(1, 8)
        ]
        history.append({"date": target - timedelta(days=8), "hour": 9, "count": 4})

        result = forecast_hourly(history, target)

        self.assertEqual(result[9]["expectedTokens"], 1.4)


if __name__ == "__main__":
    unittest.main()
