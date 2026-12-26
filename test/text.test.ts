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

test("a minus is said, where it's surely one", () => says({
  "x - y, then i - 1": "x minus y, then i minus 1",
  "3 − 1": "3 minus 1",
  "Plan B - it works": "Plan B - it works",
  "x - a letter": "x - a letter",
  "x = -2 or (−3)": "x = minus 2 or (minus 3)",
  "it was -0.5": "it was minus 0.5",
  "-7": "minus 7",
  "2026-10-04": "2026-10-04",
  "a 16-bit COVID-19 F-35": "a 16-bit COVID-19 F-35",
  "3 -1": "3 -1",
  "3-1": "3-1",
}));

test("a minus is said in sums with powers, functions, brackets and multiples", () => says({
  "x^2 - 4x + 3 = 0": "x squared minus 4x plus 3 = 0",
  "b² - 4ac": "b squared minus 4ac",
  "x₁ - x₂": "x₁ minus x₂",
  "sin(x) - 1": "sin(x) minus 1",
  "P(A) - P(B)": "P(A) minus P(B)",
  "x - (y + 1)": "x minus (y plus 1)",
  "2x - 3 = 5": "2x minus 3 = 5",
  "y = -x + 2": "y = minus x plus 2",
  "1 - p": "1 minus p",
  "5 - 3 = 2": "5 minus 3 = 2",
  "θ - φ": "θ minus φ",
  "row n - 1": "row n minus 1",
  "a tree has n - 1 edges": "a tree has n minus 1 edges",
  "if a - 1 is odd": "if a minus 1 is odd",
  "{-1, 0, 1}": "{minus 1, 0, 1}",
}));

test("a label, a range or a bullet has no minus", () => {
  for (const written of [
    "question 2, part b - 5 marks",
    "Section c - 10 questions",
    "vitamin b - 12 mg",
    "(b) - 5 marks",
    "item(s) - 3 left",
    "open 9am -5pm",
    "the 1st -3rd of May",
    "5 km -10 km",
    "Questions 5a - 5b",
    "5m - 10m",
    "10x - 20x faster",
    "2x - 3 pack",
    "60w - 100w",
    "240v - 12v",
    "from a - z",
    "keys a - f",
    "options a - d",
    "contestant a - 3 goals",
    "drive c - 20 GB free",
    "size s - 3 left",
    "step 3 - x marks the spot",
    "for x\n- y",
  ]) assert.equal(spokenProse(written), written);
  says({ "10% -20% off": "10 percent -20 percent off", "from 5 to -10": "from 5 to minus 10", "in 2020, -5 then": "in 2020, minus 5 then" });
});

test("symbols in words, but only where they're symbols", () => says({
  "A → B": "A to B",
  "research & teaching": "research and teaching",
  "it works - mostly": "it works, mostly",
  "it works—mostly": "it works, mostly",
  "read/write": "read or write",
  "TCP/IP": "TCP/IP",
  "C++17": "C++17",
  "e.g. this": "for example this",
  "done ✅": "done ",
}));

test("symbols right after one another, and with odd spacing", () => says({
  "a&&   & b": "a&&  and b",
  "a&  & b": "a and  and b",
  "a & && b": "a and  && b",
  "2++  + 3": "2++  plus 3",
  "a  →  b→c -> d": "a to b to c to d",
  "20°  C and 5  °C": "20 degrees  C and 5 degrees Celsius",
  "ab — - cd – ef": "ab, - cd, ef",
  "x^2)^3": "x squared) cubed",
}));

test("a path or an address is its name", () => {
  assert.equal(spokenProse("see /var/log/app.txt now"), "see app dot txt now");
  assert.equal(placeName("https://www.example.com/a/b"), "example dot com");
  assert.equal(placeName("src/b.ts"), "b dot ts");
  assert.equal(placeName("/x//"), "x");
  assert.equal(placeName("a/.ts"), undefined);
  assert.equal(placeName("just words"), undefined);
});

test("a long run of letters, digits or spaces doesn't hold up the page", () => {
  const runs = ["機械学習は人工知能の一分野でありデータから規則を学ぶ技術です", "QWJjZGVG12", "3141592653", "機)", " ", "\n"].map((unit) => `’${unit.repeat(20_000 / unit.length)}b`);
  const began = performance.now();
  for (const run of runs) assert.equal(spokenProse(run), run);
  const list = `(${"1, ".repeat(7_000)}2) - 1`;
  assert.equal(spokenProse(list), list);
  assert.equal(placeName(`/a${"/".repeat(20_000)}b`), "b");
  // It takes about 15 ms. When the time grew with the square of the length it was over a minute.
  assert.ok(performance.now() - began < 3_000, `${Math.round(performance.now() - began)} ms`);
});

test("only whole words are respelt", () => {
  assert.equal(pronounce("AI vs. LLMs, vs ML"), "eigh eye versus ell ell ems, versus em ell");
  assert.equal(pronounce("AIM HTML"), "AIM HTML");
});

test("punctuation alone isn't words", () => {
  assert.deepEqual([" ...", "ok", "42", ""].map(hasWords), [false, true, true, false]);
});
