/**
 * Turning written text into what a speech model should say.
 *
 * Kokoro reads the characters it's given, so "£2.50", "3/4" and "→" come out wrong or not at all. This puts notation
 * into words and respells the few abbreviations Kokoro mispronounces. It has no Node imports, so a browser can use it.
 */

/** Spoken names for each currency: one, many, one of the small unit, many of it. */
const CURRENCIES: Record<string, [string, string, string, string]> = {
  "£": ["pound", "pounds", "penny", "pence"],
  $: ["dollar", "dollars", "cent", "cents"],
  "€": ["euro", "euros", "cent", "cents"],
  "¥": ["yen", "yen", "sen", "sen"],
  "₹": ["rupee", "rupees", "paisa", "paise"],
};

/** Suffixes on an amount, matched in either case ("£1.5m", "$5M", "$2B"). */
const SCALES: Record<string, string> = { k: "thousand", m: "million", b: "billion", bn: "billion", tn: "trillion" };

/** Durations a number can carry: for one, and for any other count. */
const UNITS: Record<string, [string, string]> = { ms: ["millisecond", "milliseconds"], s: ["second", "seconds"], min: ["minute", "minutes"] };

/** Video heights written like an amount in pence ("1080p"), which are left as written. */
const RESOLUTIONS = new Set(["144", "240", "360", "480", "540", "720", "1080", "1440", "2160", "4320"]);

