![JavaScript](https://img.shields.io/badge/JavaScript-F7DF1E?logo=javascript&logoColor=black) ![HTML5](https://img.shields.io/badge/HTML5-E34F26?logo=html5&logoColor=white) ![CSS](https://img.shields.io/badge/CSS-663399?logo=css&logoColor=white) ![Chrome Extension](https://img.shields.io/badge/Chrome_Extension-4285F4?logo=googlechrome&logoColor=white) ![LaTeX](https://img.shields.io/badge/LaTeX-008080?logo=latex&logoColor=white)

# arXiv Helper

**A reading aid for theory papers.** Click a link on an arXiv page and get a "theorem map": the paper's theorems, lemmas, and definitions, their proofs, and which results cite which.

It is built for papers with formal statements and proofs, such as learning theory, information theory, optimization, statistics, and mathematics. It reads the LaTeX source directly, without AI, so every link traces back to a reference the authors wrote.

![Theorem map of the Neural Tangent Kernel paper](docs/screenshot.png)

*Example: [Neural Tangent Kernel (arXiv:1806.07572)](https://arxiv.org/abs/1806.07572), by Jacot, Gabriel, and Hongler.*

## Chrome extension

The extension adds a **Theorem map** link to arXiv abstract pages, under "TeX Source". No terminal, server, or API key is needed.

![The Theorem map link on an arXiv abstract page, below TeX Source](docs/button.png)

1. Download this repository and open `chrome://extensions`.
2. Turn on **Developer mode**, click **Load unpacked**, and select the `extension` folder.
3. Open a theory paper, such as [arXiv:1806.07572](https://arxiv.org/abs/1806.07572), and click **Theorem map**.

In the map, rest the pointer on any link to a result to preview its statement without leaving your place.

![Previewing a lemma by hovering over a link to it](docs/preview.png)

Below each result, mark it **Understood** or **Stuck** and write a note. Both are still there the next time you open the paper, and the sidebar can list only the results you are stuck on.

![A result marked as stuck, with a note](docs/notes.png)

On arXiv PDF pages, click the toolbar icon instead. The extension runs entirely in your browser and contacts only arXiv. Your marks and notes stay in this browser, and you lose them if you remove the extension or load it from a different folder.

## How it works

```mermaid
flowchart TD
    CLICK["Click on an arXiv page"] --> S1["1. Download<br/>fetch and unpack the LaTeX source"]
    S1 --> S2["2. Flatten<br/>strip comments, merge files into one"]
    S2 --> S3["3. Parse<br/>find results, match proofs, link references"]
    S3 --> S4["4. Render<br/>build the HTML and MathJax macros"]
    S4 --> OUT["Theorem map in a new tab"]
```

| Step | Where (`extension/`) |
| --- | --- |
| 1. Download | `download` in `viewer.js`, `unpack` in `core.js` |
| 2. Flatten | `loadPaper`, `flatten` in `core.js` |
| 3. Parse | `parsePaper` in `core.js` |
| 4. Render | `render`, `toHtml` in `core.js` |

## Development

There is nothing to install or build. You need Chrome, plus Node.js 22.7 or newer to run the tests.

- `content.js` adds the link to arXiv pages.
- `background.js` opens the theorem map in a new tab.
- `viewer.html`, `viewer.css`, and `viewer.js` are the theorem map page.
- `preview.js` shows a result when you hover over a link to it.
- `notes.js` saves your marks and notes.
- `core.js` holds the parsing rules, with helpers in `tex.js`.
- `numbering.js` works out the theorem numbers shown in the PDF.

After an edit, click the reload icon on the extension's card in `chrome://extensions`, then refresh the arXiv page.

To change how papers are parsed, add a small LaTeX example and a test to `tests/core.test.mjs`, change the rule in `core.js`, and run the tests:

```bash
node --test
```

## Known limitations

- PDF-only papers, with no LaTeX source, are not supported.
- Citations between results come only from commands like `\ref`. Phrases such as "by the lemma above" are missed, and a citation does not mean the result is logically required.
- Theorem numbers are worked out from the LaTeX source to match the PDF. When that isn't possible, for example when a journal's class file defines the theorems, the author's label is shown instead.
- Empirical papers without theorem environments (such as Attention Is All You Need) give an empty result.
- Notes are tied to a result's label, or to its statement if it has none. If a new version of the paper changes that, the note no longer shows.
- Some proofs are missed, for example when an appendix restates a theorem under a different label.

## License

The extension bundles [MathJax](https://www.mathjax.org) 3.2.2, under the [Apache 2.0 license](extension/vendor/MATHJAX-LICENSE).

[MIT](LICENSE). This covers the tool's code, not the papers it processes.
