// Show a result's statement when the pointer rests on a link to it, or the link gets keyboard focus.

const SHOW_DELAY = 200; // ms, so moving across links doesn't flash previews
const HIDE_DELAY = 200; // ms, so the pointer can move into the preview
const GAP = 6; // px between the link and the preview

export function setUpPreviews() {
  const box = document.createElement("div");
  box.id = "preview";
  box.setAttribute("role", "tooltip");
  box.hidden = true;
  document.body.append(box);
  let current = null, timer;

  const linkAt = (node) => node.closest?.('a[href^="#"]');

  function hide() {
    clearTimeout(timer);
    current?.removeAttribute("aria-describedby");
    current = null;
    box.hidden = true;
  }

  function show(link) {
    const card = document.getElementById(link.getAttribute("href").slice(1));
    if (!card || card.contains(link)) return; // no need to preview the card being read
    hide();
    current = link;
    link.setAttribute("aria-describedby", box.id);
    box.replaceChildren(...["header", ".body"].map((part) => card.querySelector(part).cloneNode(true)));
    box.hidden = false;
    box.scrollTop = 0;
    place(link.getClientRects()[0]);
  }

  /** Put the preview below the link, or above it when there is more room there. */
  function place(link) {
    const below = innerHeight - link.bottom - 2 * GAP, above = link.top - 2 * GAP;
    box.style.maxHeight = "";
    const under = box.offsetHeight <= below || below >= above;
    box.style.maxHeight = `${under ? below : above}px`;
    box.style.top = `${under ? link.bottom + GAP : link.top - GAP - box.offsetHeight}px`;
    const right = document.documentElement.clientWidth - box.offsetWidth - GAP;
    box.style.left = `${Math.max(GAP, Math.min(link.left, right))}px`;
  }

  document.addEventListener("pointerover", (event) => {
    if (event.pointerType !== "mouse") return; // a tap should just follow the link
    clearTimeout(timer);
    if (box.contains(event.target)) return;
    const link = linkAt(event.target);
    if (link && link === current) return;
    if (link) timer = setTimeout(show, SHOW_DELAY, link);
    else if (current) timer = setTimeout(hide, HIDE_DELAY);
  });
  document.documentElement.addEventListener("pointerleave", hide);
  document.addEventListener("focusin", (event) => {
    const link = linkAt(event.target);
    if (link?.matches(":focus-visible") && !box.contains(link)) show(link);
    else if (!box.contains(event.target)) hide();
  });
  document.addEventListener("click", (event) => {
    if (linkAt(event.target) || !box.contains(event.target)) hide();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") hide();
  });
  addEventListener("scroll", hide, { passive: true }); // page scrolling only; the preview can scroll
}