/** Words before a two-digit number ending in "s" that make it a decade or an age ("the 80s", "their 30s"), not seconds. */
const BEFORE_A_DECADE = /(?:\b(?:the|their|his|her|my|our|your|early|mid|late)[\s-]|['’])$/i;

/** Raised characters and what they raise. */
const RAISED: Record<string, string> = {
  "⁰": "0", "¹": "1", "²": "2", "³": "3", "⁴": "4", "⁵": "5", "⁶": "6", "⁷": "7", "⁸": "8", "⁹": "9", "⁻": "-", "ⁿ": "n",
};

/**
 * [sign], a pattern, with any space before it. Looked for only where a run of space begins, or right by the sign for
 * what an earlier match left of one: trying from every space of a long run takes time that grows with its square.
 */
const spaced = (sign: string, { before = "", after = "" } = {}) =>
  new RegExp(`(?:(?<!\\s)|(?=\\s?(?:${sign}))${before && `|(?<=${before}\\s)`})${before && `(?<!${before})`}\\s*(?:${sign})${after}`, "g");

/** Symbols Kokoro skips or names literally, and what a reader would say. `(?<!\s)` is for the same reason as `spaced`. */
const SYMBOLS: [RegExp, string][] = [
  [spaced("→|⟶|->", { after: "\\s*" }), " to "],
  [spaced("⇒|=>", { after: "\\s*" }), " implies "],
  [spaced("⇔", { after: "\\s*" }), " if and only if "],
  [/(?<!\s)\s+∈\s+/g, " is in "],
  [/(?<!\s)\s+(?:<=|≤)\s+/g, " is less than or equal to "],
  [/(?<!\s)\s+(?:>=|≥)\s+/g, " is greater than or equal to "],
  [/(?<!\s)\s+(?:!=|≠)\s+/g, " is not equal to "],
  [/(?<!\s)\s+<\s+/g, " is less than "],
  [/(?<!\s)\s+>\s+/g, " is greater than "],
  [/~\s?(?=\d)/g, "about "],
  [/≈\s?/g, "about "],
  [spaced("°C\\b"), " degrees Celsius"],
  [spaced("°F\\b"), " degrees Fahrenheit"],
  [spaced("°"), " degrees"],
  [spaced("&", { before: "&", after: "\\s*(?!&)" }), " and "],
  // A dash between words is a pause. Beside a number or a lone letter it may be a minus that MINUSES wasn't sure of.
  [spaced("—", { after: "\\s*" }), ", "],
  [/(?<=\p{L}{2}|["'”’)\]])\s+[-–]\s+(?=\p{L}{2}|["'“‘([])/gu, ", "],
  [spaced("\\+", { before: "\\+", after: "\\s*(?=\\d)" }), " plus "],
  [/(\d)\s?×\s?(?=\d)/g, "$1 by "],
  [/\be\.g\.(?=\s|,|$)/gi, "for example"],
  [/\bi\.e\.(?=\s|,|$)/gi, "that is"],
  [/\betc\./gi, "et cetera."],
  [/\band\/or\b/g, "and or"],
  // "read/write", but not "TCP/IP" or "I/O".
  [/(?<=\p{Ll}{2})\/(?=\p{Ll}{2})/gu, " or "],
];

/**
 * Hyphens that are surely minuses, found in the notation as written. Chatterbox skips one and says something else, but
 * "9am -5pm" and "part b - 5 marks" aren't sums, so any doubt leaves it alone.
 */
const MINUSES: [RegExp, string][] = (() => {
  // Nothing here reaches across a line: that hyphen would be a bullet.
  const gap = String.raw`[^\S\n]`;
  const alone = String.raw`(?![\p{L}\p{Nd}'’])`;
  const power = String.raw`(?:\^(?:\{[^{}\n]*\}|-?[\p{L}\p{Nd}]+)|[⁰¹²³⁴-⁹⁻ⁿ]+)`;
  // Words that make the letter or number after them a label. A row or a step is often numbered n - 1, so those only
  // do for the letters lists use.
  const either = (words: string) => words.split(" ").map((word) => `[${word[0].toUpperCase()}${word[0]}]${word.slice(1)}s?`).join("|");
  const parts = either("part section question option answer appendix exercise figure table paper letter");
  const lists = either("block category chapter class column drive from grade group hepatitis item key level list phase plan player point problem row set size step team type unit version vitamin");
  const unlabelled = `(?<!(?:^|[^\\p{L}])(?:${parts})${gap}(?=[a-z\\d]))(?<!(?:^|[^\\p{L}])(?:${lists})${gap}(?=[a-h\\d]))`;
  // f(x), sin(x), P(A).
  const call = String.raw`(?<![\p{L}\p{N}])(?:[a-zA-Z]|sin|cos|tan|log|ln|exp|max|min|det|sqrt)\([^()\n]*\)`;
  // (y + 1), with something being worked out: "(b)" is a label. Looking behind reads this from its end, so it checks
  // that the bracket is there before looking ahead again from each character.
  const sum = String.raw`(?<![\p{L}\p{N}])\((?=[^()\n]*(?:[+*/^×−]|\s-\s))(?<=\()(?:[^()\p{L}\n]|(?<!\p{L})\p{L}(?!\p{L}))*\)`;
  const index = String.raw`(?:_[\p{L}\p{Nd}]+|[₀-₉]+)?`;
  const lone = `(?<![\\p{L}\\p{N}'’])${unlabelled}`;
  const start = String.raw`(?<![\p{L}\p{N}.])\d+(?:\.\d+)?`;
  // x, but not a letter that lists or sizes use: x_1, a², 10² or 4x² could only be maths.
  const before = `(?:${call}|${sum}|${lone}(?:[i-rt-zα-ω]${index}(?:${power}|${alone})|[a-z]${index}${power}|[a-z](?:_\\d|[₀-₉])+${alone})|${start}[a-zα-ω]?${power})`;
  // "x - a letter" isn't a sum.
  const after = `(?:\\d|(?!a${gap})[a-zα-ω]${index}(?:${power}|${alone})|${call}|${sum})`;
  // "b - 5 marks" is a label, and "a - z" is the alphabet, but "a - 1 is odd" is a sum.
  const counted = String.raw`\d+(?:\.\d+)?${gap}(?!(?:is|are|and|or|if|then|to|for|when|which|must|equals?)\b)\p{L}{2}`;
  const alphabet = `(?<=(?<![\\p{L}\\p{N}])a${gap}+-${gap}+)[e-z]${alone}`;
  // 2x may be a speed-up and 60w a power, unless the line has a sum's signs in it.
  const multiple = `${start}[ntuvwxyzα-ω]${alone}`;
  const signs = "[=+^²³<>≤≥]";
  const number = String.raw`(?<![\p{L}\p{N}.,£$€¥₹])${unlabelled}\d+(?:\.\d+)?`;
  const units = "km|cm|mm|m|kg|mg|g|ml|l|am|pm|mph|hours?|hrs?|minutes?|mins?|seconds?|ms|s|percent|miles?|days?|weeks?|months?|years?";
  // The end of a number with anything on it, such as "10%", "1st" or "5 km", after which "-20" ends a range.
  const amount = `(?<![\\p{L}\\p{N}])\\d(?:[\\p{L}\\p{N}.:%°/,]*[\\p{L}\\p{N}%°/])?(?:${gap}(?:${units}))?`;
  // Each looks for the hyphen itself first. What comes before it can be a whole run of letters or digits, and reading
  // back over one from every character of it takes time that grows with its square.
  const spacedHyphen = `(?<!${gap})(?=${gap}+-${gap})`;
  return [
    [new RegExp(`${spacedHyphen}(?<=${before})${gap}+-${gap}+(?=${after})`, "gu"), " minus "],
    [new RegExp(`${spacedHyphen}(?<=${lone}[a-hs]${alone})${gap}+-${gap}+(?!${counted}|${alphabet})(?=${after})`, "gu"), " minus "],
    [new RegExp(`${spacedHyphen}(?<=${multiple})(?:(?=[^\\n]{0,60}${signs})|(?<=${signs}[^\\n]{0,60}))${gap}+-${gap}+(?=${after})`, "gu"), " minus "],
    [new RegExp(`${spacedHyphen}(?<=${number})${gap}+-${gap}+(?=[a-zα-ω]${alone}(?!${gap}\\p{L}{2})|\\d+(?:\\.\\d+)?${gap}*=)`, "gu"), " minus "],
    [/(?<!\s)\s+−\s+/g, " minus "],
    [new RegExp(`(?=[-−]\\.?\\d)(?<![\\p{L}\\p{N})\\]^_-]|[\\^_]\\{)(?<!${amount}${gap})(?<![)\\]]${gap})[-−]`, "gu"), "minus "],
    // y = -x
    [new RegExp(`(?=[-−])(?<=[=<>≤≥≈]${gap}*)[-−](?=${after})`, "gu"), "minus "],
  ];
})();

/** Words Kokoro gets wrong, and spellings it says right. Each was checked by ear. */
const PRONUNCIATIONS: Record<string, string> = {
  LLMs: "ell ell ems",
  LLM: "ell ell em",
  AI: "eigh eye",
  ML: "em ell",
  UI: "you eye",
  T3: "tee three",
  macOS: "mac oh ess",
  iOS: "eye oh ess",
  README: "read me",
  "vs.": "versus",
  vs: "versus",
};

/** Those words, longest first and whole words only. */
const MISPRONOUNCED = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${Object.keys(PRONUNCIATIONS).sort((a, b) => b.length - a.length).map((word) => word.replace(".", "\\.")).join("|")})(?![\\p{L}\\p{N}])`,
  "gu",
);

/** Whether [text] says anything: punctuation alone is what a recogniser writes for silence. */
export function hasWords(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}

/**
 * [text] with the words Kokoro mispronounces respelt. For its input only: never to show, and not for Chatterbox, which
 * says them right as they're written and gets some of these spellings wrong.
 */
export function pronounce(text: string): string {
  return text.replace(MISPRONOUNCED, (word) => PRONUNCIATIONS[word]);
}

/**
 * Plain prose, Markdown already taken out, with its notation in words. [power] says an exponent, given what's raised
 * ("2", "-3", "n+1"), for a host that can read maths; without it only simple ones are read well.
 */
export function spokenProse(text: string, { power = simplePower }: { power?: (exponent: string) => string } = {}): string {
  // A path in passing says just its file's name.
  let spoken = text.replace(/(?<!\S)(?:~|\.{1,2})?\/[^\s,;:)]+/g, (path) => placeName(path) ?? path);
  for (const [pattern, words] of MINUSES) spoken = spoken.replace(pattern, words);
  spoken = spoken
    // A dash after an amount, or an en dash between numbers, is a range. A hyphen between plain numbers may be a minus.
    .replace(/([£$€¥₹]\d+(?:[.,]\d+)*(?:k|m|bn)?)\s?[-–]\s?(?=[£$€¥₹]?\d)/g, "$1 to ")
    .replace(/(\d)\s?–\s?(?=\d)/g, "$1 to ")
    .replace(
      /(?<![\p{L}\p{N}])(-|−)?([£$€¥₹])\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(?:\s?(k|m|bn?|tn|thousand|million|billion|trillion)\b)?/giu,
      (_, minus: string | undefined, symbol: string, whole: string, fraction?: string, scale?: string) =>
        `${minus ? "minus " : ""}${amount(symbol, whole, fraction, scale)}`,
    )
    .replace(/\b(\d+)p\b/g, (written, count: string) => (RESOLUTIONS.has(count) ? written : count === "1" ? "1 penny" : `${count} pence`))
    .replace(/(\d)\s?%/g, "$1 percent")
    .replace(/(?<![\d.])(\d+(?:\.\d+)?)\s?(ms|s|min)\b/g, (written, count: string, unit: string, at: number, whole: string) => {
      // "1990s" is a decade, and so is "the 80s"; "15s" on its own is fifteen seconds.
      const decade = unit === "s" && !written.includes(" ") && (/^(?:1\d|20)\d0$/.test(count) || (/^\d0$/.test(count) && BEFORE_A_DECADE.test(whole.slice(0, at))));
      return decade ? written : `${count} ${UNITS[unit][count === "1" ? 0 : 1]}`;
    })
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻ⁿ]+/g, (raised) => `^{${[...raised].map((char) => RAISED[char]).join("")}}`)
    // Powers written in prose, such as "x^2" or "10^{-3}". The whole of "x^23" is the exponent. A base starts where its
    // run does, or at a bracket straight after an exponent, so a long run with no power in it is only read once.
    .replace(/(?:(?<![\p{L}\p{N})\]])|(?=[)\]])(?<=\^-?[\p{L}\p{N}.]+))([\p{L}\p{N})\]]+)\^(\{[^{}]*\}|-?[\p{L}\p{N}.]+)/gu, (written, base: string, exponent: string) => {
      const said = power(exponent.replace(/^\{|\}$/g, ""));
      return said ? `${base} ${said}` : written;
    })
    // A fraction on its own; dates and paths have more than one slash.
    .replace(/(?<![\d/.,])(\d+)\/(\d+)(?![\d/])/g, "$1 over $2")
    // Pictures in text, which Kokoro can't say. (Digits and # count as emoji too, but aren't pictures.)
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, "");
  for (const [pattern, words] of SYMBOLS) spoken = spoken.replace(pattern, words);
  return spoken;
}

/** A file's name for a path or URL, a site's name for a web address, or undefined if it's neither. */
export function placeName(text: string): string | undefined {
  const trimmed = text.trim();
  const url = /^https?:\/\/([^/\s]+)(\/\S*)?$/i.exec(trimmed);
  let name: string | undefined;
  if (url) name = url[1].replace(/^www\./, "");
  // A path, or something/like.this
  else if (/^(?:~|\.{0,2})\/\S+$/.test(trimmed) || /^(?=\S+\.\w{1,6}$).[^/]*\/(?!\.\w{1,6}$)/.test(trimmed)) {
    name = trimmed.replace(/(?<!\/)\/+$/, "").split("/").pop();
  }
  // Said as "spoken dot ts": a bare full stop would be a pause.
  return name?.replace(/(?<=\w)\.(?=\w)/g, " dot ") || undefined;
}

/** "£2.50" as "2 pounds 50", "£0.40" as "40 pence", "£1.5m" as "1.5 million pounds". */
function amount(symbol: string, whole: string, fraction: string | undefined, scale: string | undefined): string {
  const [one, many, small, smalls] = CURRENCIES[symbol];
  if (scale) return `${whole}${fraction ? `.${fraction}` : ""} ${SCALES[scale.toLowerCase()] ?? scale.toLowerCase()} ${many}`;
  const units = whole === "1" ? one : many;
  if (!fraction || /^0+$/.test(fraction)) return `${whole} ${units}`;
  // Only two digits count the small unit; "£1.5" is one and a half pounds.
  if (fraction.length !== 2) return `${whole}.${fraction} ${many}`;
  const count = String(Number(fraction));
  if (/^0+$/.test(whole)) return `${count} ${count === "1" ? small : smalls}`;
  return `${whole} ${units} ${count}`;
}

/** "squared", "cubed", or "to the power of" whatever it is. */
function simplePower(exponent: string): string {
  if (exponent === "2") return "squared";
  if (exponent === "3") return "cubed";
  return `to the power of ${exponent.replace(/^-/, "minus ")}`;
}
