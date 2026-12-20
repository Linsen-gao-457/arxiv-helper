#!/usr/bin/env python3
"""把一篇 arXiv 论文变成"定理地图"：定理、证明，以及它们之间的引用关系。

用法：
    python3 arxiv_helper.py 1706.03762
    python3 arxiv_helper.py https://arxiv.org/abs/1706.03762 -o out.html --open

只用标准库。流程：下载源码 -> 展平成一个 tex -> 抽取结构 -> 生成 HTML。
"""
import argparse
import gzip
import html
import io
import json
import re
import sys
import tarfile
import urllib.error
import urllib.request
import webbrowser
from dataclasses import dataclass, field
from pathlib import Path

CACHE = Path.home() / ".cache" / "arxiv-helper"
MAX_BYTES = 200 * 1024 * 1024  # 下载和解压的总上限

ID_RE = re.compile(r"(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?/\d{7}(?:v\d+)?)")
REF_RE = re.compile(r"\\(?:[cC]ref|autoref|eqref|ref|thref|hyperref)\*?\s*(?:\{([^{}]+)\}|\[([^\]]+)\])")
LABEL_RE = re.compile(r"\\label\s*\{([^{}]+)\}")

MATH_ENVS = ["equation", "align", "gather", "multline", "eqnarray", "alignat", "flalign", "displaymath", "math"]
# 论文没有用 \newtheorem 声明（例如声明写在期刊的 cls 里）时的默认环境
DEFAULT_THEOREMS = {
    "theorem": "Theorem", "thm": "Theorem", "lemma": "Lemma", "lem": "Lemma",
    "proposition": "Proposition", "prop": "Proposition", "corollary": "Corollary", "cor": "Corollary",
    "definition": "Definition", "defn": "Definition", "assumption": "Assumption",
    "remark": "Remark", "conjecture": "Conjecture", "claim": "Claim",
}


# ---------- 1. 下载 ----------

def parse_id(text):
    m = ID_RE.search(text)
    if not m:
        raise ValueError(f"看不懂这个论文编号：{text}")
    return m.group(1)


def fetch(arxiv_id):
    """下载并解压源码，返回目录。已有缓存就直接用。"""
    dest = CACHE / arxiv_id.replace("/", "_")
    if any(dest.rglob("*.tex")):
        return dest
    req = urllib.request.Request(
        f"https://arxiv.org/src/{arxiv_id}", headers={"User-Agent": "arxiv-helper/0.1"}
    )
    with urllib.request.urlopen(req, timeout=60) as r:
        data = r.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise ValueError("源码包太大，已放弃")
    unpack(data, dest)
    return dest


def unpack(data, dest):
    """arXiv 可能返回 tar.gz、单个 gzip 的 tex，或者 PDF（作者没交源码）。"""
    if data.startswith(b"%PDF"):
        raise ValueError("这篇论文只有 PDF，没有 LaTeX 源码")
    dest.mkdir(parents=True, exist_ok=True)
    root = dest.resolve()
    try:
        tar = tarfile.open(fileobj=io.BytesIO(data), mode="r:*")
    except tarfile.ReadError:
        if data.startswith(b"\x1f\x8b"):
            with gzip.GzipFile(fileobj=io.BytesIO(data)) as f:
                data = f.read(MAX_BYTES)
        if data.startswith(b"%PDF"):
            raise ValueError("这篇论文只有 PDF，没有 LaTeX 源码")
        (dest / "main.tex").write_bytes(data)
        return
    total = 0
    with tar:
        for m in tar:
            target = (root / m.name).resolve()
            # 压缩包是不可信数据：跳过链接，也不允许写到目标目录之外
            if not m.isfile() or root not in target.parents:
                continue
            total += m.size
            if total > MAX_BYTES:
                raise ValueError("解压后太大，已放弃")
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(tar.extractfile(m).read())


# ---------- 2. 展平 ----------

def read_tex(path):
    raw = path.read_bytes()
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        text = raw.decode("latin-1")
    return strip_comments(text.replace("\r\n", "\n"))


def strip_comments(text):
    text = re.sub(r"(?m)^[ \t]*%.*\n?", "", text)  # 整行注释连换行一起删，避免多出段落
    text = re.sub(r"(?<!\\)((?:\\\\)*)%.*", r"\1", text)
    return re.sub(r"\\begin\{comment\}.*?\\end\{comment\}", "", text, flags=re.S)


