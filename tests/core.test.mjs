// Run from the repository root: node --test
import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { loadPaper, mathjaxMacros, parseId, parsePaper, render, stripComments, toHtml, unpack } from "../extension/core.js";

const PRE = String.raw`
\newtheorem{thm}{Theorem}[section]
\newtheorem{lem}[thm]{Lemma}
\newcommand{\R}{\mathbb{R}}
\newcommand{\norm}[1]{\|#1\|}
\newcommand{\be}{\begin{equation}}
\newcommand{\ee}{\end{equation}}
\usepackage{amsmath,commath}
\DeclarePairedDelimiter{\nrm}{\|}{\|}
\DeclarePairedDelimiterX\inner[2]{\langle}{\rangle}{#1 \delimsize\vert #2}
\def\ddef#1{\expandafter\def\csname c#1\endcsname{\ensuremath{\mathcal{#1}}}}
\newcommand{\1}[1]{\mathbf{1}[#1]}
\title{A \textbf{Test} Paper}
`;
const BODY = String.raw`
\section{Main}
\begin{lem}\label{lem:a} Let $x \in \R$. \be x < 1 \label{eq:x} \ee \end{lem}
\begin{proof} Trivial. \end{proof}
\begin{thm}[Main result]\label{thm:main} We have \emph{$\norm{x} < 1$}. \end{thm}
\begin{thm}\label{thm:other} $\nrm*{\cA} = \inner{a}{b} + \del{\1{x}} + \text{\ensuremath{y}}$ \end{thm}
\begin{proof}[Proof of Theorem \ref{thm:main}] By \eqref{eq:x} and \cref{lem:a,thm:other}. \end{proof}
`;
const paper = parsePaper(PRE, BODY);
const bytes = (text) => new Uint8Array(Buffer.from(text, "latin1"));

/** Build a small tar.gz from {path: text}. */
function tarGz(files) {
  const blocks = [];
  for (const [name, text] of Object.entries(files)) {
    const header = Buffer.alloc(512);
    header.write(name, 0);
    header.write(text.length.toString(8).padStart(11, "0"), 124);
    header.write("0", 156);
    header.write("ustar", 257);
    const data = Buffer.alloc(Math.ceil(text.length / 512) * 512);
    data.write(text);
    blocks.push(header, data);
  }
  return new Uint8Array(gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)])));
}

test("reads paper IDs from URLs", () => {
  assert.equal(parseId("https://arxiv.org/pdf/1706.03762v5"), "1706.03762v5");
  assert.equal(parseId("hep-th/9901001"), "hep-th/9901001");
  assert.equal(parseId("hello"), null);
});

test("finds the title and results", () => {
  assert.equal(paper.title, "A Test Paper");
  assert.deepEqual(paper.results.map((r) => r.kind), ["Lemma", "Theorem", "Theorem"]);
  assert.equal(paper.results[1].note, "Main result");
  assert.equal(paper.results[0].section, "Main");
});

test("gives a proof to the theorem it names", () => {
  assert.deepEqual(paper.results.map((r) => r.proofs.length), [1, 1, 0]);
});

test("links results, including through equations inside them", () => {
  assert.deepEqual(paper.results[1].uses, ["r1", "r3"]);
  assert.deepEqual(paper.results[0].usedBy, ["r2"]);
});

test("uses appendix sections as proofs and merges restated theorems", () => {
  const p = parsePaper(PRE, String.raw`
\begin{thm}[proved in Appendix~\ref{app:a}]\label{a} A \end{thm}
\begin{thm}\label{b} B \end{thm}
\begin{thm}\label{c} C \end{thm}
\section{Details}\label{app:a} Uses \ref{b}.
\section{Proof of Theorem \ref{b}} Easy.
\section{More}
\begin{thm}\label{c} C \end{thm} \begin{proof} Done. \end{proof}`);
  assert.deepEqual(p.results.map((r) => r.proofs.length), [1, 1, 1]);
  assert.deepEqual(p.results[0].uses, ["r2"]);
});

test("supports macros common in theory papers", () => {
  const macros = mathjaxMacros(paper);
  assert.deepEqual(macros.nrm, [String.raw`\left\| #2 \right\|`, 2, ""]);
  assert.deepEqual(macros.inner, [String.raw`\left\langle #2 \middle\vert #3 \right\rangle`, 3, ""]);
  assert.equal(macros.cA, String.raw`\ensuremath{\mathcal{A}}`);
  assert.deepEqual(macros["1"], [String.raw`\mathbf{1}[#1]`, 1]);
  assert.ok("del" in macros);
  assert.ok(paper.results[2].body.includes(String.raw`\nrm{\cA}`));
  assert.ok(toHtml(paper.results[2].body, paper).includes("{y}"));
});

test("escapes HTML from the paper", () => {
  const p = parsePaper(PRE, String.raw`\begin{thm}[<b>x</b>] <script>alert(1)</script> $a<b$ \end{thm}`);
  const { cards } = render(p);
  assert.ok(!cards.includes("<script>") && !cards.includes("<b>"));
  assert.ok(cards.includes("a&lt;b"));
});

test("strips comments but keeps escaped percent signs", () => {
  assert.equal(stripComments("a 5\\% b % c\n% d\ne"), "a 5\\% b \ne");
});

test("unpacks an archive and merges its files", async () => {
  const files = await unpack(tarGz({
    "main.tex": String.raw`\documentclass{article}\begin{document}A \input{sections/one} B\end{document}`,
    "sections/one.tex": "ONE",
    "macros.sty": String.raw`\newcommand{\x}{y}`,
  }));
  const [pre, body] = loadPaper(files);
  assert.equal(body, "A ONE B");
  assert.ok(pre.includes(String.raw`\newcommand{\x}{y}`));
});

test("unpacks a single gzipped file", async () => {
  const files = await unpack(new Uint8Array(gzipSync("hello")));
  assert.equal(files.get("main.tex"), "hello");
});

test("reports papers without LaTeX source", async () => {
  await assert.rejects(unpack(bytes("%PDF-1.5")), /PDF-only/);
  const wrapper = String.raw`\documentclass{article}\begin{document}\includepdf{a.pdf}\end{document}`;
  assert.throws(() => loadPaper(new Map([["w.tex", wrapper]])), /PDF-only/);
  assert.throws(() => loadPaper(new Map([["a.tex", "plain TeX"]])), /No main tex file/);
});
