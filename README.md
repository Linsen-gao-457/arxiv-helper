![Python](https://img.shields.io/badge/Python-3.9%2B-3776AB?logo=python&logoColor=white) ![JavaScript](https://img.shields.io/badge/JavaScript-F7DF1E?logo=javascript&logoColor=black) ![HTML5](https://img.shields.io/badge/HTML5-E34F26?logo=html5&logoColor=white) ![CSS](https://img.shields.io/badge/CSS-663399?logo=css&logoColor=white) ![Chrome Extension](https://img.shields.io/badge/Chrome_Extension-4285F4?logo=googlechrome&logoColor=white) ![LaTeX](https://img.shields.io/badge/LaTeX-008080?logo=latex&logoColor=white)

# arXiv Helper

**A reading aid for theory papers.** Give it an arXiv ID and get a "theorem map": the paper's theorems, lemmas, and definitions, their proofs, and which results cite which.

It is built for papers with formal statements and proofs, such as learning theory, information theory, optimization, statistics, and mathematics. It reads the LaTeX source directly, without AI, so every link traces back to a reference the authors wrote.

![Theorem map of the Neural Tangent Kernel paper](docs/screenshot.png)

*Example: [Neural Tangent Kernel (arXiv:1806.07572)](https://arxiv.org/abs/1806.07572), by Jacot, Gabriel, and Hongler.*

## Chrome extension

The extension adds a **Theorem map** link to arXiv abstract pages, under "TeX Source". No terminal, server, or API key is needed.

![The Theorem map link on an arXiv abstract page, below TeX Source](docs/button.png)

1. Download this repository and open `chrome://extensions`.
2. Turn on **Developer mode**, click **Load unpacked**, and select the `extension` folder.
3. Open a theory paper, such as [arXiv:1806.07572](https://arxiv.org/abs/1806.07572), and click **Theorem map**.

On arXiv PDF pages, click the toolbar icon instead. The extension runs entirely in your browser and contacts only arXiv.

## Command line

```bash
python3 arxiv_helper.py 1705.07809 --open
```

Everything the tool saves goes in the `output` folder next to the script: pages at the top level, and downloaded LaTeX sources in `output/sources`. To delete it all, run this from the same directory:

```bash
rm -rf output
```

The folder is recreated the next time you run the tool. To keep the pages and delete only the downloads, remove `output/sources` instead. Use `-o` to save a page somewhere else.

The command line needs only Python 3.9+, with no other dependencies. Viewing a generated page requires an internet connection to load MathJax.

## How it works

The command line and the extension run the same four steps. They differ in how they start and where the page ends up.

```mermaid
flowchart TD
    CLI["Command line"] --> ID(["arXiv ID"])
    EXT["Chrome extension"] --> ID
    ID --> S1["1. Download<br/>fetch and unpack the LaTeX source"]
    S1 --> S2["2. Flatten<br/>strip comments, merge files into one"]
    S2 --> S3["3. Parse<br/>find results, match proofs, link references"]
    S3 --> S4["4. Render<br/>build the HTML and MathJax macros"]
    S4 --> OUT1["HTML file in output/"]
    S4 --> OUT2["New browser tab"]
```

| Step | Python (`arxiv_helper.py`) | JavaScript (`extension/`) |
| --- | --- | --- |
| 1. Download | `fetch`, `unpack` | `download` in `viewer.js`, `unpack` in `core.js` |
| 2. Flatten | `load_paper`, `flatten` | `loadPaper`, `flatten` in `core.js` |
| 3. Parse | `parse_paper` | `parsePaper` in `core.js` |
| 4. Render | `render`, `to_html` | `render`, `toHtml` in `core.js` |

## Development

There is nothing to install or build. You need Python 3.9+, plus Chrome to work on the extension and Node.js to test it against the Python version.

### Change how papers are parsed

`extension/core.js` is a JavaScript port of the Python parser, so a rule changed in one must be changed in the other.

1. In `test_arxiv_helper.py`, add a small LaTeX example to `PRE` (preamble) or `BODY`, and a test for it.
2. Change the rule in `arxiv_helper.py`.
3. Make the same change in `extension/core.js`.
4. Run the tests, then try a real paper with `python3 arxiv_helper.py 1806.07572 --open`.

Downloaded sources are reused, but papers are parsed again on every run, so your changes apply to papers you have already downloaded.

### Change the extension

Load it as described in [Chrome extension](#chrome-extension). After an edit, click the reload icon on its card in `chrome://extensions`, then refresh the arXiv page.

- `content.js` adds the link to arXiv pages.
- `background.js` opens the theorem map in a new tab.
- `viewer.html`, `viewer.css`, and `viewer.js` are the theorem map page. The command line has its own version of this page, in `TEMPLATE` in `arxiv_helper.py`.

### Run the tests

```bash
python3 -m unittest
```

If Node.js is installed, the tests also check that the Python and JavaScript versions give the same output for the example in `PRE` and `BODY`. Otherwise that check is skipped.

## Known limitations

- PDF-only papers, with no LaTeX source, are not supported.
- Citations between results come only from commands like `\ref`. Phrases such as "by the lemma above" are missed, and a citation does not mean the result is logically required.
- Results show the author's labels, not the theorem numbers in the PDF.
- Empirical papers without theorem environments (such as Attention Is All You Need) give an empty result.
- Some proofs are missed, for example when an appendix restates a theorem under a different label.

## License

The extension bundles [MathJax](https://www.mathjax.org) 3.2.2, under the [Apache 2.0 license](extension/vendor/MATHJAX-LICENSE).

[MIT](LICENSE). This covers the tool's code, not the papers it processes.
