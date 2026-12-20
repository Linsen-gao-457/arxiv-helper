import { parseId } from "./core.js";

function openMap(text, tab) {
  const id = parseId(text);
  const query = id ? `?id=${encodeURIComponent(id)}` : ""; // without an ID the page asks for one
  chrome.tabs.create({ url: chrome.runtime.getURL("viewer.html") + query, index: tab.index + 1, openerTabId: tab.id });
}

// The button on arXiv abstract pages
chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type === "open-map" && sender.tab) openMap(sender.tab.url ?? sender.url, sender.tab);
});

// The toolbar icon, which also works on arXiv PDF and HTML pages
chrome.action.onClicked.addListener((tab) => {
  openMap(/^https:\/\/([a-z]+\.)?arxiv\.org\//.test(tab.url ?? "") ? tab.url : "", tab);
});
