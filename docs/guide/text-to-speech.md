---
description: Speaking text with Kokoro or Chatterbox, choosing a voice, playing long replies in pieces and caching speech.
---

# Text to speech

There are two engines, used the same way:

| | `Kokoro` | `Chatterbox` |
| --- | --- | --- |
| Sounds | Clear and steady | More like a person, and a little different each time |
| A 5 second sentence takes | About 0.3 seconds | About 1.4 seconds |
| Memory while loaded | About 0.7 GB | About 1 GB |
| Voices | 27, American and British | 2: a young English man and an older American man |
| Runs on | Any computer, though it hasn't been tested on Windows, Linux or an Intel Mac | Apple silicon Macs only |

The times and memory are from an M3 Pro.

```ts
import { Kokoro } from "voice-engines";

const kokoro = new Kokoro({ python, voice: "bf_emma" });
await kokoro.warm();

const wav = await kokoro.speak({ text: "Good morning.", voice: "bf_emma", speed: 1.1 });
```

`speak` returns a 24 kHz, 16-bit mono WAV. `speakTo(path, speech)` writes it to a file at an absolute path instead. The `voice` in the constructor is the one it warms up in, so its first sentence isn't slow.

## Kokoro's voices

Use any of Kokoro's English voice ids. Those starting with `a` are American and those starting with `b` are British, which also get British pronunciations.

| Accent | Voices |
| --- | --- |
| American | `af_heart`, `af_alloy`, `af_aoede`, `af_bella`, `af_jessica`, `af_kore`, `af_nicole`, `af_nova`, `af_river`, `af_sarah`, `af_sky`, `am_adam`, `am_echo`, `am_eric`, `am_fenrir`, `am_liam`, `am_michael`, `am_onyx`, `am_puck` |
| British | `bf_alice`, `bf_emma`, `bf_isabella`, `bf_lily`, `bm_daniel`, `bm_fable`, `bm_george`, `bm_lewis` |

Kokoro has voices for other languages too, but voice-engines only gives it English pronunciations.

## Chatterbox

```ts
import { Chatterbox } from "voice-engines";

if (Chatterbox.supported) {
  const chatterbox = new Chatterbox({ python, voice: "young" });
  const wav = await chatterbox.speak({ text: "Good morning.", voice: "young" });
}
```

| Voice | Who it sounds like |
| --- | --- |
| `young` | An English man in his early twenties, upbeat and casual |
| `american` | An American man in his fifties, deep and measured |

Both voices were made up with a voice design model, so they aren't anyone's. `CHATTERBOX_VOICES` lists them.

It has no `speed`, and it reads a line slightly differently each time. Every piece comes out equally loud. Text over 300 characters is said in parts and joined, sooner if it's full of numbers, so asking for a sentence at a time gets you the first words sooner.

In a long list of numbers it can repeat or misread one. Kokoro is the better choice for those.

## Long replies

Speak a reply a sentence or so at a time, and play each piece as it's ready. The first words then start almost straight away, however long the reply is.

The silence around each piece is cut to a natural pause: longer after a sentence, shorter after a clause. Played back to back, the pieces sound like one reading, so don't add gaps of your own.

One piece is made at a time, in the order you ask. Which piece matters most, and dropping the rest when someone cuts in, are up to your app.

## Notation and Markdown

Both read the characters they're given. Take out any Markdown, then put prices, fractions and symbols into words:

```ts
import { pronounce, spokenProse } from "voice-engines/text";

const text = spokenProse("An LLM costs £2.50.");
await kokoro.speak({ text: pronounce(text), voice: "af_heart" });
await chatterbox.speak({ text, voice: "young" });
```

`pronounce` is only for Kokoro. Chatterbox already says those words right, and gets some of the respellings wrong.

See [Written text to spoken words](/guide/spoken-text).

## Caching

If you keep speech to play again, include `KOKORO_VERSION` or `CHATTERBOX_VERSION` in the key, along with the text, voice and speed. It changes when the voices come out sounding different.
