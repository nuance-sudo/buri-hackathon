"""Render self-contained CloudFormation without uploading a deployment archive."""
from pathlib import Path
from textwrap import indent


def render():
    template = Path(__file__).with_name("guard.yaml").read_text()
    marker = "          # INSERT_GUARD_PY"
    if template.count(marker) != 1:
        raise ValueError("Missing unique guard source marker")
    source = Path(__file__).with_name("guard.py").read_text()
    # Keep Japanese string literals intact across CloudFormation's inline-code transport.
    source = source.encode("ascii", "backslashreplace").decode("ascii")
    return template.replace(marker, indent(source.rstrip(), " " * 10))


if __name__ == "__main__":
    print(render(), end="")
