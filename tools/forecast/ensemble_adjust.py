"""Replay October game residuals on top of the snow-adjusted day-ahead forecast."""
from datetime import date

import pandas as pd

from . import event_adjust
from .rain_model import KEYS


def add_games(rows, calendar, first_test):
    # event_adjust expects the ISO dates and blank missing values of its CSV input.
    data = rows[KEYS + ["actual", "small_snow"]].rename(columns={"small_snow": "combined"})
    data["date"] = data.date.dt.strftime("%Y-%m-%d")
    records = data.fillna("").to_dict("records")
    for mode in ("strict", "published"):
        predictions = pd.DataFrame(event_adjust.replay(calendar, records, date.fromisoformat(first_test), mode))
        if predictions.empty:
            raise ValueError("No event replay predictions")
        predictions["date"] = pd.to_datetime(predictions.date)
        predictions[f"game_{mode}"] = predictions.offset.notna()
        predictions[f"small_{mode}"] = predictions.games_only
        rows = rows.merge(predictions[KEYS + [f"game_{mode}", f"small_{mode}"]],
                          on=KEYS, how="left", validate="1:1")
    return rows
