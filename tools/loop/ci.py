"""Select PR browser coverage from the merge result relative to its base."""
import os
import re
from pathlib import PurePosixPath
import subprocess


# Playwright --grep matches file names and tags in the full title.
AREAS = {
    "apps/web/src/conversation/": ("conversation",),
    "src/conversation/": ("conversation",),
    "tools/assist/": ("conversation",),
    "tools/conversation-": ("conversation",),
    "apps/web/src/forecast/": ("forecast", "monthly", r"conversation\.e2e"),
    "tools/forecast/": ("forecast", "monthly", r"conversation\.e2e"),
    "apps/web/src/tram/": ("tram-layer", "pulse-map"),
    "apps/web/src/pulse/": ("pulse-map", "copilot", "miniatures", "city-startup", "vertical-slice", "monthly", "tram-layer"),
}


def harness(path):
    return path.startswith(".github/workflows/") or path in {
        "Makefile",
        "tools/loop/tests/fixture.e2e.mjs", "tools/loop/tests/vertical-slice.e2e.mjs",
    } or (path.startswith("tools/loop/") and not path.startswith("tools/loop/tests/"))


def select(paths):
    if not paths or any(harness(p) for p in paths):
        return "full", ""
    groups = set()
    for path in paths:
        if path in {"README.md", "AGENTS.md", "HANDOFF.md"} or (
            path.startswith("docs/") and PurePosixPath(path).suffix in {".md", ".html", ".gif", ".webp", ".png", ".jpg"}
        ):
            continue
        groups.add("@smoke")
        if re.fullmatch(r"tools/loop/tests/[a-z0-9-]+\.e2e\.mjs", path):
            groups.add(re.escape(PurePosixPath(path).name))
            continue
        if path.startswith("tools/loop/tests/") and path.endswith(".e2e.mjs"):
            return "all", ""
        if path.startswith(("tests/", "tools/stickler/", "tools/loop/tests/")):
            continue
        for prefix, names in AREAS.items():
            if path.startswith(prefix):
                groups.update(names)
                break
        else:
            return "all", ""
    return ("pr", "|".join(sorted(groups))) if groups else ("docs", "")


if __name__ == "__main__":
    event = os.environ["GITHUB_EVENT_NAME"]
    mode, grep = "full", ""
    if event == "push":
        mode = "all"
    elif event == "pull_request":
        base = os.environ["PR_BASE"]
        parent = subprocess.check_output(["git", "rev-parse", "HEAD^1"], text=True).strip()
        if base == parent:
            diff = subprocess.check_output(["git", "diff", "--no-renames", "--name-only", "-z", base, "HEAD"])
            mode, grep = select(os.fsdecode(diff).split("\0")[:-1])
            if mode == "docs":
                subprocess.run(["git", "diff", "--check", base, "HEAD"], check=True)
    print(f"Loop checks: {mode}, Playwright: {grep or mode}")
    with open(os.environ["GITHUB_OUTPUT"], "a") as output:
        print(f"mode={mode}\ngrep={grep}", file=output)
