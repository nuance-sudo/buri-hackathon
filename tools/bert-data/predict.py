"""Offline batch inference. Reads only masked strings and coarse context."""
import json
import sys
from pathlib import Path
from time import perf_counter

import torch
from bert_model import Classifier, configure, decode, encode, features

torch.set_num_threads(4)
model_dir, *weights = map(Path, sys.argv[1:])
configure(model_dir)
rows = [{"input": item} for item in json.load(sys.stdin)]
assert rows and all(len(encode(r)) <= 512 for r in rows)
start = perf_counter()
assert weights
runs = []
with torch.no_grad():
    x, ids = features(rows, model_dir)
    for path in weights:
        model = Classifier()
        model.load_state_dict(torch.load(path, weights_only=True))
        heads = model.eval()(x, ids)
        best = torch.stack([h.argmax(1) for h in heads], 1).tolist()
        runs.append([decode(row, result, True) for row,result in zip(rows,best,strict=True)])
json.dump({"seconds": perf_counter()-start, "runs": runs}, sys.stdout, ensure_ascii=False)