def flatten(path, root, depth=0):
    text = read_tex(path)
    if depth > 10:
        return text

    def sub(m):
        name = m.group(1).strip().strip('"')
        for base in (root, path.parent):
            for cand in (base / name, base / (name + ".tex")):
                if cand.is_file() and root.resolve() in cand.resolve().parents:
                    return flatten(cand, root, depth + 1)
        return ""

    return re.sub(r"\\(?:input|include|subfile)\s*\{([^{}]+)\}", sub, text)


def load_paper(root):
    """返回 (导言区和本地宏包, 正文)。有多个主文件时取展开后最长的那个。"""
    mains = []
    for p in sorted(root.rglob("*.tex")):
        if re.search(r"\\document(?:class|style)\b", read_tex(p)):
            mains.append(flatten(p, root))
    if not mains:
        raise ValueError("没有找到主 tex 文件")
    full = max(mains, key=len)
    pre, sep, body = full.partition(r"\begin{document}")
    if not sep:
        pre, body = full, full
    styles = "\n".join(read_tex(p) for p in sorted(root.rglob("*.sty")))
    return styles + "\n" + pre, body.split(r"\end{document}")[0]


# ---------- 3. 解析 ----------

def group(text, i, pair="{}"):
    """从 i 开始（跳过空白）读一个配平的括号组，返回 (内容, 结束位置)；没有则 (None, i)。"""
    j = i
    while j < len(text) and text[j].isspace():
        j += 1
    if j >= len(text) or text[j] != pair[0]:
        return None, i
    depth, k = 0, j
    braces = 0  # 读 [] 时忽略 {} 里面的方括号
    while k < len(text):
        c = text[k]
        if c == "\\":
            k += 2
            continue
        if pair == "[]" and c in "{}":
            braces += 1 if c == "{" else -1
        elif braces == 0 and c == pair[0]:
            depth += 1
        elif braces == 0 and c == pair[1]:
            depth -= 1
            if depth == 0:
                return text[j + 1:k], k + 1
        k += 1
    return None, i


def parse_macros(text):
    """返回 {名字: (定义, 参数个数, 第一个参数的默认值)}。"""
    out = {}
    for m in re.finditer(r"\\(?:re|provide)?newcommand\*?|\\providecommand\*?|\\DeclareRobustCommand\*?", text):
        name, i = group(text, m.end())
        if name is None:
            n = re.match(r"\s*(\\[a-zA-Z]+)", text[m.end():])
            if not n:
                continue
            name, i = n.group(1), m.end() + n.end()
        nargs, i = group(text, i, "[]")
        default, i = group(text, i, "[]") if nargs else (None, i)
        body, _ = group(text, i)
        if body is not None and re.fullmatch(r"\s*\\[a-zA-Z]+\s*", name):
            count = int(nargs) if nargs and nargs.strip().isdigit() else 0
            out[name.strip()[1:]] = (body, count, default)
    for m in re.finditer(r"\\def\s*\\([a-zA-Z]+)((?:#\d)*)\s*(?=\{)", text):
        body, _ = group(text, m.end())
        if body is not None:
            out[m.group(1)] = (body, m.group(2).count("#"), None)
    for m in re.finditer(r"\\DeclareMathOperator(\*?)\s*\{?\s*\\([a-zA-Z]+)\s*\}?", text):
        body, _ = group(text, m.end())
        if body is not None:
            out[m.group(2)] = (r"\operatorname%s{%s}" % (m.group(1), body), 0, None)
    # 引用自己或用到 TeX 内部命令的宏，MathJax 处理不了
    return {
        k: v for k, v in out.items()
        if not re.search(r"\\%s(?![a-zA-Z])" % k, v[0]) and "@" not in v[0] and "\\csname" not in v[0]
    }


def parse_theorem_envs(text):
    envs = {}
    for m in re.finditer(r"\\newtheorem\*?", text):
        name, i = group(text, m.end())
        _, i = group(text, i, "[]")
        title, _ = group(text, i)
        if name and title:
            envs[name.strip()] = plain(title)
    for m in re.finditer(r"\\declaretheorem\s*", text):
        opts, i = group(text, m.end(), "[]")
        name, _ = group(text, i)
        if name:
            t = re.search(r"(?:name|title)\s*=\s*\{?([^,{}\]]+)", opts or "")
            envs[name.strip()] = t.group(1).strip() if t else name.strip().capitalize()
    return {**DEFAULT_THEOREMS, **envs}


