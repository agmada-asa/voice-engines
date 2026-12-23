---
description: Speaking text with Kokoro, choosing a voice, playing long replies in pieces and caching speech.
---

# Text to speech

Runs on the GPU of an Apple silicon Mac, and on the CPU on Windows, Linux and Intel Macs, where it hasn't been tested yet.

```ts
import { Kokoro } from "voice-engines";

const kokoro = new Kokoro({ python, voice: "bf_emma" });
await kokoro.warm();

const wav = await kokoro.speak({ text: "Good morning.", voice: "bf_emma", speed: 1.1 });
```

`speak` returns a 24 kHz, 16-bit mono WAV. `speakTo(path, speech)` writes it to a file at an absolute path instead. The `voice` in the constructor is the one it warms up in, so its first sentence isn't slow.

## Voices

Use any of Kokoro's English voice ids. Those starting with `a` are American and those starting with `b` are British, which also get British pronunciations.

| Accent | Voices |
| --- | --- |
| American | `af_heart`, `af_alloy`, `af_aoede`, `af_bella`, `af_jessica`, `af_kore`, `af_nicole`, `af_nova`, `af_river`, `af_sarah`, `af_sky`, `am_adam`, `am_echo`, `am_eric`, `am_fenrir`, `am_liam`, `am_michael`, `am_onyx`, `am_puck` |
| British | `bf_alice`, `bf_emma`, `bf_isabella`, `bf_lily`, `bm_daniel`, `bm_fable`, `bm_george`, `bm_lewis` |

Kokoro has voices for other languages too, but voice-engines only gives it English pronunciations.

## Long replies

Speak a reply a sentence or so at a time, and play each piece as it's ready. The first words then start almost straight away, however long the reply is.

The silence around each piece is cut to a natural pause: longer after a sentence, shorter after a clause. Played back to back, the pieces sound like one reading, so don't add gaps of your own.

One piece is made at a time, in the order you ask. Which piece matters most, and dropping the rest when someone cuts in, are up to your app.

## Notation and Markdown

Kokoro reads the characters it's given. Take out any Markdown, then put prices, fractions and symbols into words:

```ts
import { pronounce, spokenProse } from "voice-engines";

await kokoro.speak({ text: pronounce(spokenProse("It costs £2.50.")), voice: "af_heart" });
```

See [Written text to spoken words](/guide/spoken-text).

## Caching

If you keep speech to play again, include `KOKORO_VERSION` in the key along with the text, voice and speed. It changes when the same text would come out sounding different.
