---
description: Install voice-engines and its Python packages, say a sentence, write one down and put a conversation together.
---

# Getting started

## Install

Requires Node 22 or later, ESM only, and Python 3.10 to 3.13.

::: code-group

```sh [macOS and Linux]
npm install voice-engines
python3 -m venv venv
venv/bin/python3 -m pip install -r node_modules/voice-engines/requirements.txt
```

```powershell [Windows]
npm install voice-engines
py -m venv venv
venv\Scripts\python.exe -m pip install -r node_modules\voice-engines\requirements.txt
```

:::

The models run in Python and Swift processes that the library starts for you. You pass it the path of the Python to use. The examples here use `venv/bin/python3`; on Windows, use `venv/Scripts/python.exe`.

::: warning What works on your machine
**Speech to text and turn taking only work on an Apple silicon Mac.** On Windows, Linux and Intel Macs you can use text to speech, which hasn't been tested there yet. See [what runs where](/models/platforms#what-runs-where).
:::

## Say something

```ts
import { writeFile } from "node:fs/promises";
import { Kokoro } from "voice-engines";

const kokoro = new Kokoro({ python: "venv/bin/python3" });

const wav = await kokoro.speak({ text: "Hello from your own machine.", voice: "af_heart" });
await writeFile("hello.wav", wav); // 24 kHz, 16-bit mono

await kokoro.stop();
```

The first run downloads the model, about 340 MB on an Apple silicon Mac.

## Write something down

This and the next part need an Apple silicon Mac.

```ts
import { Recognizer } from "voice-engines";

const recognizer = new Recognizer({ python: "venv/bin/python3", log: console.error });
await recognizer.warm();

const { text } = await recognizer.transcribe(pcm); // raw 16 kHz, 16-bit mono samples
```

The first time, Whisper downloads (1.6 GB) and does the work, while the faster Parakeet Ultra is downloaded and built in the background. That takes a few minutes, and needs Xcode's command line tools (`xcode-select --install`).

## Hold a conversation

A `Listener` hears one conversation. It takes microphone audio as it comes, and says when the person starts talking, pauses and finishes. This puts the three parts together, with `openMic`, `answer` and `play` standing for your own app:

```ts
import { installListener, Kokoro, Listener, pcmOf, Recognizer } from "voice-engines";

const python = "venv/bin/python3";
const recognizer = new Recognizer({ python });
const kokoro = new Kokoro({ python });
await Promise.all([recognizer.warm(true), kokoro.warm(), installListener()]);

let turn: Buffer[] = [];
let piece = 0;

const listener = new Listener({
  python,
  on: {
    ready: () => openMic((pcm) => {
      turn.push(pcm);
      listener.audio(pcm); // raw 16 kHz, 16-bit mono
    }),
    speech: () => {}, // they started talking: stop playing the reply
    pause: () => {}, // they stopped, perhaps for breath
    aside: () => {
      // It was only the reply's echo.
      turn = [];
      listener.endTurn();
    },
    over: async () => {
      // They've finished. Take the turn first, so what's heard next starts a new one.
      const said = Buffer.concat(turn);
      turn = [];
      listener.endTurn();

      const { text } = await recognizer.transcribe(said, { fast: true });
      const reply = await answer(text);
      const wav = await kokoro.speak({ text: reply, voice: "af_heart" });

      const id = ++piece;
      listener.says(id, reply);
      listener.reply(id, pcmOf(wav)); // so its echo can be recognised
      play(wav, { onStart: () => listener.playing(id), onStop: () => listener.quiet() });
    },
    failed: console.error,
  },
});
```

`openMic` should ask for the browser's or system's own echo cancellation too. The listener adds to it rather than replacing it.

## Try it without a microphone

The [examples](https://github.com/agmada-asa/voice-engines/tree/main/examples) each run on a file: `speak.ts` makes one, `transcribe.ts` writes it down, and `turns.ts` plays it to a listener and prints what happens.

## What it leaves to you

voice-engines covers the speech. The microphone, the speaker, the agent that answers, queueing and caching speech, and the interface all stay in your app.

## Next steps

- [Turn taking](/guide/turn-taking), for what each event means
- [Echo and cutting in](/guide/echo), if replies play through a speaker
- [Processes and failures](/guide/processes), for shutdown and errors