def find_envs(text, names):
    """找出所有指定环境，返回 [(起点, 终点, 名字, 内容)]，支持同名嵌套。"""
    alt = "|".join(re.escape(n) for n in sorted(names, key=len, reverse=True))
    stack, out = [], []
    for m in re.finditer(r"\\(begin|end)\s*\{(%s)(\*?)\}" % alt, text):
        name = m.group(2)
        if m.group(1) == "begin":
            stack.append((name, m.start(), m.end()))
        else:
            while stack:  # 丢弃没有闭合的内层环境
                n, start, inner = stack.pop()
                if n == name:
                    out.append((start, m.end(), name, text[inner:m.start()]))
                    break
    return sorted(out)


def refs_in(text):
    keys = []
    for m in REF_RE.finditer(text):
        keys += [k.strip() for k in (m.group(1) or m.group(2)).split(",")]
    return list(dict.fromkeys(keys))


@dataclass
class Result:
    id: str
    kind: str
    note: str
    body: str
    section: str
    labels: list
    proofs: list = field(default_factory=list)
    uses: list = field(default_factory=list)     # 陈述或证明里引用到的 Result id
    used_by: list = field(default_factory=list)


@dataclass
class Paper:
    title: str
    results: list
    equations: dict   # label -> 公式源码
    owner: dict       # label -> Result id
    macros: dict


def parse_paper(pre, body):
    macros = parse_macros(pre + "\n" + body)
    # 有人用 \be ... \ee 代替 \begin{equation}，先展开，否则找不到环境
    for name, (text, n, _) in macros.items():
        if n == 0 and re.fullmatch(r"\s*\\(begin|end)\s*\{[^{}]+\}\s*", text):
            body = re.sub(r"\\%s(?![a-zA-Z])" % name, lambda _m, t=text: t, body)

    title = ""
    m = re.search(r"\\(?:icml)?title\s*(?=[\[{])", pre + "\n" + body)
    if m:
        src = pre + "\n" + body
        _, i = group(src, m.end(), "[]")
        title = plain(group(src, i)[0] or "")

    sections = []
    heads = []  # (层级, 标题结束位置, 标题源码)，用来找"整节都是证明"的附录
    for m in re.finditer(r"\\((?:sub)*)section\*?\s*(?=[\[{])", body):
        _, i = group(body, m.end(), "[]")
        head, i = group(body, i)
        sections.append((m.start(), plain(head or "")))
        heads.append((len(m.group(1)), i, head or ""))

    kinds = parse_theorem_envs(pre + "\n" + body)
    kinds.pop("proof", None)
    results, owner, spans = [], {}, []
    for start, end, name, inner in find_envs(body, list(kinds) + ["restatable"]):
        note, i = group(inner, 0, "[]")
        if name == "restatable":
            name, i = group(inner, i)
            _, i = group(inner, i)
        section = next((t for p, t in reversed(sections) if p < start), "")
        labels = LABEL_RE.findall(inner)
        if labels and labels[0] in owner:  # 附录里重述的同一个定理，合并到第一次出现的地方
            spans.append((end, owner[labels[0]]))
            continue
        r = Result(f"r{len(results) + 1}", kinds.get(name, name or "Theorem"), note or "",
                   inner[i:].strip(), section, labels)
        results.append(r)
        spans.append((end, r.id))
        for lab in r.labels:
            owner[lab] = r.id
    by_id = {r.id: r for r in results}

    for start, _, _, inner in find_envs(body, ["proof"]):
        note, i = group(inner, 0, "[]")
        # "Proof of Theorem \ref{x}" 归给 x，否则归给前面最近的定理
        target = next((owner[k] for k in refs_in(note or "") if k in owner), None)
        if target is None and not re.search(r"\bof\b", note or ""):
            target = next((rid for e, rid in reversed(spans) if e <= start), None)
        if target:
            by_id[target].proofs.append(inner[i:].strip())

    # 没有 proof 环境时，找标题写着 "Proof of Theorem \ref{x}" 的小节，
    # 或者定理自己注明 "proved in Appendix \ref{y}" 的小节
    for n, (level, start, head) in enumerate(heads):
        end = next((sections[j][0] for j in range(n + 1, len(heads)) if heads[j][0] <= level), len(body))
        text = body[start:end]
        lab = re.match(r"\s*\\label\s*\{([^{}]+)\}", text)
        keys = set(LABEL_RE.findall(head)) | ({lab.group(1)} if lab else set())
        named = {owner.get(k) for k in refs_in(head)} if re.search(r"\bproofs?\b", head, re.I) else set()
        for r in results:
            noted = re.search(r"\b(?:proof|prove[dn]?)\b", r.note, re.I) and keys & set(refs_in(r.note))
            if not r.proofs and (r.id in named or noted):
                r.proofs.append(text.strip())

    for r in results:
        for key in refs_in("\n".join([r.body] + r.proofs)):
            dep = owner.get(key)
            if dep and dep != r.id and dep not in r.uses:
                r.uses.append(dep)
                by_id[dep].used_by.append(r.id)

    equations = {}
    for _, _, name, inner in find_envs(body, MATH_ENVS):
        for lab in LABEL_RE.findall(inner):
            equations[lab] = inner
    return Paper(title, results, equations, owner, macros)


