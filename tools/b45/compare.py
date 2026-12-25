"""Use the repository's Stickler exact comparator on operation IDs only."""
import json
import sys
from importlib.metadata import version
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "stickler"))
from score import same

json.dump({
    "stickler": version("stickler-eval"),
    "matches": [bool(same(expected, selected)) for expected, selected in json.load(sys.stdin)],
}, sys.stdout)
