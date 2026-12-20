import { loadPaper, mathjaxMacros, parseId, parsePaper, render, unpack } from "./core.js";
import { setUpNotes } from "./notes.js";
import { setUpPreviews } from "./preview.js";

const $ = (id) => document.getElementById(id);

function say(message, askForId = false) {
  $("status").hidden = !message && !askForId;
  $("message").textContent = message;
  $("form").hidden = !askForId;
}

async function download(id) {
  let response;
  try {
    response = await fetch(`https://arxiv.org/src/${id}`);
  } catch {
    throw new Error("Couldn't reach arXiv. Check your connection and reload.");
  }
  if (response.status === 404) throw new Error("arXiv has no source for this paper ID.");
  if (!response.ok) throw new Error(`arXiv returned an error (HTTP ${response.status}). Try again in a minute.`);
  return new Uint8Array(await response.arrayBuffer());
}

function typeset(paper) {
  // MathJax reads this when it loads. Listing packages leaves out "html", so papers can't inject links.
  window.MathJax = {
    tex: {
      packages: ["base", "ams", "newcommand", "configmacros", "noundefined", "mathtools", "boldsymbol",
        "braket", "cancel", "color", "textmacros", "upgreek"],
      inlineMath: [["\\(", "\\)"]], displayMath: [["\\[", "\\]"]], tags: "none", macros: mathjaxMacros(paper),
    },
    options: { enableMenu: false },
    svg: { fontCache: "global" },
  };
  const script = document.createElement("script");
  script.src = "vendor/mathjax-tex-svg-full.js";
  document.head.append(script);
}

function setUpFilters() {
  const cards = [...document.querySelectorAll("article")].map((el) => [el, el.textContent.toLowerCase()]);
  const filter = () => {
    const s = $("q").value.toLowerCase(), kind = $("k").value, status = $("s").value;
    for (const [el, text] of cards) {
      el.hidden = !(text.includes(s) && (!kind || el.dataset.kind === kind)
        && (!status || (el.dataset.status || "none") === status));
    }
  };
  $("q").oninput = $("k").onchange = $("s").onchange = filter;
  // A linked result may be filtered out, so clear the filters first
  document.addEventListener("click", (event) => {
    const target = event.target.closest('a[href^="#"]')?.getAttribute("href").slice(1);
    if (target && $(target)?.hidden) {
      $("q").value = $("k").value = $("s").value = "";
      filter();
    }
  });
}

async function main() {
  const raw = new URLSearchParams(location.search).get("id");
  const id = parseId(raw);
  if (!id) return say(raw ? "That isn't a valid arXiv ID." : "Which paper do you want to map?", true);

  $("title").textContent = `arXiv:${id}`;
  Object.assign($("link"), { href: `https://arxiv.org/abs/${id}`, textContent: `arXiv:${id}`, hidden: false });
  say("Downloading the source from arXiv…");
  const paper = parsePaper(...loadPaper(await unpack(await download(id))));
  const view = render(paper);

  document.title = $("title").textContent = paper.title || `arXiv:${id}`;
  if (!paper.results.length) {
    return say("No theorems found. This tool is for theory papers with formal statements and proofs.");
  }
  say("");
  $("counts").textContent = `Results: ${paper.results.length} · Internal citations: ${view.edges}`;
  $("k").append(...view.kinds.map((k) => new Option(k)));
  $("top").querySelector("ol").innerHTML = view.top; // render() escapes everything taken from the paper
  $("top").hidden = !view.top;
  $("cards").innerHTML = view.cards;
  $("side").hidden = false;
  setUpFilters(); // before setUpNotes, so a search doesn't match its button labels
  setUpPreviews();
  typeset(paper);
  await setUpNotes(id, paper.results);
}

main().catch((error) => say(error.message));
