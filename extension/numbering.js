// Work out the number LaTeX prints for each theorem, by following the paper's counters.
// Anything we can't follow gives null: no number is better than a wrong one.

import { group } from "./tex.js";

const STYLES = {
  arabic: String,
  Alph: (n) => (n >= 1 && n <= 26 ? String.fromCharCode(64 + n) : null),
  alph: (n) => (n >= 1 && n <= 26 ? String.fromCharCode(96 + n) : null),
  Roman: roman,
  roman: (n) => roman(n).toLowerCase(),
};

function roman(n) {
  let out = "";
  for (const [value, digits] of [[100, "C"], [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]]) {
    for (; n >= value; n -= value) out += digits;
  }
  return out;
}

class Counters {
  constructor(documentClass) {
    this.all = new Map(); // name -> {value (null if unknown), within, format}
    this.aliases = new Map();
    this.top = /^(book|report|memoir|amsbook|scrbook|scrreprt)$/.test(documentClass) ? "chapter" : "section";
    const ieee = /^IEEEtran$/i.test(documentClass);
    this.define("part", null, "\\Roman{part}");
    this.define("chapter", null);
    this.define("section", this.top === "chapter" ? "chapter" : null, ieee ? "\\Roman{section}" : undefined);
    this.define("subsection", "section", ieee ? "\\thesection-\\Alph{subsection}" : undefined);
    this.define("subsubsection", "subsection");
  }
  define(name, within, format = `${within ? `\\the${within}.` : ""}\\arabic{${name}}`) {
    this.all.set(name, { value: 0, within, format });
  }
  resolve(name) {
    for (let i = 0; i < 10 && this.aliases.has(name); i++) name = this.aliases.get(name);
    return name;
  }
  get(name) {
    return this.all.get(this.resolve(name));
  }
  set(name, value) {
    const c = this.get(name);
    if (c) c.value = value;
  }
  step(name) {
    const c = this.get(name);
    if (!c) return;
    if (c.value !== null) c.value++;
    this.reset(this.resolve(name));
  }
  reset(parent, depth = 0) {
    for (const [name, c] of this.all) {
      if (c.within && this.resolve(c.within) === parent && depth < 10) {
        c.value = 0;
        this.reset(name, depth + 1);
      }
    }
  }
  appendix() {
    this.set(this.top, 0);
    this.reset(this.top);
    this.get(this.top).format = `\\Alph{${this.top}}`;
  }
  /** What \the<name> prints, or null if we can't tell. */
  print(name, depth = 0) {
    const c = this.get(name);
    if (!c || depth > 10) return null;
    let known = true;
    const part = (value) => {
      if (value === null || value === undefined) known = false;
      return value ?? "";
    };
    const text = c.format
      .replace(/\\@(arabic|alph|Alph|roman|Roman)\s*\\c@([a-zA-Z]+)/g, "\\$1{$2}")
      .replace(/\\(arabic|alph|Alph|roman|Roman)\s*\{([a-zA-Z]+)\}/g, (_, style, n) => {
        const value = this.get(n)?.value;
        return part(value === null || value === undefined ? null : STYLES[style](value));
      })
      .replace(/\\the([a-zA-Z]+)/g, (_, n) => part(this.print(n, depth + 1)))
      .replace(/\\(?:protect|normalfont|textup|textnormal|ensuremath|relax)(?![a-zA-Z])/g, "")
      .replace(/[{}\s]/g, "");
    return known && text && !text.includes("\\") ? text : null;
  }
}

/** Integer arguments of \setcounter, which may also copy another counter. */
function amount(text, counters) {
  if (/^\s*-?\d+\s*$/.test(text ?? "")) return Number(text);
  const copied = /^\s*\\value\s*\{([a-zA-Z]+)\}\s*$/.exec(text ?? "");
  return copied ? counters.get(copied[1])?.value ?? null : null;
}

/** Brace depth at each position, to skip code inside definitions in the preamble. */
function depths(text) {
  const out = new Int32Array(text.length);
  for (let i = 0, d = 0; i < text.length; i++) {
    out[i] = d;
    if (text[i] === "\\") out[++i] = d;
    else if (text[i] === "{") d++;
    else if (text[i] === "}") d = Math.max(0, d - 1);
  }
  return out;
}

const DECLARATIONS = String.raw`\\(newtheorem)(\*?)(?![a-zA-Z])|\\(declaretheorem)(?![a-zA-Z])|\\(newaliascnt|newcounter)(?![a-zA-Z])` +
  String.raw`|\\(numberwithin|counterwithin)(\*?)(?![a-zA-Z])|\\(setcounter|addtocounter|stepcounter|refstepcounter)(?![a-zA-Z])` +
  String.raw`|\\(?:(?:re)?newcommand\*?\s*\{?|def)\s*\\the([a-zA-Z]+)\s*\}?\s*(?=\{)`;