# ---------- 4. 输出 HTML ----------

def plain(tex):
    """标题一类的短文本：去掉命令，只留文字。"""
    tex = re.sub(r"\\(?:thanks|footnote|label)\s*\{[^{}]*\}", "", tex)
    tex = re.sub(r"\\\\(?:\[[^\]]*\])?", " ", tex)
    tex = re.sub(r"\\[a-zA-Z]+\*?", " ", tex)
    return " ".join(re.sub(r"[{}$]", "", tex).replace("~", " ").split())


MATH_RE = re.compile(
    r"\$\$.+?\$\$|(?<!\\)\$.+?(?<!\\)\$|\\\(.+?\\\)|(?<!\\)\\\[.+?\\\]"
    r"|\\begin\{(%s)(\*?)\}.*?\\end\{\1\2\}" % "|".join(MATH_ENVS), re.S)


def clean_math(tex):
    tex = LABEL_RE.sub("", tex)
    tex = REF_RE.sub(lambda m: r"\text{(%s)}" % (m.group(1) or m.group(2)).replace("_", r"\_"), tex)
    if tex.startswith("$$"):
        return r"\[" + tex[2:-2] + r"\]"
    if tex.startswith("$"):
        return r"\(" + tex[1:-1] + r"\)"
    return tex


def to_html(tex, paper):
    """把定理或证明转成 HTML。公式原样交给 MathJax，只处理常见的文本命令。"""
    stash = []

    def keep(fragment):
        stash.append(fragment)
        return f"\x00{len(stash) - 1}\x00"

    def ref(m):
        links = []
        for key in (k.strip() for k in (m.group(1) or m.group(2)).split(",")):
            if key in paper.owner:
                links.append('<a class="ref" href="#%s">%s</a>' % (paper.owner[key], html.escape(key)))
            else:
                tip = html.escape(paper.equations.get(key, "").strip(), quote=True)
                links.append('<span class="ref" title="%s">%s</span>' % (tip, html.escape(key)))
        return keep(", ".join(links))

    def math(m):
        return keep(html.escape(clean_math(m.group(0))))

    t = MATH_RE.sub(math, tex)
    for name, (body, n, _) in paper.macros.items():  # 文字里的无参数宏，例如 \method
        if n == 0 and "\\" + name in t:
            em = re.fullmatch(r"\s*\\ensuremath\s*\{(.*)\}\s*", body, re.S)
            value = keep(html.escape(r"\(" + em.group(1) + r"\)")) if em else plain(body)
            t = re.sub(r"\\%s(?![a-zA-Z])" % name, lambda _m, v=value: v, t)
    t = LABEL_RE.sub("", t)
    t = REF_RE.sub(ref, t)
    t = re.sub(r"\\[cC]ite[a-zA-Z]*\*?\s*(?:\[[^\]]*\]\s*)*\{([^{}]*)\}",
               lambda m: keep('<span class="cite">[%s]</span>' % html.escape(m.group(1))), t)
    t = html.escape(t, quote=False)
    for _ in range(3):  # 处理几层嵌套
        t = re.sub(r"\\(?:emph|textit)\s*\{([^{}]*)\}", r"<em>\1</em>", t)
        t = re.sub(r"\\(?:textbf|paragraph)\s*\{([^{}]*)\}", r"<strong>\1</strong>", t)
    t = re.sub(r"\\begin\{(?:itemize|enumerate)\}(?:\[[^\]]*\])?", "<ul>", t)
    t = re.sub(r"\\end\{(?:itemize|enumerate)\}", "</ul>", t)
    t = re.sub(r"\\item\s*(?:\[([^\]]*)\])?", lambda m: "<li>" + (m.group(1) or "") + " ", t)
    t = re.sub(r"\\(?:begin|end)\{[^{}]*\}", "", t)
    t = re.sub(r"\\\\(?:\[[^\]]*\])?", "<br>", t)
    t = re.sub(r"\\([%&#_$ ])", r"\1", t)
    t = re.sub(r"\\[a-zA-Z]+\*?", "", t)
    t = re.sub(r"[{}]", "", t).replace("~", " ").replace("``", "“").replace("''", "”")
    t = re.sub(r"\n\s*\n", "<br><br>", t.strip())
    while "\x00" in t:
        t = re.sub(r"\x00(\d+)\x00", lambda m: stash[int(m.group(1))], t)
    return t


