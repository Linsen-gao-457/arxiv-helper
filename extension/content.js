// Add a "Theorem map" link under "TeX Source". arXiv shows that link only when source exists.
const source = document.querySelector(".full-text a.download-eprint")?.closest("li");
if (source) {
  const item = document.createElement("li");
  const link = document.createElement("a");
  link.href = "#";
  link.className = "abs-button";
  link.textContent = "Theorem map";
  link.addEventListener("click", (event) => {
    event.preventDefault();
    chrome.runtime.sendMessage({ type: "open-map" });
  });
  item.append(link);
  source.after(item);
}
