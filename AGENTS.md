# Working on voice-engines

This file is for coding agents working on the library itself. If you're using the library in another project, read [skills/voice-engines/SKILL.md](skills/voice-engines/SKILL.md) instead.

A TypeScript library (Node 22+, ESM only) that runs local speech models in long-lived worker processes. Pre-1.0, and [on npm](https://www.npmjs.com/package/voice-engines). The [README](README.md) says what it does and needs.

## Layout

- `src/line-worker.ts`: one worker process and its life: start, requests by id, deadlines, idle shutdown, restart. Knows nothing about speech.
- `src/recognizer.ts`: which recogniser writes the words, over `src/ultra.ts` (Parakeet Ultra: download, build, run) and `src/whisper.ts`.
- `src/listener.ts`: one conversation's listening worker. `src/gate.ts` decides what its events mean, and `src/other-voices.ts` tracks which audio wasn't the caller's.
- `src/reply-words.ts`: telling echo by its words, for what the worker can't tell by its sound.
- `src/speaker.ts`: what the text to speech engines share. `src/kokoro.ts` and `src/chatterbox.ts` are the engines. `src/text.ts`: written text into spoken words; no Node imports, since browsers use it.
- `src/files.ts`: where models and built workers live, and downloads.
- `workers/`: the processes. `ears_worker.py` listens, `whisper_worker.py`, `kokoro_worker.py` and `chatterbox_worker.py` run models, `ultra-worker/` is Swift. Each file's header is its protocol (`speaking.py`'s, for the two that speak): change both sides together. `voices/` has Chatterbox's voices.
- `docs/`: the VitePress site, with its own `package.json`. It also ships in the npm package as Markdown.
- `examples/`: small programs that run, type-checked against `src` by `npm run typecheck`.
- `skills/voice-engines/`: an Agent Skill for people using the library.
- `scripts/voice-samples.ts`: makes the voices on the docs home page. `scripts/chatterbox-voice.py`: makes a Chatterbox voice from a recording.

## Commands

```sh
npm test            # no models needed
npm run typecheck
npm run build
VOICE_ENGINES_PYTHON=… npm run test:live   # real models, about 40 s once they're downloaded
cd docs && npm ci && npm run build         # docs site, including llms.txt
```

Run `npm test` and `npm run typecheck` before every commit, and the live tests for any change to a worker, the gate or the recogniser.

## Rules

- **The numbers in `ears_worker.py` were measured**, and its comments say on what. Change one only with a new measurement, and update the comment.
- **Never log anyone's words**, only what went wrong.
- **Audio on disk is private and brief**: a 0600 file in a private folder, removed as soon as it's been read.
- **Changing how Kokoro or Chatterbox sounds bumps `KOKORO_VERSION` or `CHATTERBOX_VERSION`**, so hosts don't replay speech cached before it.
- **Changing the Swift worker rebuilds it on every user's Mac**, because its file name is a hash of its sources. Comment-only edits count.
- Leave queueing, caching, prompts and interface copy to the host.
- **Docs move with the code.** A change to behaviour or options updates the page in `docs/` that describes it, the README if it's there, and the skill if it changes a rule.
- Write docs and comments in plain English.
