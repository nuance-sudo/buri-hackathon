"""Check complete Athena result traversal without AWS calls or SDK dependencies."""

import importlib.util
import json
from pathlib import Path
import sys
from types import SimpleNamespace
from unittest.mock import Mock, call

import pytest


TOOLS = Path(__file__).resolve().parents[2] / "aws-emulator"


def load_script(name):
    spec = importlib.util.spec_from_file_location(f"analytics_test_{name}", TOOLS / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def analytics(monkeypatch):
    monkeypatch.setitem(sys.modules, "boto3", SimpleNamespace())
    monkeypatch.setitem(sys.modules, "botocore.config", SimpleNamespace(Config=dict))
    monkeypatch.setitem(sys.modules, "smoke", load_script("smoke"))
    return load_script("analytics")


def row(*values):
    return {"Data": [{} if value is None else {"VarCharValue": value} for value in values]}


def page(rows, token=None):
    result = {"ResultSet": {"Rows": rows}}
    if token is not None:
        result["NextToken"] = token
    return result


def test_reads_all_pages_and_only_skips_the_first_header(analytics):
    # The first data row on page two equals the header; it must still be retained.
    client = Mock()
    client.get_query_results.side_effect = [
        page([row("id", "value"), row("one", "0")], "next"),
        page([row("id", "value"), row("three", None)], "last"),
        page([row("four", "")]),
    ]

    assert list(analytics.query_rows(client, "query", column_names=["id", "value"], page_size=2)) == [
        ["one", "0"], ["id", "value"], ["three", None], ["four", ""],
    ]
    assert client.get_query_results.call_args_list == [
        call(QueryExecutionId="query", MaxResults=2),
        call(QueryExecutionId="query", MaxResults=2, NextToken="next"),
        call(QueryExecutionId="query", MaxResults=2, NextToken="last"),
    ]


def test_zero_rows_and_empty_intermediate_page(analytics):
    client = Mock()
    client.get_query_results.side_effect = [page([row("id")], "next"), page([], "last"), page([])]
    assert list(analytics.query_rows(client, "query", column_names=["id"])) == []
    assert client.get_query_results.call_count == 3


@pytest.mark.parametrize("tokens", [("same", "same"), ("one", "two", "one")])
def test_repeated_tokens_fail_instead_of_accepting_partial_results(analytics, tokens):
    client = Mock()
    client.get_query_results.side_effect = [page([row("id")], tokens[0]), *[
        page([], token) for token in tokens[1:]
    ]]
    with pytest.raises(SystemExit, match="repeated continuation token"):
        list(analytics.query_rows(client, "query"))
    assert client.get_query_results.call_count == len(tokens)


@pytest.mark.parametrize("result,message", [
    ({}, "missing result set"),
    ({"ResultSet": {}}, "missing result rows"),
    (page([]), "missing column header"),
    (page([row(None)]), "invalid column header"),
    (page([row("unexpected")]), "column order differs"),
])
def test_missing_or_wrong_result_header_fails(analytics, result, message):
    client = Mock()
    client.get_query_results.return_value = result
    with pytest.raises(SystemExit, match=message):
        list(analytics.query_rows(client, "query", column_names=["id"]))


def test_missing_cell_on_later_page_is_not_treated_as_a_null(analytics):
    client = Mock()
    client.get_query_results.side_effect = [
        page([row("id", "value"), row("one", None)], "next"),
        page([row("two")]),
    ]
    with pytest.raises(SystemExit, match="row column count differs"):
        list(analytics.query_rows(client, "query"))


def test_error_on_later_page_is_not_reported_as_success(analytics):
    client = Mock()
    client.get_query_results.side_effect = [page([row("id")], "next"), RuntimeError("read failed")]
    with pytest.raises(RuntimeError, match="read failed"):
        list(analytics.query_rows(client, "query"))


@pytest.fixture
def comparison(analytics, monkeypatch, tmp_path):
    monkeypatch.setattr(analytics, "execute", lambda *_: "comparison")
    reference = [{"id": str(n), "value": n if n % 2 else None} for n in range(101)]
    tables = tmp_path / "snapshots" / "v1" / "tables"
    tables.mkdir(parents=True)
    (tables / "sample.json").write_text(json.dumps(reference), encoding="utf-8")
    declaration = {
        "primary_key": ["id"], "row_count": len(reference),
        "columns": [{"name": "id", "logical_type": "string"}, {"name": "value", "logical_type": "integer"}],
    }
    values = [row(item["id"], str(item["value"]) if item["value"] is not None else None) for item in reference]
    return tmp_path, declaration, values


def test_compare_checks_nulls_and_values_after_the_page_boundary(analytics, comparison, capsys):
    directory, declaration, values = comparison
    client = Mock()
    client.get_query_results.side_effect = [
        page([row("id", "value"), *values[:99]], "next"), page(values[99:]),
    ]
    analytics.compare(client, {}, directory, "sample", declaration)
    assert "101 rows matched (all result pages)" in capsys.readouterr().out


@pytest.mark.parametrize("last_page,message", [
    ([], "row count differs"),
    ([row("99", "-1"), row("100", None)], r"sample\[99\].value"),
    ([row("99", "99"), row("100", None), row("101", "101")], "too many rows"),
])
def test_compare_rejects_truncated_incorrect_or_extra_later_rows(analytics, comparison, last_page, message):
    directory, declaration, values = comparison
    client = Mock()
    client.get_query_results.side_effect = [page([row("id", "value"), *values[:99]], "next"), page(last_page)]
    with pytest.raises(SystemExit, match=message):
        analytics.compare(client, {}, directory, "sample", declaration)
