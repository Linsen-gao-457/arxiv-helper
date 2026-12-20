import assert from "node:assert/strict";
import { test } from "node:test";
import { storageKeys } from "../extension/notes.js";

const result = (body, labels = []) => ({ kind: "Lemma", body, labels });
const a = result("A", ["lem:a"]), b = result("B"), c = result("C");

test("keeps a result's key when the paper's version or the order of results changes", () => {
  const [keyA, keyB] = storageKeys("1806.07572v1", [a, b]);
  assert.deepEqual(storageKeys("1806.07572v4", [c, b, a]).slice(1), [keyB, keyA]);
  assert.deepEqual(storageKeys("1806.07572", [a, b]), [keyA, keyB]);
});

test("gives different results and papers different keys", () => {
  const keys = [...storageKeys("1806.07572", [a, b, b, c]), ...storageKeys("hep-th/9901001", [a, b])];
  assert.equal(new Set(keys).size, keys.length);
});
