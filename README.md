# voice-engines

[![npm](https://img.shields.io/npm/v/voice-engines)](https://www.npmjs.com/package/voice-engines)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-blue)](LICENSE)

**Local speech to text, turn taking and text to speech for Node apps.**

A spoken conversation has parts that are hard to get right: writing words down quickly, knowing when someone has finished talking, not mistaking the reply's own echo for them, and a voice that pauses where a reader would. voice-engines does those with models that run on your own machine. Once they're downloaded, nothing is sent to a cloud service.

**[Read the documentation and hear the voices](https://voice-engines.allenasa.com/)**

```ts
import { Kokoro, Recognizer } from "voice-engines";

const python = "venv/bin/python3"; // with requirements.txt installed

const kokoro = new Kokoro({ python });
const wav = await kokoro.speak({ text: "What would you like to know?", voice: "af_heart" });

const recognizer = new Recognizer({ python });
await recognizer.warm();
const { text } = await recognizer.transcribe(pcm); // raw 16 kHz, 16-bit mono samples
```

## What you get

- **Quick speech to text.** Parakeet Ultra writes down a sentence in about 0.05 seconds on an Apple silicon Mac. Whisper takes over when it isn't sure, or doesn't know the language.
- **Turn taking.** Events for when someone starts, pauses and finishes, judged from how the sentence sounds as well as the silence after it.
- **Echo handling.** The reply coming back through the microphone is recognised and ignored, while a real interruption still gets through.
- **A natural voice.** Kokoro speaks each piece of a reply almost at once, and Chatterbox takes longer and sounds more like a person. The silence around each piece is cut so that they play as one reading.
- **Written text to spoken words.** "£2.50", "3/4", "x²" and "→" are put into words first. This part also runs in a browser.
- **Models that look after themselves.** Each loads when it's first needed, unloads after ten idle minutes, restarts after a failure and stops with your app.

## What's in it

| Part | What it does | Models |
| --- | --- | --- |
| **`Recognizer`** | Speech to text, with live captions | Parakeet Ultra, Whisper large-v3-turbo |
| **`Listener`** | Turn taking and echo, one per conversation | Silero VAD, Smart Turn v3.2 |
| **`Kokoro`** | Quick text to speech, in American and British voices | Kokoro-82M |
| **`Chatterbox`** | More lifelike text to speech, in two voices | Chatterbox Turbo |
| **`voice-engines/text`** | Written text to spoken words | None |

## What works where

| | Apple silicon Mac | Windows, Linux, Intel Mac |
| --- | --- | --- |
| **Speech to text** | Yes | No |
| **Turn taking and echo** | Yes | No |
| **Text to speech** | Yes, on the GPU | `Kokoro` only, on the CPU, and not tested there yet |
| **Written text to spoken words** | Yes | Yes, and in browsers |

So on Windows it can talk but not listen. `Recognizer.supported` tells your app which it is.

## Install

Requires Node 22 or later, ESM only, and Python 3.10 to 3.13.

```sh
npm install voice-engines
python3 -m venv venv
venv/bin/python3 -m pip install -r node_modules/voice-engines/requirements.txt
```

On Windows, use `py -m venv venv` and `venv\Scripts\python.exe` instead.

Models download the first time they're used: about 600 MB for Parakeet Ultra, 1.6 GB for Whisper, 350 MB for Kokoro, 710 MB for Chatterbox and 11 MB for listening. See [Platforms and downloads](https://voice-engines.allenasa.com/models/platforms).

Next, follow [Getting started](https://voice-engines.allenasa.com/guide/getting-started), which puts the parts together into a conversation.

There are runnable [examples](examples) that speak, transcribe a file and split a recording into turns.

## For coding agents

- To have your agent set it up, point it at [Set up with a coding agent](https://voice-engines.allenasa.com/guide/agent-setup.md).
- The [voice-engines skill](skills/voice-engines/SKILL.md) gives Claude Code and other agents the core pattern and the mistakes to avoid. Copy the folder into `.claude/skills/`.
- The npm package includes the docs as Markdown, the examples and the skill, so an agent can read them in `node_modules/voice-engines/`.
- The whole docs site is in [llms-full.txt](https://voice-engines.allenasa.com/llms-full.txt).

## What it leaves to you

voice-engines covers the speech only. The microphone, the speaker, the agent that answers, queueing and caching speech, and the interface all stay in your app.

## Project status

voice-engines is pre-1.0, so the API may change between minor versions. Bugs and requests go in [GitHub Issues](https://github.com/agmada-asa/voice-engines/issues).

This is an independent project, not affiliated with or endorsed by the makers of the models.

## Credits

Parakeet Ultra's Core ML model is by [FluidInference](https://huggingface.co/FluidInference/parakeet-ultra-coreml), from Moondream's and NVIDIA's work, under CC BY 4.0. **Credit it if your app uses it.** It runs through [FluidAudio](https://github.com/FluidInference/FluidAudio).

Thanks also to [Whisper](https://github.com/openai/whisper), [MLX](https://github.com/ml-explore/mlx-examples), [Silero VAD](https://github.com/snakers4/silero-vad), [Smart Turn](https://github.com/pipecat-ai/smart-turn), [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M) and [Chatterbox](https://github.com/resemble-ai/chatterbox).

## Licence

[MIT](LICENSE). The models have [their own licences](https://voice-engines.allenasa.com/models/overview).
