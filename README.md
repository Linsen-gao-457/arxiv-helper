# arXiv Helper

**A reading aid for theory papers.** Give it an arXiv ID and get a "theorem map": the paper's theorems, lemmas, and definitions, their proofs, and which results cite which.

It is built for papers with formal statements and proofs, such as learning theory, information theory, optimization, statistics, and mathematics. It reads the LaTeX source directly, without AI, so every link traces back to a reference the authors wrote.

![Theorem map of the Neural Tangent Kernel paper](docs/screenshot.png)

*Example: [Neural Tangent Kernel (arXiv:1806.07572)](https://arxiv.org/abs/1806.07572), by Jacot, Gabriel, and Hongler.*

```bash
python3 arxiv_helper.py 1705.07809 --open
```

Pages are saved in the `output` folder next to the script. To delete them all, run this from the same directory:

```bash
rm -rf output
```

The folder is recreated the next time you run the tool. Use `-o` to save a page somewhere else.

It needs only Python 3.9+, with no other dependencies. Sources are cached in `~/.cache/arxiv-helper`. Viewing a page requires an internet connection to load MathJax.

Run the tests:

```bash
python3 -m unittest
```

## Known limitations

- PDF-only papers, with no LaTeX source, are not supported.
- Citations between results come only from commands like `\ref`. Phrases such as "by the lemma above" are missed, and a citation does not mean the result is logically required.
- Results show the author's labels, not the theorem numbers in the PDF.
- Empirical papers without theorem environments (such as Attention Is All You Need) give an empty result.
- Some proofs are missed, for example when an appendix restates a theorem under a different label.

## License

[MIT](LICENSE). This covers the tool's code, not the papers it processes.
