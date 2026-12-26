from ci import select


def test_docs_only_and_mixed():
    assert select(["README.md", "docs/demo.gif", "docs/kanburi.html"]) == ("docs", "")
    assert select(["README.md", "tests/api.test.ts"]) == ("pr", "@smoke")
    assert select(["docs/data.json"]) == ("all", "")


def test_related_checks_are_additive():
    mode, grep = select(["src/conversation/a.ts", "apps/web/src/tram/b.ts"])
    assert mode == "pr"
    assert set(grep.split("|")) == {"@smoke", "conversation", "tram-layer", "pulse-map"}


def test_unknown_and_harness_changes_take_precedence():
    assert select(["apps/web/src/App.tsx", "src/conversation/b.ts"]) == ("all", "")
    for path in ("Makefile", "tools/loop/run.py", ".github/workflows/loop.yml"):
        assert select(["package.json", path]) == ("full", "")
    assert select([]) == ("full", "")


def test_editing_a_browser_case_includes_its_file():
    assert select(["tools/loop/tests/forecast.e2e.mjs"]) == ("pr", r"@smoke|forecast\.e2e\.mjs")
    assert select(["tools/loop/tests/fixture.e2e.mjs"]) == ("full", "")
