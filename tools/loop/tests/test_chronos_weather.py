"""Daily weather contracts without model weights, ML dependencies or network."""
import pytest

from tools.forecast import chronos_weather as weather


@pytest.fixture
def inputs():
    bundle = {
        "version": weather.VERSION, "first": "2026-12-14", "last": "2027-01-09",
        "training_cutoff": "2026-12-12", "sites": ["01", "02", "03"],
        "holidays": ["2027-01-01"], "rain_history": {"2026-12-12": [0.2] * 24},
        "factors": {"01": {"3": .8}, "02": {}, "03": {}},
    }
    payload = {
        "day": "2027-01-09",
        "contexts": {"02": [None] * 672, "03": [0] * 672, "01": [30] * 671 + [None]},
        "chronos": {"01": [31.] * 24, "02": [None] * 24, "03": [0] * 24},
        "history": {"2027-01-08": [0.4] * 24, "2027-01-09": [0] * 24},
        "rain": [2.] * 6 + [None] + [1.] * 17,
    }
    return bundle, payload


@pytest.mark.parametrize("version", [weather.VERSION, weather.LEGACY])
def test_joint_inputs_and_output_alignment(inputs, version):
    bundle, payload = inputs
    bundle.update(version=version, models={"baseline": "unused", "weather": "unused"})

    def infer(contexts, features):
        assert contexts == [payload["contexts"]["01"], [0] * 672]
        assert all(len(series) == 720 for series in features.values())
        assert features["off"][-216:-192] == [1] * 24  # Friday, Jan 1
        assert features["off"][-48:] == [0] * 24 + [1] * 24
        assert features["dow"][-48:] == [4] * 24 + [5] * 24
        assert features["rain"][:48] == [None] * 24 + [.2] * 24
        assert features["rain"][-48:] == [.4] * 24 + [1.] * 6 + [None] + [1.] * 17
        return [[100.] * 24, [2.] * 24]

    result = weather.predict(bundle, payload, infer)
    assert result["01"] == [31.] * 5 + [80., 31.] + [80.] * 17
    assert result["02"] == [None] * 24
    assert result["03"] == [0] * 5 + [2., 0] + [2.] * 17
    assert payload["chronos"]["01"] == [31.] * 24


def test_clip_only_model_medians_not_negative_inputs(inputs):
    bundle, payload = inputs
    result = weather.predict(bundle, payload, lambda *_: [[-.25] * 24, [2.] * 24])
    assert result["01"][:7] == [31.] * 5 + [0., 31.]
    payload["contexts"]["01"][0] = -.25
    with pytest.raises(ValueError, match="hourly"):
        weather.predict(bundle, payload, None)


def test_only_night_rain_skips_model(inputs):
    bundle, payload = inputs
    payload["rain"] = [1] * 5 + [None] * 19
    assert weather.predict(bundle, payload, None) == payload["chronos"]


@pytest.mark.parametrize("value,expected", [(0., "0"), (.05, "0"), (.3, "1"), (.7, "2"), (1., "3")])
def test_rolling_bins_remain_inside_selected_day(value, expected):
    assert weather.rain_band([1.] * 22 + [None, value], 23) == expected


def test_rejects_future_model_and_bad_data(inputs):
    bundle, payload = inputs
    bundle["training_cutoff"] = "2027-01-08"
    with pytest.raises(ValueError, match="period"):
        weather.predict(bundle, payload, None)
    bundle["training_cutoff"] = "2027-01-07"
    with pytest.raises(ValueError, match="hourly"):
        weather.predict(bundle, payload, lambda *_: [[float("nan")] * 24] * 2)
    bundle["rain_history"]["2027-01-08"] = [0.] * 24
    with pytest.raises(ValueError, match="cutoff"):
        weather.predict(bundle, payload, None)
