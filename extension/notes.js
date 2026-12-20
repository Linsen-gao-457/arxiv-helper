// Reading progress: mark a result as understood or stuck and write a note on it. Saved in chrome.storage.local.

const STATUSES = { understood: "Understood", stuck: "Stuck" };

/** One storage key per result. They don't depend on the paper's version or on the order of its results. */
export function storageKeys(id, results) {
  const paper = id.replace(/v\d+$/, "");
  const seen = new Map();
  return results.map((r) => {
    const name = r.labels[0] ?? `${r.kind}: ${r.body.replace(/\s+/g, " ").slice(0, 200)}`;
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    return `note:${paper}:${name}${n > 1 ? ` #${n}` : ""}`;
  });
}

/** Add the buttons and the note field to a card. Returns a function that shows a saved entry. */
function addControls(card, save) {
  const bar = document.createElement("footer");
  const note = document.createElement("textarea");
  note.rows = 1;
  note.placeholder = "Add a note";
  note.setAttribute("aria-label", "Note");
  const buttons = Object.entries(STATUSES).map(([status, text]) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = text;
    button.onclick = () => {
      mark(card.dataset.status === status ? "" : status); // a second click clears the mark
      changed();
    };
    return [status, button];
  });

  function mark(status) {
    card.dataset.status = status;
    for (const [s, button] of buttons) button.setAttribute("aria-pressed", s === status);
  }
  const changed = () => save({ status: card.dataset.status, note: note.value });

  note.oninput = changed; // save as you type, so closing the tab loses nothing
  bar.append(...buttons.map(([, button]) => button), note);
  card.append(bar);
  return (entry) => {
    mark(entry?.status ?? "");
    // Storage events arrive late, so don't replace text that is being typed
    if (!(document.hasFocus() && document.activeElement === note)) note.value = entry?.note ?? "";
  };
}

export async function setUpNotes(id, results) {
  const progress = document.getElementById("progress");
  const keys = storageKeys(id, results);
  const saved = await chrome.storage.local.get(keys);

  function count() {
    const n = (status) => document.querySelectorAll(`article[data-status="${status}"]`).length;
    progress.textContent = `Understood: ${n("understood")} of ${results.length} · Stuck: ${n("stuck")}`;
  }

  async function save(key, entry) {
    count();
    try {
      if (entry.status || entry.note.trim()) await chrome.storage.local.set({ [key]: entry });
      else await chrome.storage.local.remove(key);
    } catch (error) {
      progress.textContent = `Couldn't save your last change: ${error.message}`;
    }
  }

  const show = new Map(results.map((r, i) =>
    [keys[i], addControls(document.getElementById(r.id), (entry) => save(keys[i], entry))]));
  for (const [key, update] of show) update(saved[key]);
  count();

  // The same paper may be open in another tab
  chrome.storage.local.onChanged.addListener((changes) => {
    for (const [key, { newValue }] of Object.entries(changes)) show.get(key)?.(newValue);
    count();
  });
}