/** Return Map(start of environment in body -> printed number), for the given environment names. */
export function numberTheorems(pre, body, envNames, macros = new Map()) {
  const documentClass = /\\documentclass\s*(?:\[[^\]]*\])?\s*\{\s*([^}\s]+)\s*\}/.exec(pre)?.[1] ?? "article";
  const counters = new Counters(documentClass);
  const counterOf = new Map(); // environment -> counter, or null if unnumbered

  function declare(m, text) {
    let i = m.index + m[0].length;
    const next = (pair) => {
      let value;
      [value, i] = group(text, i, pair);
      return value?.trim() ?? null;
    };
    if (m[1]) { // \newtheorem{env}[shared]{Title}[within]
      const env = next(), shared = next("[]");
      next();
      const within = next("[]");
      if (!env) return;
      if (m[2]) counterOf.set(env, null);
      else addTheorem(env, shared, within);
    } else if (m[3]) {
      const before = next("[]"), envs = next(), after = next("[]");
      const opts = [before, after].join(",");
      const opt = (names) => new RegExp(`(?:^|,)\\s*(?:${names})\\s*=\\s*\\{?\\s*([^,{}\\s]+)`).exec(opts)?.[1];
      for (const env of (envs ?? "").split(",").map((e) => e.trim()).filter(Boolean)) {
        if (opt("numbered") && opt("numbered") !== "yes") counterOf.set(env, null);
        else addTheorem(env, opt("sibling|numberlike|sharecounter|sharenumber"), opt("numberwithin|within|parent"));
      }
    } else if (m[4]) {
      const name = next();
      if (m[4] === "newaliascnt") counters.aliases.set(name, next());
      else if (name) counters.define(name, next("[]"), `\\arabic{${name}}`);
    } else if (m[5]) {
      const name = next(), within = next(), c = counters.get(name);
      if (!c || !within) return;
      c.within = within;
      if (!m[6]) c.format = `\\the${within}.\\arabic{${name}}`;
    } else if (m[7]) {
      const name = next();
      if (m[7].endsWith("stepcounter")) return counters.step(name);
      const n = amount(next(), counters), old = counters.get(name)?.value ?? null;
      counters.set(name, m[7] === "setcounter" ? n : n === null || old === null ? null : old + n);
    } else if (m[8]) {
      const format = next(), c = counters.get(m[8]);
      if (c && format !== null) c.format = format;
    }
  }

  function addTheorem(env, shared, within) {
    if (shared) counterOf.set(env, counters.resolve(shared));
    else {
      counters.aliases.delete(env);
      counters.define(env, within || null);
      counterOf.set(env, env);
    }
  }

  const depth = depths(pre);
  for (const m of pre.matchAll(new RegExp(DECLARATIONS, "g"))) if (depth[m.index] === 0) declare(m, pre);

  const names = [...envNames].sort((a, b) => b.length - a.length)
    .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const events = new RegExp(DECLARATIONS +
    String.raw`|\\(part|chapter|(?:sub){0,2}section)(\*?)\s*(?=[[{])|(\\appendix|\\appendices|\\begin\s*\{appendi(?:x|ces)\})(?![a-zA-Z])` +
    String.raw`|\\begin\s*\{(${names})(\*?)\}`, "g");
  // Macros such as \short{...}{...} that print only some of their arguments, depending on a test.
  // If one contains theorems, we can't tell how many were counted.
  const doubts = [];
  for (const [name, [definition, n]] of macros) {
    if (!n || !/\\if/.test(definition)) continue;
    for (const m of body.matchAll(new RegExp(`\\\\${name}(?![a-zA-Z])`, "g"))) {
      let i = m.index + m[0].length, arg;
      for (let k = 0; k < n; k++) {
        [arg, i] = group(body, i);
        if (arg === null) break;
        if (new RegExp(`\\\\begin\\s*\\{(?:${names})`).test(arg)) {
          doubts.push(m.index);
          break;
        }
      }
    }
  }
  doubts.sort((a, b) => a - b);

  const numbers = new Map();
  for (const m of body.matchAll(events)) {
    while (doubts.length && doubts[0] < m.index) { // until the next reset, e.g. at a new section
      doubts.shift();
      for (const counter of counterOf.values()) if (counter) counters.set(counter, null);
    }
    if (m[9]) {
      if (!m[10]) counters.step(m[9]);
    } else if (m[11]) {
      counters.appendix();
    } else if (m[12]) {
      let env = m[12];
      if (env === "restatable") {
        const [, i] = group(body, m.index + m[0].length, "[]");
        env = group(body, i)[0]?.trim();
      } else if (m[13]) continue; // the starred form has no number
      const counter = counterOf.get(env);
      if (!counter) continue;
      counters.step(counter);
      numbers.set(m.index, counters.print(counter));
    } else {
      declare(m, body);
    }
  }
  return numbers;
}