def mathjax_macros(paper, used_text):
    """只输出实际用到的宏（包括宏里用到的宏），避免宏包里的怪东西干扰 MathJax。"""
    out = {
        "ensuremath": ["#1", 1], "bm": [r"\boldsymbol{#1}", 1], "mathbbm": [r"\mathbb{#1}", 1],
        "mathds": [r"\mathbb{#1}", 1], "nicefrac": [r"{#1}/{#2}", 2], "xspace": "",
    }
    todo = re.findall(r"\\([a-zA-Z]+)", used_text)
    seen = set()
    while todo:
        name = todo.pop()
        if name in seen or name not in paper.macros:
            continue
        seen.add(name)
        body, n, default = paper.macros[name]
        out[name] = [body, n, default] if default is not None else [body, n] if n else body
        todo += re.findall(r"\\([a-zA-Z]+)", body)
    return out


def render(paper, arxiv_id):
    by_id = {r.id: r for r in paper.results}

    def name(r):
        return r.kind + (" · " + (r.labels[0] if r.labels else plain(r.note)) if r.labels or r.note else " " + r.id[1:])

    def links(ids):
        return " ".join('<a class="chip" href="#%s">%s</a>' % (i, html.escape(name(by_id[i]))) for i in ids)

    cards = []
    for r in paper.results:
        note = f'<span class="note">{to_html(r.note, paper)}</span>' if r.note else ""
        proof = "".join(f"<details><summary>证明</summary><div>{to_html(p, paper)}</div></details>" for p in r.proofs)
        uses = f'<p class="deps">引用了 {links(r.uses)}</p>' if r.uses else ""
        used = f'<p class="deps">被引用于 {links(r.used_by)}</p>' if r.used_by else ""
        cards.append(
            f'<article id="{r.id}" data-kind="{html.escape(r.kind, quote=True)}">'
            f'<header><h2>{html.escape(name(r))}</h2>{note}<small>{html.escape(r.section)}</small></header>'
            f'<div class="body">{to_html(r.body, paper)}</div>{uses}{used}{proof}</article>')

    top = sorted((r for r in paper.results if r.used_by), key=lambda r: -len(r.used_by))[:8]
    key = "".join(f'<li><a href="#{r.id}">{html.escape(name(r))}</a> <small>被 {len(r.used_by)} 处引用</small></li>' for r in top)
    kinds = sorted({r.kind for r in paper.results})
    options = "".join(f"<option>{html.escape(k)}</option>" for k in kinds)
    used_text = "\n".join(r.body + r.note + "".join(r.proofs) for r in paper.results)
    config = json.dumps(mathjax_macros(paper, used_text)).replace("<", "\\u003c")
    values = {
        "TITLE": html.escape(paper.title or arxiv_id), "ID": html.escape(arxiv_id),
        "COUNT": str(len(paper.results)), "EDGES": str(sum(len(r.uses) for r in paper.results)),
        "KEY": f"<h3>被引用最多的结果</h3><ol>{key}</ol>" if key else "",
        "OPTIONS": options, "MACROS": config,
        "CARDS": "\n".join(cards) or "<p>这篇论文里没有找到定理类环境。</p>",
    }
    return re.sub(r"@@([A-Z]+)@@", lambda m: values[m.group(1)], TEMPLATE)


