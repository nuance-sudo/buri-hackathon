"""CPU pilot. Cache frozen representations once for the two paired tasks."""
import json
import sys
from pathlib import Path

import torch
from torch import nn
from bert_model import (Classifier, choices, configure, decode, encode, features, fields,
                        intents, modes, multiple, ops)

torch.set_num_threads(4)
root, model_dir = map(Path, sys.argv[1:3])
train, dev = [[json.loads(line) for line in (root / f"{split}.jsonl").read_text().splitlines()]
              for split in ("train", "dev")]
assert len(train) == 500 and len(dev) == 102
probe = [json.loads(line) for line in (root / "probe.jsonl").read_text().splitlines()]
assert len(probe) == 60
data = train + dev + probe
configure(model_dir)
assert fields == list(train[0]["target"]["operations"])
assert intents == sorted({row["target"]["intent"] for row in train})

if __name__ == "__main__" and "--prepare" in sys.argv:
    torch.save(features(data, model_dir),root/"states.pt")
    sys.exit()


def labels(row):
    t = row["target"]
    pair = [t["selected"][k] for k in multiple(row) if k in t["selected"]]
    assert len(pair) <= 1
    return [intents.index(t["intent"]), *[ops.index(t["operations"][k]) for k in fields],
            choices.index(pair[0]) if pair else -100,
            modes.index(t["ageMode"]) if t["ageMode"] else -100]


def fit(seed, plus, states, ids, gold):
    torch.manual_seed(seed)
    model = Classifier()
    optimizer = torch.optim.AdamW(model.parameters(),lr=.002)
    weights = []
    for col,size in zip(gold.T,[8]+[4]*9+[3,4]):
        freq = col[col>=0].bincount(minlength=size).float()
        weights.append((freq.max()/freq.clamp_min(1)).sqrt().clamp_max(6))
    for _ in range(18):
        for batch in torch.randperm(len(train)).split(50):
            logits = model(states[batch],ids[batch])
            loss = 0
            for j in range(12 if plus else 10):
                y = gold[batch,j]
                if (y>=0).any():
                    ce = nn.functional.cross_entropy(logits[j],y,weight=weights[j])
                    loss += ce * (2 if j == 0 else 1)
            optimizer.zero_grad()
            loss.backward()
            optimizer.step()
    torch.save(model.state_dict(), root / f"head-{seed}-{'plus' if plus else 'B'}.pt")
    with torch.no_grad():
        pred = model.eval()(states[len(train):],ids[len(train):])
        indices = torch.stack([head.argmax(1) for head in pred],1)
    return [decode(r,p,plus) for r,p in zip(dev + probe,indices.tolist(),strict=True)]


def metrics(predictions, split):
    out = {}
    for r,p in zip(split,predictions,strict=True):
        t = r["target"]
        flags = dict(intent=t["intent"]==p["intent"], operations=t["operations"]==p["operations"],
                     exact=t==p, sex=t["operations"]["sex"]==p["operations"]["sex"])
        if multiple(r):
            flags["multi"] = t==p
            if t["selected"].keys() & set(multiple(r)):
                flags["selection"] = all(t["selected"].get(k)==p["selected"].get(k) for k in multiple(r))
        if "age" in multiple(r):
            flags["age"] = t==p
        if t["intent"]=="clarify":
            flags["clarify"] = p["intent"]=="clarify"
        for k,b in flags.items():
            out.setdefault(k,[]).append(b)
    return {k:[sum(v),len(v)] for k,v in out.items()}


states, ids = torch.load(root/"states.pt",weights_only=True)
assert torch.equal(ids,nn.utils.rnn.pad_sequence([torch.tensor(encode(r)) for r in data],batch_first=True))
gold = torch.tensor([labels(r) for r in train])
for seed in (17,42,73):
    reports = []
    for plus in (False,True):
        pred = fit(seed,plus,states,ids,gold)
        print(seed,"B+" if plus else "B","dev",metrics(pred[:len(dev)],dev),"probe",metrics(pred[len(dev):],probe),flush=True)
        reports.append(pred)
    with (root/f"paired-{seed}.jsonl").open("w") as f:
        for r,b,p in zip(dev + probe,*reports,strict=True):
            print(json.dumps(dict(id=r["id"],input=r["input"],gold=r["target"],B=b,plus=p),
                             ensure_ascii=False),file=f)
