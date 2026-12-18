from datetime import date, timedelta
from statistics import fmean
from typing import TypedDict

RECENT_WEIGHT = 0.65
WEEKDAY_WEIGHT = 0.25
MIN_WEEKDAY_SAMPLES = 2


class Observation(TypedDict):
    date: date
    hour: int
    count: int


def forecast_hourly(history: list[Observation], target_date: date) -> list[dict[str, int | float]]:
    recent_start = target_date - timedelta(days=7)
    by_hour: dict[int, list[Observation]] = {hour: [] for hour in range(24)}
    for row in history:
        if row["date"] < target_date:
            by_hour[row["hour"]].append(row)

    forecast = []

    for hour in range(24):
        recent = [
            row["count"]
            for row in by_hour[hour]
            if row["date"] >= recent_start
        ]
        earlier = [
            row["count"]
            for row in by_hour[hour]
            if row["date"] < recent_start
        ]
        weekday = [
            row["count"]
            for row in by_hour[hour]
            if row["date"].weekday() == target_date.weekday()
        ]

        if recent and earlier:
            baseline = RECENT_WEIGHT * fmean(recent) + (1 - RECENT_WEIGHT) * fmean(earlier)
        elif recent:
            baseline = fmean(recent)
        elif earlier:
            baseline = fmean(earlier)
        else:
            baseline = 0.0

        if len(weekday) >= MIN_WEEKDAY_SAMPLES:
            expected = (1 - WEEKDAY_WEIGHT) * baseline + WEEKDAY_WEIGHT * fmean(weekday)
        else:
            expected = baseline

        forecast.append({
            "hour": hour,
            "expectedTokens": round(expected, 2),
            "sampleDays": len(by_hour[hour]),
        })

    return forecast