TEMPLATE = r"""<!DOCTYPE html>
<html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>@@TITLE@@</title>
<style>
:root { --bg:#fbfaf7; --card:#fff; --ink:#23262b; --dim:#6b7078; --line:#e2dfd6; --accent:#1f5f8b; }
@media (prefers-color-scheme: dark) {
  :root { --bg:#16181b; --card:#1e2125; --ink:#e4e4e1; --dim:#9a9fa7; --line:#33373d; --accent:#7db8e0; } }
* { box-sizing:border-box; }
body { margin:0; background:var(--bg); color:var(--ink); font:16px/1.65 Georgia,"Songti SC",serif; }
main { max-width:1100px; margin:0 auto; padding:2rem 1.25rem; display:grid; grid-template-columns:250px minmax(0,1fr); gap:2rem; }
h1 { font-size:1.6rem; line-height:1.3; margin:0 0 .3rem; } .top { grid-column:1/-1; }
a { color:var(--accent); } small,.note { color:var(--dim); }
aside { position:sticky; top:1rem; align-self:start; font-size:.9rem; } aside ol { padding-left:1.2rem; overflow-wrap:anywhere; }
input,select { width:100%; font:inherit; padding:.4rem .6rem; margin-bottom:.5rem; color:inherit; background:var(--card); border:1px solid var(--line); border-radius:6px; }
article { background:var(--card); border:1px solid var(--line); border-radius:8px; padding:1rem 1.25rem; margin-bottom:1rem; scroll-margin-top:1rem; }
article:target { border-color:var(--accent); } article[hidden] { display:none; }
article header { display:flex; flex-wrap:wrap; gap:.2rem .7rem; align-items:baseline; } h2 { font-size:1.05rem; margin:0; overflow-wrap:anywhere; }
.body,details div { overflow-x:auto; margin:.6rem 0; } .deps { font-size:.88rem; margin:.3rem 0; color:var(--dim); }
.chip { display:inline-block; border:1px solid var(--line); border-radius:4px; padding:0 .45rem; margin:.1rem; text-decoration:none; }
summary { cursor:pointer; color:var(--dim); } .ref,.cite { font-size:.88em; }
@media (max-width:760px) { main { grid-template-columns:minmax(0,1fr); } aside { position:static; } }
</style>
<script>
MathJax = { loader:{load:['ui/safe','[tex]/mathtools']},
  tex:{ packages:{'[+]':['mathtools']}, tags:'none', inlineMath:[['\\(','\\)']], macros:@@MACROS@@ } };
</script>
<script async src="https://cdn.jsdelivr.net/npm/mathjax@3.2.2/es5/tex-chtml.js"></script>
</head><body><main>
<div class="top"><h1>@@TITLE@@</h1>
<a href="https://arxiv.org/abs/@@ID@@">arXiv:@@ID@@</a> <small>@@COUNT@@ 个结果，@@EDGES@@ 条引用关系</small></div>
<aside><input id="q" type="search" placeholder="搜索" aria-label="搜索">
<select id="k" aria-label="类型"><option value="">全部类型</option>@@OPTIONS@@</select>@@KEY@@</aside>
<section>@@CARDS@@</section>
</main><script>
const q = document.getElementById('q'), k = document.getElementById('k');
const cards = [...document.querySelectorAll('article')].map(el => [el, el.textContent.toLowerCase()]);
function filter() {
  const s = q.value.toLowerCase();
  for (const [el, text] of cards) el.hidden = !(text.includes(s) && (!k.value || el.dataset.kind === k.value));
}
q.oninput = k.onchange = filter;
// 点依赖链接时，目标可能正被过滤掉，先清空筛选
document.addEventListener('click', e => {
  const a = e.target.closest('a[href^="#"]');
  if (a && document.querySelector(a.getAttribute('href'))?.hidden) { q.value = k.value = ''; filter(); }
});
</script></body></html>
"""


def main():
    ap = argparse.ArgumentParser(description="把 arXiv 论文变成定理地图")
    ap.add_argument("paper", help="论文编号或链接，例如 1706.03762")
    ap.add_argument("-o", "--output", type=Path, help="输出的 HTML，默认 <编号>.html")
    ap.add_argument("--open", action="store_true", help="完成后在浏览器打开")
    args = ap.parse_args()
    try:
        arxiv_id = parse_id(args.paper)
        paper = parse_paper(*load_paper(fetch(arxiv_id)))
    except urllib.error.HTTPError as e:
        sys.exit(f"下载失败（HTTP {e.code}），检查一下论文编号")
    except (ValueError, urllib.error.URLError) as e:
        sys.exit(f"出错了：{e}")
    out = args.output or Path(arxiv_id.replace("/", "_") + ".html")
    out.write_text(render(paper, arxiv_id), encoding="utf-8")
    print(f"{paper.title or arxiv_id}\n{len(paper.results)} 个结果，"
          f"{sum(len(r.uses) for r in paper.results)} 条引用关系 -> {out}")
    if args.open:
        webbrowser.open(out.resolve().as_uri())


if __name__ == "__main__":
    main()
