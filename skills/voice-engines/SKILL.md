---
name: voice-engines
description: Use when writing or changing code that uses the voice-engines npm package for local speech to text, turn taking, echo handling or text to speech in a Node app, or when adding it to a project. Covers setup, the Recognizer, Listener, Kokoro and Chatterbox classes, audio formats, failures and the mistakes that are easy to make.
---

# voice-engines

voice-engines runs speech models on the user's own machine from a Node app: `Recognizer` (speech to text), `Listener` (who's talking and when they've finished) `Kokoro` (quick text to speech) and `Chatterbox` (slower and more lifelike, with the same methods). `voice-engines/text` turns written notation into spoken words.

## Where the docs are

Read these before guessing at an API. Prefer the copy in `node_modules`, which matches the installed version.

- `node_modules/voice-engines/docs/`: the user docs as Markdown (`guide/`, `models/`, `reference/`). Links like `/guide/echo` mean `docs/guide/echo.md`.
- `node_modules/voice-engines/dist/*.d.ts`: every type, with doc comments.
- `node_modules/voice-engines/examples/`: `speak.ts`, `transcribe.ts` and `turns.ts`, which run on files.
- Online: https://voice-engines.allenasa.com/llms-full.txt (all docs in one file).

## Adding it to a project

Follow https://voice-engines.allenasa.com/guide/agent-setup.md (also `docs/guide/agent-setup.md` in the package). In short: Node 22+, ESM only, server-side only; `npm install voice-engines`; a Python 3.10 to 3.13 environment with its `requirements.txt` installed. `Recognizer`, `Listener` and `Chatterbox` only work on an Apple silicon Mac. On Windows, Linux and Intel Macs only `Kokoro` and `voice-engines/text` run, and `Kokoro` hasn't been tested there yet.

Leave these to the person, and ask:

- Downloading gigabytes of models, if they didn't expect it.
- Installing Xcode's command line tools (`xcode-select --install`).
- Recording their voice to test with. Use macOS's `say` instead.

## The core pattern

```ts
import { installListener, Kokoro, Listener, pcmOf, Recognizer } from "voice-engines";

const recognizer = new Recognizer({ python });
const kokoro = new Kokoro({ python });
await Promise.all([recognizer.warm(true), kokoro.warm(), installListener()]);

const listener = new Listener({
  python,
  on: {
    ready: () => startMic((pcm) => { turn.push(pcm); listener.audio(pcm); }),
    speech: () => stopReply(),
    pause: () => {},
    aside: () => { turn = []; listener.endTurn(); },
    over: async () => {
      const said = Buffer.concat(turn);
      turn = [];
      listener.endTurn(); // before anything slow
      const { text } = await recognizer.transcribe(said, { fast: true });
      await reply(text); // for each piece: says(id, text), reply(id, pcmOf(wav)), playing(id)
    },
    failed: (error) => restart(error),
  },
});
```

## Rules that are easy to get wrong

- **Audio in is raw 16 kHz, 16-bit mono. Speech out is 24 kHz.** `pcmOf(wav)` removes a WAV header and doesn't resample. `listener.reply()` takes the 24 kHz samples as they are.
- **Keep one `Recognizer` and one `Kokoro`** for the app's lifetime, and one `Listener` per conversation. Call `listener.close()` when it ends.
- **Check `Recognizer.supported`** before using `Recognizer` or `Listener`, and `Chatterbox.supported` before `Chatterbox`, in an app that also runs on Windows, Linux or Intel Macs.
- **On Windows the environment's Python is `venv/Scripts/python.exe`**, not `venv/bin/python3`.
- **Call `endTurn()` after every `over` and `aside`.**
- **Echo needs telling.** If the reply plays through a speaker, call `says`, `reply`, `playing` and `quiet`, and drop a turn when `echoed(text, from)` is true. Also ask the browser for `echoCancellation: true`.
- **Reply ids go up** through the conversation. Never reuse one.
- **`from` is in samples, not seconds**, counted from the listener's first audio.
- **`speech` can come up to 0.9 s late** while a reply plays. Keep the last couple of seconds of audio.
- **Speak long replies a sentence at a time**, and don't add gaps between pieces.
- **Run text through `pronounce(spokenProse(text))`** before Kokoro, with Markdown already removed. Never show the result of `pronounce`. For Chatterbox, use `spokenProse(text)` alone: `pronounce`'s respellings are Kokoro's, and Chatterbox misreads some.
- **Never log what people say.** The library's own `log` doesn't.
- **Branch on `WorkerError.kind`** (`missing`, `loading`, `timeout`, `stopped`, `failed`), not on messages.
- **Parakeet Ultra's licence asks for credit** in an app that uses `Recognizer`.

## What it doesn't do

The microphone, the speaker, the agent that answers, queueing and caching speech, and the interface are the app's job.
