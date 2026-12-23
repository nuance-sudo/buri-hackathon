"""CPU pilot. Cache frozen representations once for the two paired tasks."""
import json
import re
import sys
from pathlib import Path

import torch
from torch import nn
from transformers import BertModel

torch.set_num_threads(4)
root, model_dir = map(Path, sys.argv[1:3])
train, dev = [[json.loads(line) for line in (root / f"{split}.jsonl").read_text().splitlines()]
              for split in ("train", "dev")]
assert len(train) == 500 and len(dev) == 102
probe = [json.loads(line) for line in (root / "probe.jsonl").read_text().splitlines()]
assert len(probe) == 60
data = train + dev + probe
fields = list(train[0]["target"]["operations"])
intents = sorted({row["target"]["intent"] for row in train})
ops = ["KEEP", "SET", "CLEAR", "UNKNOWN"]
modes = ["single", "range", "union", "compare"]
choices = [[1], [2], [1, 2]]
contexts = {"current":"通常", "age-active":"年代指定中", "sex-active":"性別指定中",
            "pending-difference":"比較する時刻を確認中"}
markers = dict(place="駅", time="時", age="代", sex="性", date="日", ratio="率")
tokens = [f"[{k.upper()}_{i}]" for k in markers for i in (1,2)]
vocab = {s:i for i,s in enumerate((model_dir/"vocab.txt").read_text().splitlines())}
pattern = r"\[[A-Z]+_\d+\]|."
vocab.update({tok:len(vocab)+i for i,tok in enumerate(tokens)})


def encode(row):
    x = row["input"]
    text = contexts[x["context"]] + "。" + x["masked"]
    return [2] + [vocab.get(t,1) for t in re.findall(pattern,text)] + [3]


def features():
    bert = BertModel.from_pretrained(model_dir, add_pooling_layer=False).eval()
    bert.resize_token_embeddings(len(vocab), mean_resizing=False)
    bert.requires_grad_(False)
    # Add new character IDs, initialized with field-specific semantics.
    emb = bert.embeddings.word_embeddings.weight
    for i,tok in enumerate(tokens):
        field = tok[1:].split("_")[0].lower()
        emb[vocab[tok]] = .85*emb[vocab[markers[field]]] + .15*emb[vocab["一二"[i%2]]]
    ids = nn.utils.rnn.pad_sequence([torch.tensor(encode(r)) for r in data],batch_first=True)
    outputs = []
    for batch in ids.split(32):
        hidden = bert(batch, attention_mask=batch.ne(0), output_hidden_states=True).hidden_states
        outputs.append((hidden[4] + hidden[8] + hidden[12])/3)
    return torch.cat(outputs), ids


if __name__ == "__main__" and "--prepare" in sys.argv:
    torch.save(features(),root/"states.pt")
    sys.exit()


def multiple(row):
    return [k for k in markers if f"[{k.upper()}_2]" in row["input"]["masked"]]


def labels(row):
    t = row["target"]
    pair = [t["selected"][k] for k in multiple(row) if k in t["selected"]]
    assert len(pair) <= 1
    return [intents.index(t["intent"]), *[ops.index(t["operations"][k]) for k in fields],
            choices.index(pair[0]) if pair else -100,
            modes.index(t["ageMode"]) if t["ageMode"] else -100]


def rules(text, field, intent):
    if intent == "compare.difference":
        return [1,2], "compare"
    if re.search("じゃなく|ではなく|訂正|に変更|切り替|から.*に変",text):
        return [2], "single"
    if re.search("撤回|じゃない|取り消し",text):
        return [1], "single"
    if field == "age":
        if re.search("から|〜|～|以上",text):
            return [1,2], "range"
        if re.search("と|及び|および",text):
            return [1,2], "union"
    return [], None  # unresolved


def decode(row, result, plus):
    intent = intents[result[0]]
    operations = {k:ops[n] for k,n in zip(fields,result[1:10])}
    text = row["input"]["masked"]
    selected, mode = {}, None
    for field in markers:
        if operations[field] != "SET":
            continue
        if field in multiple(row):
            if plus:
                ids = choices[result[10]]
                kind = modes[result[11]]
            else:
                ids,kind = rules(text,field,intent)
        else:
            ids = [1] if f"[{field.upper()}_1]" in text else []
            kind = "single"
        selected[field] = ids
        if field == "age":
            mode = kind
    return dict(intent=intent, operations=operations, selected=selected, ageMode=mode)


class Classifier(nn.Module):
    def __init__(self):
        super().__init__()
        self.mask = nn.Embedding(len(tokens)+1,32,padding_idx=0)
        self.proj = nn.Sequential(nn.Linear(800,128), nn.GELU())
        self.conv = nn.Conv1d(128,128,3,padding=1)
        self.output = nn.Sequential(nn.LayerNorm(256), nn.Dropout(.2), nn.Linear(256,51))

    def forward(self, seq, ids):
        tag = (ids-len(vocab)+len(tokens)+1).clamp_min(0)
        x = self.proj(torch.cat([seq,self.mask(tag)],-1))
        z = torch.cat([x,self.conv(x.transpose(1,2)).transpose(1,2)],-1)
        pooled = z.masked_fill(ids.eq(0).unsqueeze(-1),-1e4).amax(1)
        return self.output(pooled).split([8]+[4]*9+[3,4],1)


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
