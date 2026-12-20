// Turns a paper's LaTeX source into a theorem map: unpack -> flatten -> parse -> render.
// No DOM or browser APIs apart from DecompressionStream, so Node can test it.

import { numberTheorems } from "./numbering.js";
import { group } from "./tex.js";

const MAX_BYTES = 200 * 1024 * 1024;
const ID_RE = /(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?\/\d{7}(?:v\d+)?)/;
const REF_RE = /\\(?:[cC]ref|autoref|eqref|ref|thref|hyperref)\*?\s*(?:\{([^{}]+)\}|\[([^\]]+)\])/g;
const LABEL_RE = /\\label\s*\{([^{}]+)\}/g;
const PAIRED = /\\DeclarePairedDelimiter(X?)\s*\{?\s*\\([a-zA-Z]+)\s*\}?/g;
const MATH_ENVS = ["equation", "align", "gather", "multline", "eqnarray", "alignat", "flalign", "displaymath", "math"];
const DEFAULT_THEOREMS = {
  theorem: "Theorem", thm: "Theorem", lemma: "Lemma", lem: "Lemma",
  proposition: "Proposition", prop: "Proposition", corollary: "Corollary", cor: "Corollary",
  definition: "Definition", defn: "Definition", assumption: "Assumption",
  remark: "Remark", conjecture: "Conjecture", claim: "Claim",
};

export function parseId(text) {
  return ID_RE.exec(text || "")?.[1] ?? null;
}

// ---------- 1. Unpack ----------

const isPdf = (b) => b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46;
const isGzip = (b) => b[0] === 0x1f && b[1] === 0x8b;
const PDF_ONLY = "This paper is PDF-only; no LaTeX source is available.";

async function gunzip(bytes) {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_BYTES) {
      await reader.cancel();
      throw new Error("The unpacked source is too large.");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) { out.set(c, pos); pos += c.length; }
  return out;
}

function decode(bytes) {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return new TextDecoder("latin1").decode(bytes);
  }
}

