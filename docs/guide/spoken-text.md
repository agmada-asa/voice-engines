---
description: Putting prices, fractions, powers and symbols into words before they're spoken, in Node or a browser.
---

# Written text to spoken words

A speech model reads the characters it's given, so "£2.50", "x²" and "→" come out wrong or not at all. `voice-engines/text` puts them into words first.

<llm-exclude>

Try it. This runs the library in the page:

<SpokenText />

</llm-exclude>

```ts
import { spokenProse } from "voice-engines/text";

spokenProse("It's £2.50, or ~40% off");
// "It's 2 pounds 50, or about 40 percent off"
```

It has no Node imports, so a browser can use it on its own.

## What it handles

| Written | Spoken |
| --- | --- |
| `£2.50`, `$5M`, `40p` | 2 pounds 50, 5 million dollars, 40 pence |
| `£10–£20`, `3–4` | 10 pounds to 20 pounds, 3 to 4 |
| `3/4`, `40%` | 3 over 4, 40 percent |
| `x²`, `10^-3` | x squared, 10 to the power of minus 3 |
| `x = -2`, `x - y` | x = minus 2, x minus y |
| `15s`, `200 ms` | 15 seconds, 200 milliseconds |
| `→`, `≤`, `≈5` | to, is less than or equal to, about 5 |
| `21°C` | 21 degrees Celsius |
| `e.g.`, `i.e.`, `etc.` | for example, that is, et cetera |
| `./src/text.ts` | text dot ts |

It leaves things alone when a symbol means something else: "the 80s" stays a decade, "1080p" stays a resolution and "TCP/IP" isn't "TCP or IP".

## The functions

- **`spokenProse(text, { power })`** does all of the above. It expects plain prose, so take Markdown out first. `power` lets an app that can read maths say exponents its own way.
- **`pronounce(text)`** respells the few words Kokoro gets wrong, such as "LLM" and "macOS". Use it last, on text that's only going to Kokoro, never on text you show. Chatterbox doesn't need it.
- **`placeName(text)`** gives the short name of a path or web address, or `undefined` if it's neither.
- **`hasWords(text)`** is whether there's anything to say. Punctuation alone is what a recogniser writes for silence.
