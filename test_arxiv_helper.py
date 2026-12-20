"""Run from this directory: python3 -m unittest"""
import io
import tarfile
import tempfile
import unittest
from pathlib import Path

import arxiv_helper as ah

PRE = r"""
\newtheorem{thm}{Theorem}[section]
\newtheorem{lem}[thm]{Lemma}
\newcommand{\R}{\mathbb{R}}
\newcommand{\norm}[1]{\|#1\|}
\newcommand{\be}{\begin{equation}}
\newcommand{\ee}{\end{equation}}
\title{A \textbf{Test} Paper}
"""
BODY = r"""
\section{Main}
\begin{lem}\label{lem:a} Let $x \in \R$. \be x < 1 \label{eq:x} \ee \end{lem}
\begin{proof} Trivial. \end{proof}
\begin{thm}[Main result]\label{thm:main} We have \emph{$\norm{x} < 1$}. \end{thm}
\begin{thm}\label{thm:other} Other. \end{thm}
\begin{proof}[Proof of Theorem \ref{thm:main}] By \eqref{eq:x} and \cref{lem:a,thm:other}. \end{proof}
"""


class Tests(unittest.TestCase):
    def setUp(self):
        self.p = ah.parse_paper(PRE, BODY)

    def test_parse_id(self):
        self.assertEqual(ah.parse_id("https://arxiv.org/pdf/1706.03762v5"), "1706.03762v5")
        self.assertEqual(ah.parse_id("hep-th/9901001"), "hep-th/9901001")
        with self.assertRaises(ValueError):
            ah.parse_id("hello")

    def test_structure(self):
        self.assertEqual(self.p.title, "A Test Paper")
        self.assertEqual([r.kind for r in self.p.results], ["Lemma", "Theorem", "Theorem"])
        self.assertEqual(self.p.results[1].note, "Main result")

    def test_proof_goes_to_named_theorem(self):
        self.assertEqual([len(r.proofs) for r in self.p.results], [1, 1, 0])

    def test_dependencies_include_equations_inside_results(self):
        self.assertEqual(self.p.results[1].uses, ["r1", "r3"])
        self.assertEqual(self.p.results[0].used_by, ["r2"])

    def test_appendix_section_as_proof_and_restatement(self):
        p = ah.parse_paper(PRE, r"""
\begin{thm}[proved in Appendix~\ref{app:a}]\label{a} A \end{thm}
\begin{thm}\label{b} B \end{thm}
\begin{thm}\label{c} C \end{thm}
\section{Details}\label{app:a} Uses \ref{b}.
\section{Proof of Theorem \ref{b}} Easy.
\section{More}
\begin{thm}\label{c} C \end{thm} \begin{proof} Done. \end{proof}""")
        self.assertEqual(len(p.results), 3)
        self.assertEqual([len(r.proofs) for r in p.results], [1, 1, 1])
        self.assertEqual(p.results[0].uses, ["r2"])

    def test_html_is_escaped(self):
        p = ah.parse_paper(PRE, r"\begin{thm} <script>alert(1)</script> $a<b$ \end{thm}")
        out = ah.to_html(p.results[0].body, p)
        self.assertNotIn("<script>", out)
        self.assertIn("a&lt;b", out)

    def test_comments(self):
        self.assertEqual(ah.strip_comments("a 5\\% b % c\n% d\ne"), "a 5\\% b \ne")

    def test_unpack_rejects_path_traversal(self):
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w:gz") as t:
            for name in ("../evil.tex", "ok.tex"):
                info = tarfile.TarInfo(name)
                info.size = 1
                t.addfile(info, io.BytesIO(b"x"))
        with tempfile.TemporaryDirectory() as d:
            dest = Path(d) / "paper"
            ah.unpack(buf.getvalue(), dest)
            self.assertTrue((dest / "ok.tex").exists())
            self.assertFalse((Path(d) / "evil.tex").exists())


if __name__ == "__main__":
    unittest.main()
