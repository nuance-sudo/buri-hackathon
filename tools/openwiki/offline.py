#!/usr/bin/env python3
"""OpenWiki 0.11.0 の可視化を単一の完全オフライン HTML にまとめる。

使い方: python offline.py WIKI_DIR VENDOR_DIR OUTPUT_HTML
VENDOR_DIR には <package>/<file> 形式の CDN 依存物、NotoSansJP-VF.ttf、OFL.txt を置く。
"""
import base64
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path


class OfflineError(RuntimeError):
    pass


CSP_PATTERN = re.compile(r'content="default-src [^"]+"')
CDN_SCRIPT = re.compile(
    r'<script\s+src="https://cdn\.jsdelivr\.net/npm/([^@]+)@[^/]+/([^"]+)"'
    r'\s+integrity="([^"]+)"[^>]*></script>'
)
CLIENT_TAG = '<script type="module" src="./client.js"></script>'
FETCH_LINE = 'const res = await fetch(graphUrl);'
GRAPH_LINE = 'graph = (await res.json());'
EXPECTED_CDN_SCRIPTS = 4


def digest(text: str) -> str:
    return "sha384-" + base64.b64encode(hashlib.sha384(text.encode()).digest()).decode()


def require(condition: bool, message: str) -> None:
    if not condition:
        raise OfflineError(message)


def read_text(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except OSError as e:
        raise OfflineError(f"読み込めません: {path}: {e}") from e


def build(static: Path, vendor_dir: Path, work: Path) -> tuple[str, dict]:
    hashes: list[str] = []

    def script(code: str) -> str:
        value = digest(code)
        hashes.append(f"'{value}'")
        payload = base64.b64encode(code.encode()).decode()
        return f'<script integrity="{value}" src="data:text/javascript;base64,{payload}"></script>'

    def vendor(m: re.Match) -> str:
        package, file, checksum = m.groups()
        path = vendor_dir / package / file
        try:
            code = path.read_bytes().decode()
        except OSError as e:
            raise OfflineError(f"vendor ファイルがありません: {path}") from e
        if digest(code) != checksum:
            raise OfflineError(f"SRI 不一致: {package}/{file}")
        return script(code.replace("\r\n", "\n"))

    html = read_text(static / "index.html")
    require("<head>" in html and "</head>" in html and "</html>" in html,
            "index.html が OpenWiki 0.11.0 の想定構造ではありません")
    html = html.replace('<meta charset="utf-8" />', "").replace(
        "<head>", '<head><meta charset="utf-8" />', 1)

    html = CDN_SCRIPT.sub(vendor, html)
    require(len(hashes) == EXPECTED_CDN_SCRIPTS,
            f"CDN script が {len(hashes)} 件（想定 {EXPECTED_CDN_SCRIPTS} 件）")
    html = re.sub(r"<link [^>]+>", "", html)
    html = html.replace("</head>", "<style>" + read_text(static / "styles.css") + "</style></head>")

    lib = read_text(static / "client-lib.js").replace("export ", "")
    client_src = read_text(static / "client.js")
    require(client_src.splitlines() and client_src.splitlines()[0].endswith('from "./client-lib.js";'), "client.js が想定形式ではありません")
    client = client_src.split("\n", 1)[1]
    graph_text = read_text(static / "graph.json")
    try:
        data = json.loads(graph_text)
    except json.JSONDecodeError as e:
        raise OfflineError(f"graph.json が不正です: {e}") from e
    require(isinstance(data, dict) and data.get("nodes") and "edges" in data,
            "グラフが空、または nodes/edges がありません")
    require(FETCH_LINE in client and GRAPH_LINE in client,
            "client.js に想定の fetch/graph 行がありません")
    inline = "graph = " + json.dumps(data, ensure_ascii=False) + ";"
    client = client.replace(FETCH_LINE, "").replace(GRAPH_LINE, inline)
    require(CLIENT_TAG in html, "index.html に client.js の script タグがありません")
    html = html.replace(CLIENT_TAG, script("(()=>{\n" + lib + "\n" + client + "\n})();"))

    csp = (f"default-src 'none'; script-src {' '.join(hashes)}; style-src 'unsafe-inline'; "
           "img-src data:; font-src data:; base-uri 'none'; form-action 'none'")
    html, n = CSP_PATTERN.subn(lambda m: f'content="{csp}"', html)
    require(n == 1, "CSP meta が見つかりません")

    font_out = work / "jp.woff2"
    try:
        subprocess.run(
            ["pyftsubset", str(vendor_dir / "NotoSansJP-VF.ttf"),
             f"--text-file={static / 'graph.json'}", "--flavor=woff2",
             f"--output-file={font_out}"],
            check=True)
    except (OSError, subprocess.CalledProcessError) as e:
        raise OfflineError(f"pyftsubset に失敗しました: {e}") from e
    font = base64.b64encode(font_out.read_bytes()).decode()
    css = ("@font-face{font-family:WikiJP;src:url(data:font/woff2;base64," + font +
           ') format("woff2");font-weight:100 900}'
           "body,button,input,#detail *{font-family:Arial,WikiJP,sans-serif}"
           "pre,code,pre *{font-family:monospace,WikiJP!important}")
    license_text = read_text(vendor_dir / "OFL.txt").replace("--", "- -")
    html = html.replace("</head>", "<style>" + css + "</style></head>").replace(
        "</html>", "<!--" + license_text + "--></html>")
    return html, data


def main(argv: list[str]) -> int:
    if len(argv) != 4:
        print("usage: python offline.py WIKI_DIR VENDOR_DIR OUTPUT_HTML", file=sys.stderr)
        return 2
    wiki, vendor_dir, output = (Path(a).absolute() for a in argv[1:])
    tmp_name = None
    try:
        require(wiki.is_dir(), f"WIKI_DIR がありません: {wiki}")
        require(vendor_dir.is_dir(), f"VENDOR_DIR がありません: {vendor_dir}")
        with tempfile.TemporaryDirectory(prefix="openwiki-offline-") as tmp:
            work = Path(tmp)
            static = work / "static"
            try:
                subprocess.run(["openwiki", "visualize", str(wiki), "--export", str(static)],
                               check=True)
            except (OSError, subprocess.CalledProcessError) as e:
                raise OfflineError(f"openwiki visualize に失敗しました: {e}") from e
            html, data = build(static, vendor_dir, work)

        output.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp_name = tempfile.mkstemp(dir=output.parent, prefix=output.name + ".", suffix=".tmp")
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(html)
        os.replace(tmp_name, output)  # 同一ディレクトリ内の atomic 置換
        tmp_name = None
        print(f"{output}: {len(data['nodes'])} pages, {len(data['edges'])} links")
        return 0
    except OfflineError as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    finally:
        if tmp_name and os.path.exists(tmp_name):
            os.unlink(tmp_name)


if __name__ == "__main__":
    sys.exit(main(sys.argv))
