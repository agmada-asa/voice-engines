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

/** Symbols Kokoro skips or names literally, and what a reader would say. */
const SYMBOLS: [RegExp, string][] = [
  [/\s*(?:→|⟶|->)\s*/g, " to "],
  [/\s*(?:⇒|=>)\s*/g, " implies "],
  [/\s*⇔\s*/g, " if and only if "],
  [/\s+∈\s+/g, " is in "],
  [/\s+(?:<=|≤)\s+/g, " is less than or equal to "],
  [/\s+(?:>=|≥)\s+/g, " is greater than or equal to "],
  [/\s+(?:!=|≠)\s+/g, " is not equal to "],
  [/\s+<\s+/g, " is less than "],
  [/\s+>\s+/g, " is greater than "],
  [/~\s?(?=\d)/g, "about "],
  [/≈\s?/g, "about "],
  [/\s*°C\b/g, " degrees Celsius"],
  [/\s*°F\b/g, " degrees Fahrenheit"],
  [/\s*°/g, " degrees"],
  [/(?<!&)\s*&\s*(?!&)/g, " and "],
  // A dash between words is a pause. Beside a number or a lone letter it may be a minus.
  [/\s*—\s*|(?<=\p{L}{2}|["'”’)\]])\s+[-–]\s+(?=\p{L}{2}|["'“‘([])/gu, ", "],
  // Before a number that doesn't follow another one, or after a lone letter as in "x - 1", it is a minus. Chatterbox
  // would skip it and say something else.
  [/(?<![\p{L}\p{N})\]-])(?<![\p{N})\]]\s)[-−](?=\.?\d)/gu, "minus "],
  [/(?<=(?<![\p{L}\p{N}'’])[a-z])\s+[-−]\s+(?=\d|[b-z](?![\p{L}\p{N}'’]))|\s+−\s+/gu, " minus "],
  [/(?<!\+)\s*\+\s*(?=\d)/g, " plus "],
  [/(\d)\s?×\s?(?=\d)/g, "$1 by "],
  [/\be\.g\.(?=\s|,|$)/gi, "for example"],
  [/\bi\.e\.(?=\s|,|$)/gi, "that is"],
  [/\betc\./gi, "et cetera."],
  [/\band\/or\b/g, "and or"],
  // "read/write", but not "TCP/IP" or "I/O".
  [/(?<=\p{Ll}{2})\/(?=\p{Ll}{2})/gu, " or "],
];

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
  let spoken = text
    // A path in passing says just its file's name.
    .replace(/(?<!\S)(?:~|\.{1,2})?\/[^\s,;:)]+/g, (path) => placeName(path) ?? path)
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
    // Powers written in prose, such as "x^2" or "10^{-3}". The whole of "x^23" is the exponent.
    .replace(/([\p{L}\p{N})\]]+)\^(\{[^{}]*\}|-?[\p{L}\p{N}.]+)/gu, (written, base: string, exponent: string) => {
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
  else if (/^(?:~|\.{0,2})\/\S+$/.test(trimmed) || /^\S+\/\S+\.\w{1,6}$/.test(trimmed)) {
    name = trimmed.replace(/\/+$/, "").split("/").pop();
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
