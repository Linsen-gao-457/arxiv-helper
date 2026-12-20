/** Read a balanced group at i (after whitespace). Returns [content, end], or [null, i] if absent. */
export function group(text, i, pair = "{}") {
  let j = i;
  while (j < text.length && /\s/.test(text[j])) j++;
  if (text[j] !== pair[0]) return [null, i];
  let depth = 0, braces = 0;
  for (let k = j; k < text.length; k++) {
    const c = text[k];
    if (c === "\\") { k++; continue; }
    if (pair === "[]" && (c === "{" || c === "}")) braces += c === "{" ? 1 : -1;
    else if (braces === 0 && c === pair[0]) depth++;
    else if (braces === 0 && c === pair[1] && --depth === 0) return [text.slice(j + 1, k), k + 1];
  }
  return [null, i];
}
