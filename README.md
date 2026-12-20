# arXiv Helper

Give it a paper ID and get a "theorem map": every theorem, its proof, and which results cite which.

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
- Papers without theorem environments (such as Attention Is All You Need) give an empty result.
