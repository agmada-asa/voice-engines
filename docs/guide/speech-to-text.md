---
description: How Recognizer writes speech down with Parakeet Ultra and Whisper, its options, live captions and languages.
---

# Speech to text

Works on Apple silicon Macs only. `Recognizer.supported` is `false` on Windows, Linux and Intel Macs.

```ts
import { Recognizer } from "voice-engines";

const recognizer = new Recognizer({ python, log: console.error });
await recognizer.warm();

const { text, language } = await recognizer.transcribe(pcm);
```

Audio is raw 16 kHz, 16-bit mono samples, with no WAV header. `pcmOf(wav)` takes the samples out of a WAV file that's already in that format.

## Two recognisers

**Parakeet Ultra** goes first. It runs on the Neural Engine and writes down a sentence in about 0.05 seconds.

**Whisper large-v3-turbo** is slower, at around 0.7 seconds, but better with unusual names, and it knows about a hundred languages. It takes about 2.5 GB of memory while it's loaded, and 3 GB during a long recording. It takes over when:

- Parakeet Ultra isn't sure of its words, or heard none
- it heard a single word that isn't an everyday one such as "stop" or "yes"
- the language you gave isn't one it knows
- it isn't installed yet, is still loading, or fails

`transcribe` rejects only if both fail. `log` says when Whisper took over and why, never the words themselves.

## Getting ready

`warm()` resolves once something can hear speech. The first time, it also starts installing Parakeet Ultra in the background, and Whisper does everything until that's done.

Pass `warm(true)` for a live conversation. It loads Whisper as well, so that a doubtful "stop" doesn't wait seconds for a model to load.

## Options

```ts
await recognizer.transcribe(pcm, {
  language: "en",
  prompt: "Dijkstra, Bellman-Ford",
  segments: true,
  fast: true,
});
```

| Option | What it does |
| --- | --- |
| `language` | The language spoken, as an ISO 639-1 code, when you know it. |
| `prompt` | Names and terms to expect. Only Whisper can use it, so a word Parakeet Ultra is sure of isn't corrected. |
| `segments` | Adds each sentence and word with its start and end, in seconds. |
| `fast` | One Whisper pass with no retries. Use it in conversation, where a late answer is worse than a slightly doubtful one. |

## Captions while someone's talking

`caption(pcm)` writes down speech that isn't finished yet. Call it every so often with the turn's audio so far:

```ts
if (recognizer.live) {
  const words = await recognizer.caption(Buffer.concat(turn));
  if (words) show(words);
}
```

It only uses Parakeet Ultra, so it returns `undefined` when that isn't loaded, and an empty string when there's nothing worth showing. Use `transcribe` for the final words.

## Languages

Parakeet Ultra knows 25 European languages: `ULTRA_LANGUAGES` lists them. For anything else, pass `language` so Whisper is used straight away.

## Your audio

Audio is written to a file only the current user can read, and removed as soon as it's been transcribed. It never leaves the machine.
