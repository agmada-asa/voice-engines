---
description: Steps for a coding agent that is adding voice-engines to someone's project, from checking the machine to a first test.
outline: [2, 3]
---

# Set up with a coding agent

You can ask the coding agent you already use to add voice-engines to your project. Paste this into Claude Code, Codex, Cursor or any agent that can read a web page and run commands:

```text
Add voice-engines to this project. Follow the steps at
https://voice-engines.allenasa.com/guide/agent-setup.md
The full docs are at
https://voice-engines.allenasa.com/llms-full.txt
```

The rest of this page is written for that agent.

## For agents

Work through these steps in order. Stop and ask the person where a step says so: the downloads are large, and recording someone's voice is their choice.

### 1. Check the project and the machine

- Node 22 or later: `node --version`.
- voice-engines is ESM only. The project needs `"type": "module"` in `package.json`, `.mjs` files, or a TypeScript setup that outputs ESM. If it's CommonJS, use `await import("voice-engines")` rather than converting the project.
- It starts processes, so it belongs in server-side or desktop code (Node, Electron's main process, a CLI). Only `voice-engines/text` runs in a browser.
- The platform: `node -p "process.platform + ' ' + process.arch"`. `Recognizer` and `Listener` need `darwin arm64`. On anything else, including Windows, tell the person that only text to speech will work and that it hasn't been tested there yet, and ask whether that's enough.
- If the app will run on other people's machines, ask which platforms. Check `Recognizer.supported` in the app and hide the microphone where it's `false`.
- Python 3.10 to 3.13: `python3 --version`, or `py --version` on Windows.
- For Parakeet Ultra, Xcode's command line tools: `xcode-select -p`. If they're missing, ask the person to run `xcode-select --install`. Whisper does the work without them.

### 2. Decide which parts it needs

| The app should | Use | Downloads |
| --- | --- | --- |
| Read text aloud | `Kokoro` | About 350 MB |
| Read text aloud, sounding more like a person, on Apple silicon Macs | `Chatterbox` | About 710 MB |
| Write down recordings or dictation | `Recognizer` | About 2.2 GB |
| Hold a spoken conversation | `Recognizer`, `Listener` and `Kokoro` | About 2.6 GB |

Tell the person how much will download, and ask before you start if they didn't expect it. Models already on the machine aren't downloaded again.

### 3. Install

```sh
npm install voice-engines
python3 -m venv venv
venv/bin/python3 -m pip install -r node_modules/voice-engines/requirements.txt
```

On Windows, make the environment with `py -m venv venv`, and use `venv/Scripts/python.exe` wherever these steps say `venv/bin/python3`.

Use the project's own package manager if it has a lockfile for one, and its own Python environment if it has one. Add `venv/` to `.gitignore`.

### 4. Test it

Say a sentence:

```sh
node --input-type=module -e '
import { Kokoro } from "voice-engines";
import { resolve } from "node:path";
const kokoro = new Kokoro({ python: "venv/bin/python3", log: console.error });
await kokoro.speakTo(resolve("hello.wav"), { text: "Hello from your own machine.", voice: "af_heart" });
await kokoro.stop();
'
```

If the project needs speech to text, write it back down. `afconvert` comes with macOS:

```sh
afconvert -f WAVE -d LEI16@16000 -c 1 hello.wav hello-16k.wav
node --input-type=module -e '
import { readFileSync } from "node:fs";
import { pcmOf, Recognizer } from "voice-engines";
const recognizer = new Recognizer({ python: "venv/bin/python3", log: console.error });
await recognizer.warm();
console.log((await recognizer.transcribe(pcmOf(readFileSync("hello-16k.wav")))).text);
await recognizer.stop();
'
rm hello.wav hello-16k.wav
```

The first run of each downloads its model, so allow several minutes.

Whisper does the work here until Parakeet Ultra is installed. A short script can end before that finishes, so install it on its own and wait. It takes a few minutes:

```sh
node --input-type=module -e '
import { Ultra } from "voice-engines";
console.log(await new Ultra({ log: console.error }).install() ? "installed" : "not installed");
'
```

### 5. Wire it into the app

Follow the patterns in [Getting started](https://voice-engines.allenasa.com/guide/getting-started.md). The ones that are easy to get wrong:

- **One `Recognizer` and one `Kokoro` for the life of the app**, and one `Listener` per conversation.
- **Audio in is raw 16 kHz, 16-bit mono.** Kokoro's audio out is 24 kHz. `pcmOf(wav)` takes off a WAV header but doesn't change the rate.
- **Call `endTurn()` after every `over` and `aside`**, before anything slow.
- **Tell the listener about the reply** (`says`, `reply`, `playing`, `quiet`) if it plays through a speaker, or the app will hear itself. See [Echo and cutting in](https://voice-engines.allenasa.com/guide/echo.md).
- **Ask for `echoCancellation: true`** when a browser opens the microphone.
- **Turn the microphone off** when a dictation is sent or stopped.
- **Stop the models on shutdown** with `stop()`, or `killNow()` if the app can't wait.

### 6. Before you finish

- If the app uses `Recognizer`, tell the person that Parakeet Ultra's licence (CC BY 4.0) asks for credit. See [Models and licences](https://voice-engines.allenasa.com/models/overview.md).
- Tell them which parts are set up, what was downloaded, and where the models are created in their code.

## Docs for agents

- **In the package.** `node_modules/voice-engines/` has these docs as Markdown in `docs/`, programs that run in `examples/`, and doc comments on every type in `dist/*.d.ts`. They match the installed version, so prefer them.
- **A skill.** [skills/voice-engines/SKILL.md](https://github.com/agmada-asa/voice-engines/blob/main/skills/voice-engines/SKILL.md) gives an agent the core pattern and the rules that are easy to get wrong. For Claude Code, copy the `skills/voice-engines` folder into the project's `.claude/skills/`. Other agents that read Agent Skills take the same folder.
- [llms.txt](https://voice-engines.allenasa.com/llms.txt): an index of every page.
- [llms-full.txt](https://voice-engines.allenasa.com/llms-full.txt): all the docs in one file.
- Add `.md` to any page's address for its Markdown, such as [this page](https://voice-engines.allenasa.com/guide/agent-setup.md).
