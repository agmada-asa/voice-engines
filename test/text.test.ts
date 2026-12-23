/** Written text as Kokoro should say it. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { hasWords, placeName, pronounce, spokenProse } from "../src/text.ts";

/** Checks each written form against how it should be said. */
function says(cases: Record<string, string>) {
  for (const [written, said] of Object.entries(cases)) assert.equal(spokenProse(written), said);
}

test("money", () => says({
  "£1": "1 pound",
  "£2.50": "2 pounds 50",
  "£0.40": "40 pence",
  "£1.5m": "1.5 million pounds",
  "$20bn": "20 billion dollars",
  "£5-£10": "5 pounds to 10 pounds",
  "-£3": "minus 3 pounds",
  "50p": "50 pence",
  "1080p": "1080p",
}));

test("numbers, units and ranges", () => says({
  "5–10 pages": "5 to 10 pages",
  "40%": "40 percent",
  "15s": "15 seconds",
  "1 min": "1 minute",
  "the 80s and 1990s": "the 80s and 1990s",
  "3/4 of it": "3 over 4 of it",
  "~20 °C": "about 20 degrees Celsius",
  "3 × 4": "3 by 4",
}));

test("maths written in prose", () => {
  says({ "x² + 1": "x squared plus 1", "10^{-3}": "10 to the power of minus 3", "a ∈ S ⇔ b": "a is in S if and only if b", "x ≤ y": "x is less than or equal to y" });
  assert.equal(spokenProse("n^2", { power: (exponent) => `raised to ${exponent}` }), "n raised to 2");
});

test("symbols in words, but only where they're symbols", () => says({
  "A → B": "A to B",
  "research & teaching": "research and teaching",
  "it works - mostly": "it works, mostly",
  "it works—mostly": "it works, mostly",
  "x - y": "x - y",
  "read/write": "read or write",
  "TCP/IP": "TCP/IP",
  "C++17": "C++17",
  "e.g. this": "for example this",
  "done ✅": "done ",
}));

test("a path or an address is its name", () => {
  assert.equal(spokenProse("see /var/log/app.txt now"), "see app dot txt now");
  assert.equal(placeName("https://www.example.com/a/b"), "example dot com");
  assert.equal(placeName("just words"), undefined);
});

test("only whole words are respelt", () => {
  assert.equal(pronounce("AI vs. LLMs, vs ML"), "eigh eye versus ell ell ems, versus em ell");
  assert.equal(pronounce("AIM HTML"), "AIM HTML");
});

test("punctuation alone isn't words", () => {
  assert.deepEqual([" ...", "ok", "42", ""].map(hasWords), [false, true, true, false]);
});
