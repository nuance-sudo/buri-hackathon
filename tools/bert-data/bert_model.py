"""Shared masked B+ encoder and classification heads."""
import re
import torch
from torch import nn
from transformers import BertModel

fields = "place date forecast time age metric baseline ratio sex".split()
intents = sorted("read.value read.series compare.difference compare.rate rank.order derive.proportion explain.result clarify".split())
ops = ["KEEP", "SET", "CLEAR", "UNKNOWN"]
modes = ["single", "range", "union", "compare"]
choices = [[1], [2], [1, 2]]
contexts = {"current":"通常", "age-active":"年代指定中", "sex-active":"性別指定中",
            "pending-difference":"比較する時刻を確認中"}
markers = dict(place="駅", time="時", age="代", sex="性", date="日", ratio="率")
tokens = [f"[{k.upper()}_{i}]" for k in markers for i in (1,2)]

vocab = {}


def configure(model_dir):
    vocab.clear()
    vocab.update({s:i for i,s in enumerate((model_dir/"vocab.txt").read_text().splitlines())})
    vocab.update({tok:len(vocab)+i for i,tok in enumerate(tokens)})


pattern = r"\[[A-Z]+_\d+\]|."


def encode(row):
    x = row["input"]
    text = contexts[x["context"]] + "。" + x["masked"]
    return [2] + [vocab.get(t,1) for t in re.findall(pattern,text)] + [3]


def features(data, model_dir):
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


def multiple(row):
    return [k for k in markers if f"[{k.upper()}_2]" in row["input"]["masked"]]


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