function untar(bytes) {
  const files = new Map();
  const field = (off, len) => {
    const raw = bytes.subarray(off, off + len);
    const end = raw.indexOf(0);
    return decode(end < 0 ? raw : raw.subarray(0, end));
  };
  let longName = null;
  for (let pos = 0; pos + 512 <= bytes.length && bytes[pos] !== 0;) {
    const size = parseInt(field(pos + 124, 12).trim() || "0", 8);
    if (!Number.isFinite(size)) break;
    const type = String.fromCharCode(bytes[pos + 156]);
    const prefix = field(pos + 257, 5) === "ustar" ? field(pos + 345, 155) : "";
    const data = bytes.subarray(pos + 512, pos + 512 + size);
    if (type === "L") {
      longName = decode(data).replace(/\0.*$/s, "");
    } else if (type === "x") {
      longName = /\d+ path=(.*)\n/.exec(decode(data))?.[1] ?? null;
    } else if (type !== "g") {
      const name = longName ?? (prefix ? prefix + "/" : "") + field(pos, 100);
      if (type === "0" || type === "\0") files.set(normalize(name), data);
      longName = null;
    }
    pos += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

function normalize(path) {
  const out = [];
  for (const part of path.split("/")) {
    if (part === "..") out.pop();
    else if (part && part !== ".") out.push(part);
  }
  return out.join("/");
}

/** arXiv may return a tar.gz, a single gzipped tex, or a PDF. Returns Map(path -> text). */
export async function unpack(bytes) {
  if (isGzip(bytes)) bytes = await gunzip(bytes);
  if (isPdf(bytes)) throw new Error(PDF_ONLY);
  const isTar = decode(bytes.subarray(257, 262)) === "ustar";
  const raw = isTar ? untar(bytes) : new Map([["main.tex", bytes]]);
  const files = new Map();
  for (const [name, data] of raw) {
    if (/\.(tex|sty|ltx|bbl|tikz|txt|def)$/i.test(name)) {
      files.set(name, stripComments(decode(data).replaceAll("\r\n", "\n")));
    }
  }
  return files;
}

// ---------- 2. Flatten ----------

export function stripComments(text) {
  return text
    .replace(/^[ \t]*%.*\n?/gm, "") // drop the newline too, so no extra paragraph appears
    .replace(/(?<!\\)((?:\\\\)*)%.*/g, "$1")
    .replace(/\\begin\{comment\}.*?\\end\{comment\}/gs, "");
}

/** Truth values of the paper's own switches: \newif\ifdraft is false until \drafttrue. */
function parseSwitches(text) {
  const out = new Map([["iffalse", false], ["iftrue", true]]);
  for (const m of text.matchAll(/\\newif\s*\\(if([a-zA-Z@]+))/g)) {
    const last = [...text.matchAll(new RegExp(`\\\\${m[2]}(true|false)(?![a-zA-Z@])`, "g"))].at(-1);
    out.set(m[1], last?.[1] === "true");
  }
  return out;
}

/** Remove text that LaTeX skips, such as \iffalse ... \fi. Keeps both branches of tests we can't decide. */
export function dropSkipped(text, pre = "") {
  const switches = parseSwitches(pre + "\n" + text);
  const names = [...switches.keys(), "if", "ifx", "ifnum", "ifdim", "ifodd", "ifcase", "ifcat", "ifmmode", "ifvmode",
    "ifhmode", "ifinner", "ifvoid", "ifhbox", "ifvbox", "ifeof", "ifdefined", "ifcsname"];
  const tokens = new RegExp(`(?<!\\\\newif\\s*)\\\\(?:(${names.join("|")})|(else)|(fi))(?![a-zA-Z@])`, "g");
  const stack = []; // true: keep, false: skip, null: can't decide
  let out = "", from = 0;
  for (const m of text.matchAll(tokens)) {
    const keep = !stack.includes(false);
    if (keep) out += text.slice(from, m.index);
    let visible = keep; // undecided tests stay in the text
    if (m[1]) {
      const zero = m[1] === "if" && /^\s*(?:\{0\}|0)/.test(text.slice(endOf(m), endOf(m) + 10));
      stack.push(zero ? false : switches.get(m[1]) ?? null);
      visible &&= stack.at(-1) === null;
    } else if (stack.length) {
      const top = m[2] ? stack.at(-1) : stack.pop();
      if (m[2] && top !== null) stack[stack.length - 1] = !top;
      visible &&= top === null;
    }
    if (visible) out += m[0];
    from = endOf(m);
  }
  return stack.includes(false) ? text : out + text.slice(from); // unbalanced, so leave it alone
}

function flatten(path, files, depth = 0) {
  const text = files.get(path);
  if (depth > 10) return text;
  const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  return text.replace(/\\(?:input|include|subfile)\s*\{([^{}]+)\}/g, (_, arg) => {
    const name = arg.trim().replace(/^"+|"+$/g, "");
    for (const base of ["", dir]) {
      for (const suffix of ["", ".tex"]) {
        const cand = normalize(`${base}/${name}${suffix}`);
        if (files.has(cand)) return flatten(cand, files, depth + 1);
      }
    }
    return "";
  });
}

const byPath = (a, b) => {
  const x = a.split("/"), y = b.split("/");
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return x.length - y.length;
};

/** Return [preamble plus local packages, body]. With several main files, use the longest once flattened. */
export function loadPaper(files) {
  const names = [...files.keys()].sort(byPath);
  let full = null;
  for (const n of names) {
    if (!n.endsWith(".tex") || !/\\document(?:class|style)\b/.test(files.get(n))) continue;
    const text = flatten(n, files);
    if (full === null || text.length > full.length) full = text;
  }
  if (full === null) throw new Error("No main tex file found.");
  const at = full.indexOf("\\begin{document}");
  const pre = at < 0 ? full : full.slice(0, at);
  const body = at < 0 ? full : full.slice(at + "\\begin{document}".length);
  if (body.length < 2000 && body.includes("\\includepdf")) throw new Error(PDF_ONLY); // a wrapper around a PDF
  const styles = names.filter((n) => n.endsWith(".sty")).map((n) => files.get(n)).join("\n");
  return [styles + "\n" + pre, body.split("\\end{document}")[0]];
}

// ---------- 3. Parse ----------

const command = (name) => new RegExp(`\\\\${name}(?![a-zA-Z])`, "g");
const labelsIn = (text) => [...text.matchAll(LABEL_RE)].map((m) => m[1]);
const endOf = (m) => m.index + m[0].length;

// The commath package, popular in theory papers. Each takes an optional size, which we ignore.
const COMMATH = [["del", "(", ")"], ["sbr", "[", "]"], ["cbr", "\\{", "\\}"], ["envert", "|", "|"],
  ["abs", "|", "|"], ["enVert", "\\|", "\\|"], ["norm", "\\|", "\\|"]];

/** Return Map(name -> [definition, argument count, default for the first argument]). */
function parseMacros(text) {
  const out = new Map();
  if (/\\usepackage[^{}]*\{[^{}]*\bcommath\b/.test(text)) {
    for (const [name, l, r] of COMMATH) out.set(name, [`\\left${l} #2 \\right${r}`, 2, ""]);
    out.set("dif", ["\\mathrm{d}", 0, null]);
  }
  // Loops that define a letter at a time, e.g. \cA, \cB, ... as calligraphic letters
  for (const m of text.matchAll(/\\csname\s*([a-zA-Z]*)#1([a-zA-Z]*)\\endcsname\s*(?=\{)/g)) {
    const [body] = group(text, endOf(m));
    if (body === null || !(m[1] + m[2])) continue;
    for (const c of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") out.set(m[1] + c + m[2], [body.replaceAll("#1", c), 0, null]);
  }
  // \DeclarePairedDelimiter{\norm}{\|}{\|}: the optional argument is a size, which we ignore
  for (const m of text.matchAll(PAIRED)) {
    let nargs, left, right, i;
    [nargs, i] = group(text, endOf(m), "[]");
    [left, i] = group(text, i);
    [right, i] = group(text, i);
    if (left === null || right === null) continue;
    let count = 1, inner = "#2";
    if (m[1] === "X") {
      count = nargs && /^\d+$/.test(nargs.trim()) ? Number(nargs) : 1;
      inner = (group(text, i)[0] ?? "").replace(/#(\d)/g, (_, d) => `#${Number(d) + 1}`)
        .replaceAll("\\delimsize", "\\middle");
    }
    out.set(m[2], [`\\left${left} ${inner} \\right${right}`, count + 1, ""]);
  }
  for (const m of text.matchAll(/\\(?:re|provide)?newcommand\*?|\\providecommand\*?|\\DeclareRobustCommand\*?/g)) {
    let [name, i] = group(text, endOf(m));
    if (name === null) {
      const n = /^\s*(\\(?:[a-zA-Z]+|\d))/.exec(text.slice(endOf(m), endOf(m) + 200));
      if (!n) continue;
      name = n[1];
      i = endOf(m) + n[0].length;
    }
    let nargs, dflt = null;
    [nargs, i] = group(text, i, "[]");
    if (nargs) [dflt, i] = group(text, i, "[]");
    const [body] = group(text, i);
    if (body !== null && /^\s*\\(?:[a-zA-Z]+|\d)\s*$/.test(name)) {
      const count = nargs && /^\d+$/.test(nargs.trim()) ? Number(nargs) : 0;
      out.set(name.trim().slice(1), [body, count, dflt]);
    }
  }
  for (const m of text.matchAll(/\\def\s*\\([a-zA-Z]+|\d)((?:#\d)*)\s*(?=\{)/g)) {
    const [body] = group(text, endOf(m));
    if (body !== null) out.set(m[1], [body, m[2].split("#").length - 1, null]);
  }
  for (const m of text.matchAll(/\\DeclareMathOperator(\*?)\s*\{?\s*\\([a-zA-Z]+)\s*\}?/g)) {
    const [body] = group(text, endOf(m));
    if (body !== null) out.set(m[2], [`\\operatorname${m[1]}{${body}}`, 0, null]);
  }
  // MathJax can't handle macros that refer to themselves or use TeX internals
  for (const [k, [body]] of out) {
    if (command(k).test(body) || body.includes("@") || body.includes("\\csname")) out.delete(k);
  }
  return out;
}

const capitalize = (s) => s[0].toUpperCase() + s.slice(1).toLowerCase();

function parseTheoremEnvs(text, macros) {
  const envs = new Map(Object.entries(DEFAULT_THEOREMS));
  // LyX writes titles as macros, e.g. \newtheorem{thm}{\protect\theoremname}
  const expand = (title) => title.replace(/\\([a-zA-Z]+)/g, (m, name) => macros.get(name)?.[1] === 0 ? ` ${macros.get(name)[0]}` : m);
  for (const m of text.matchAll(/\\newtheorem\*?/g)) {
    let [name, i] = group(text, endOf(m));
    [, i] = group(text, i, "[]");
    const [title] = group(text, i);
    if (name && title) envs.set(name.trim(), plain(expand(title)) || capitalize(name.trim()));
  }
  for (const m of text.matchAll(/\\declaretheorem\s*/g)) {
    const [opts, i] = group(text, endOf(m), "[]");
    const name = group(text, i)[0]?.trim();
    if (!name) continue;
    const t = /(?:name|title)\s*=\s*\{?([^,{}\]]+)/.exec(opts ?? "");
    envs.set(name, t ? t[1].trim() : capitalize(name));
  }
  return envs;
}

/** Find all given environments as [start, end, name, content], in order. Handles nesting. */
function findEnvs(text, names) {
  const alt = [...names].sort((a, b) => b.length - a.length)
    .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const stack = [], out = [];
  for (const m of text.matchAll(new RegExp(`\\\\(begin|end)\\s*\\{(${alt})(\\*?)\\}`, "g"))) {
    if (m[1] === "begin") {
      stack.push([m[2], m.index, endOf(m)]);
      continue;
    }
    while (stack.length) { // discard unclosed inner environments
      const [name, start, inner] = stack.pop();
      if (name === m[2]) {
        out.push([start, endOf(m), name, text.slice(inner, m.index)]);
        break;
      }
    }
  }
  return out.sort((a, b) => a[0] - b[0]);
}

const splitKeys = (m1, m2) => (m1 || m2).split(",").map((k) => k.trim());

function refsIn(text) {
  return [...new Set([...text.matchAll(REF_RE)].flatMap((m) => splitKeys(m[1], m[2])))];
}

/** Remove \hide{...} when the paper defines \hide to print nothing. */
function dropHidden(body, macros) {
  for (const [name, [definition, n, dflt]] of macros) {
    if (!n || dflt !== null || definition.trim()) continue;
    let out = "", from = 0;
    for (const m of body.matchAll(command(name))) {
      if (m.index < from) continue;
      let i = endOf(m), arg;
      for (let k = 0; k < n; k++) {
        [arg, i] = group(body, i);
        if (arg === null) break;
      }
      if (arg === null) continue;
      out += body.slice(from, m.index);
      from = i;
    }
    body = out + body.slice(from);
  }
  return body;
}

export function parsePaper(pre, body) {
  body = dropSkipped(body, pre);
  const macros = parseMacros(pre + "\n" + body);
  body = dropHidden(body, macros);
  // Some authors write \be ... \ee for \begin{equation}; expand these first so we can find them
  for (const [name, [text, n]] of macros) {
    if (n === 0 && /^\s*\\(begin|end)\s*\{[^{}]+\}\s*$/.test(text)) body = body.replace(command(name), () => text);
  }
  for (const m of pre.matchAll(PAIRED)) { // \norm*{x} only asks for automatic sizing, which we always use
    body = body.replaceAll(`\\${m[2]}*`, () => `\\${m[2]}`);
  }
  const src = pre + "\n" + body;

  let title = "";
  const tm = /\\(?:icml)?title\s*(?=[[{])/.exec(src);
  if (tm) title = plain(group(src, group(src, endOf(tm), "[]")[1])[0] ?? "");

  const heads = []; // {start, level, end, head, title}
  for (const m of body.matchAll(/\\((?:sub)*)section\*?\s*(?=[[{])/g)) {
    const [head, end] = group(body, group(body, endOf(m), "[]")[1]);
    heads.push({ start: m.index, level: m[1].length, end, head: head ?? "", title: plain(head ?? "") });
  }

  const kinds = parseTheoremEnvs(src, macros);
  kinds.delete("proof");
  const envs = new Set([...kinds.keys(), "restatable"]);
  const numbers = numberTheorems(pre, body, envs, macros);
  const results = [], owner = new Map(), spans = [];
  for (const [start, end, env, inner] of findEnvs(body, envs)) {
    let name = env;
    let [note, i] = group(inner, 0, "[]");
    if (env === "restatable") {
      [name, i] = group(inner, i);
      [, i] = group(inner, i);
    }
    const labels = labelsIn(inner);
    if (labels.length && owner.has(labels[0])) { // restated in the appendix: merge into the first occurrence
      spans.push([end, owner.get(labels[0])]);
      continue;
    }
    const r = {
      id: `r${results.length + 1}`, kind: kinds.get(name) ?? (name || "Theorem"), note: note ?? "",
      body: inner.slice(i).trim(), section: heads.findLast((h) => h.start < start)?.title ?? "",
      number: numbers.get(start) ?? null, labels, label: null, proofs: [], uses: [], usedBy: [],
    };
    results.push(r);
    spans.push([end, r.id]);
    for (const l of labels) owner.set(l, r.id);
  }
  const byId = new Map(results.map((r) => [r.id, r]));

  for (const [start, , , inner] of findEnvs(body, ["proof"])) {
    const [note, i] = group(inner, 0, "[]");
    // "Proof of Theorem \ref{x}" belongs to x; otherwise use the closest preceding result
    let target = owner.get(refsIn(note ?? "").find((k) => owner.has(k)));
    if (!target && !/\bof\b/.test(note ?? "")) target = spans.findLast(([e]) => e <= start)?.[1];
    if (target) byId.get(target).proofs.push(inner.slice(i).trim());
  }

  // Without a proof environment, look for a section titled "Proof of Theorem \ref{x}",
  // or the section named by a result's own note, "proved in Appendix \ref{y}"
  heads.forEach((h, n) => {
    const next = heads.slice(n + 1).find((o) => o.level <= h.level);
    const text = body.slice(h.end, next ? next.start : body.length);
    const keys = new Set(labelsIn(h.head));
    const lab = /^\s*\\label\s*\{([^{}]+)\}/.exec(text);
    if (lab) keys.add(lab[1]);
    const named = /\bproofs?\b/i.test(h.head) ? refsIn(h.head).map((k) => owner.get(k)) : [];
    for (const r of results) {
      const noted = /\b(?:proof|prove[dn]?)\b/i.test(r.note) && refsIn(r.note).some((k) => keys.has(k));
      if (!r.proofs.length && (named.includes(r.id) || noted)) r.proofs.push(text.trim());
    }
  });

  for (const r of results) {
    for (const key of refsIn([r.body, ...r.proofs].join("\n"))) {
      const dep = owner.get(key);
      if (dep && dep !== r.id && !r.uses.includes(dep)) {
        r.uses.push(dep);
        byId.get(dep).usedBy.push(r.id);
      }
    }
  }

  const equations = new Map();
  for (const [, , , inner] of findEnvs(body, MATH_ENVS)) for (const l of labelsIn(inner)) equations.set(l, inner);
  for (const r of results) { // its own label, not that of an equation or list item inside it
    const beforeList = r.body.split("\\item")[0];
    const afterList = r.body.split(/\\end\s*\{[^{}]*(?:enum|item|list)[^{}]*\}/).slice(1).at(-1) ?? "";
    r.label = labelsIn(beforeList + afterList).find((l) => !equations.has(l)) ?? null;
  }
  return { title, results, equations, owner, macros };
}

// ---------- 4. Render ----------

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#x27;" };
export const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => ESC[c]);

/** For short text such as titles: strip commands and keep the words. */
function plain(tex) {
  return tex
    .replace(/\\(?:thanks|footnote|label)\s*\{[^{}]*\}/g, "")
    .replace(/\\\\(?:\[[^\]]*\])?/g, " ")
    .replace(/\\[a-zA-Z]+\*?/g, " ")
    .replace(/[{}$]/g, "").replaceAll("~", " ").split(/\s+/).filter(Boolean).join(" ");
}

const MATH_RE = new RegExp(
  String.raw`\$\$.+?\$\$|(?<!\\)\$.+?(?<!\\)\$|\\\(.+?\\\)|(?<!\\)\\\[.+?\\\]` +
  String.raw`|\\begin\{(${MATH_ENVS.join("|")})(\*?)\}.*?\\end\{\1\2\}`, "gs");

/** MathJax can't switch back to math inside \text{\ensuremath{x}}, so replace it with {x}. */
function unwrapEnsuremath(tex) {
  for (;;) {
    const m = /\\(?:text|mbox)\s*(?=\{\s*\\ensuremath\s*\{)/.exec(tex);
    if (!m) return tex;
    const [inner, end] = group(tex, endOf(m));
    if (inner === null) return tex;
    const [body, rest] = group(inner, inner.indexOf("\\ensuremath") + "\\ensuremath".length);
    if (body === null) return tex;
    const tail = inner.slice(rest).trim() ? `\\text{${inner.slice(rest)}}` : "";
    tex = tex.slice(0, m.index) + `{${body}}` + tail + tex.slice(end);
  }
}

/** The number LaTeX prints for a \ref to a result, or null. \cref and similar also print the kind. */
function refNumber(command, key, paper) {
  const r = paper.owner.has(key) && paper.results.find((x) => x.id === paper.owner.get(key));
  if (!r || !r.number || r.label !== key) return null;
  return /^\\(?:[cC]ref|autoref|thref)/.test(command) ? `${r.kind} ${r.number}` : r.number;
}

function cleanMath(tex, paper) {
  // \rm rather than \text, because references also appear inside \text{...}, which can't be nested
  tex = unwrapEnsuremath(tex).replace(LABEL_RE, "")
    .replace(REF_RE, (m, a, b) => `{\\rm ${splitKeys(a, b).map((key) =>
      refNumber(m, key, paper) ?? `(${key.replaceAll("_", "\\_")})`).join(", ")}}`);
  if (tex.startsWith("$$")) return `\\[${tex.slice(2, -2)}\\]`;
  if (tex.startsWith("$")) return `\\(${tex.slice(1, -1)}\\)`;
  return tex;
}

/** Convert a statement or proof to HTML. Math goes to MathJax; only common text commands are handled. */
export function toHtml(tex, paper) {
  const stash = [];
  const keep = (s) => `\0${stash.push(s) - 1}\0`;
  let t = tex.replace(MATH_RE, (m) => keep(escapeHtml(cleanMath(m, paper))));
  for (const [name, [body, n]] of paper.macros) { // zero-argument macros in text, e.g. \method
    if (n !== 0 || !t.includes("\\" + name)) continue;
    const em = /^\s*\\ensuremath\s*\{(.*)\}\s*$/s.exec(body);
    const value = em ? keep(escapeHtml(`\\(${em[1]}\\)`)) : plain(body);
    t = t.replace(command(name), () => value);
  }
  t = t.replace(LABEL_RE, "").replace(REF_RE, (m, a, b) => keep(splitKeys(a, b).map((key) =>
    paper.owner.has(key)
      ? `<a class="ref" href="#${paper.owner.get(key)}">${escapeHtml(refNumber(m, key, paper) ?? key)}</a>`
      : `<span class="ref" title="${escapeHtml((paper.equations.get(key) ?? "").trim())}">${escapeHtml(key)}</span>`,
  ).join(", ")));
  t = t.replace(/\\[cC]ite[a-zA-Z]*\*?\s*(?:\[[^\]]*\]\s*)*\{([^{}]*)\}/g,
    (_, k) => keep(`<span class="cite">[${escapeHtml(k)}]</span>`));
  t = t.replace(/[&<>]/g, (c) => ESC[c]);
  for (let i = 0; i < 3; i++) { // handle a few levels of nesting
    t = t.replace(/\\(?:emph|textit)\s*\{([^{}]*)\}/g, "<em>$1</em>")
      .replace(/\\(?:textbf|paragraph)\s*\{([^{}]*)\}/g, "<strong>$1</strong>");
  }
  t = t.replace(/\\begin\{(?:itemize|enumerate)\}(?:\[[^\]]*\])?/g, "<ul>")
    .replace(/\\end\{(?:itemize|enumerate)\}/g, "</ul>")
    .replace(/\\item\s*(?:\[([^\]]*)\])?/g, (_, a) => `<li>${a ?? ""} `)
    .replace(/\\(?:begin|end)\{[^{}]*\}/g, "")
    .replace(/\\\\(?:\[[^\]]*\])?/g, "<br>")
    .replace(/\\([%&#_$ ])/g, "$1")
    .replace(/\\[a-zA-Z]+\*?/g, "")
    .replace(/[{}]/g, "").replaceAll("~", " ").replaceAll("``", "“").replaceAll("''", "”")
    .trim().replace(/\n\s*\n/g, "<br><br>");
  while (t.includes("\0")) t = t.replace(/\0(\d+)\0/g, (_, i) => stash[Number(i)]);
  return t;
}

/** Emit only macros in use (directly or via other macros), so odd package code can't break MathJax. */
export function mathjaxMacros(paper) {
  const out = {
    ensuremath: ["#1", 1], bm: ["\\boldsymbol{#1}", 1], mathbbm: ["\\mathbb{#1}", 1],
    mathds: ["\\mathbb{#1}", 1], nicefrac: ["{#1}/{#2}", 2], xspace: "", qedhere: "",
  };
  const names = (s) => [...s.matchAll(/\\([a-zA-Z]+|\d)/g)].map((m) => m[1]);
  const todo = names(paper.results.map((r) => r.body + r.note + r.proofs.join("")).join("\n"));
  const seen = new Set();
  while (todo.length) {
    const name = todo.pop();
    if (seen.has(name) || !paper.macros.has(name)) continue;
    seen.add(name);
    const [body, n, dflt] = paper.macros.get(name);
    out[name] = dflt !== null ? [body, n, dflt] : n ? [body, n] : body;
    for (const x of names(body)) todo.push(x);
  }
  return out;
}

/** Return the HTML for the sidebar list and the cards, plus the filter options. */
export function render(paper) {
  const byId = new Map(paper.results.map((r) => [r.id, r]));
  const name = (r) => {
    if (r.number) return `${r.kind} ${r.number}`;
    const hint = r.label ?? plain(r.note);
    return hint ? `${r.kind} · ${hint}` : r.kind;
  };
  const links = (ids) => ids.map((i) => `<a class="chip" href="#${i}">${escapeHtml(name(byId.get(i)))}</a>`).join(" ");
  const cards = paper.results.map((r) => {
    const note = r.note ? `<span class="note">${toHtml(r.note, paper)}</span>` : "";
    const label = r.number && r.label ? `<code>${escapeHtml(r.label)}</code>` : "";
    const proof = r.proofs.map((p) => `<details><summary>Proof</summary><div>${toHtml(p, paper)}</div></details>`).join("");
    const uses = r.uses.length ? `<p class="deps">Cites ${links(r.uses)}</p>` : "";
    const used = r.usedBy.length ? `<p class="deps">Cited by ${links(r.usedBy)}</p>` : "";
    return `<article id="${r.id}" data-kind="${escapeHtml(r.kind)}">` +
      `<header><h2>${escapeHtml(name(r))}</h2>${note}${label}<small>${escapeHtml(r.section)}</small></header>` +
      `<div class="body">${toHtml(r.body, paper)}</div>${uses}${used}${proof}</article>`;
  });
  const top = paper.results.filter((r) => r.usedBy.length)
    .sort((a, b) => b.usedBy.length - a.usedBy.length).slice(0, 8)
    .map((r) => `<li><a href="#${r.id}">${escapeHtml(name(r))}</a> <small>cited by ${r.usedBy.length}</small></li>`);
  return {
    cards: cards.join("\n"), top: top.join(""),
    kinds: [...new Set(paper.results.map((r) => r.kind))].sort(),
    edges: paper.results.reduce((n, r) => n + r.uses.length, 0),
  };
}
