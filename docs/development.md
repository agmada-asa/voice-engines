---
description: Running voice-engines' unit and live tests, and building this docs site.
---

# Development

```sh
git clone https://github.com/agmada-asa/voice-engines
cd voice-engines && npm install
npm test            # no models needed
npm run typecheck
```

## Live tests

These run the real models on speech made with macOS's `say`, so they need an Apple silicon Mac:

```sh
python3 -m venv venv
venv/bin/python3 -m pip install -r requirements.txt
VOICE_ENGINES_PYTHON=venv/bin/python3 npm run test:live
```

They take about 40 seconds once the models are downloaded, and check that:

- what Kokoro and Chatterbox speak is written back down correctly
- short questions and commands are written down correctly
- Whisper finds the language itself, and times each word
- a reply's echo isn't taken for a person, at three loudnesses and delays, or when its audio comes late
- someone cutting in is heard, with and without an echo

Run them for any change to a worker, the gate or the recogniser. The numbers in `workers/ears_worker.py` were measured, so change one only with a new measurement.

## Documentation

The docs site is built with [VitePress](https://vitepress.dev) from the `docs` folder, which has its own dependencies. A push to `main` that changes it deploys to GitHub Pages.

```sh
cd docs && npm ci
npm run dev
```

The voices on the home page are made by the library. To make them again:

```sh
VOICE_ENGINES_PYTHON=venv/bin/python3 node --import tsx scripts/voice-samples.ts
```

## Chatterbox's voices

`scripts/chatterbox-voice.py` turns 10 to 15 seconds of someone speaking into a voice in `workers/voices`. Add its name to `CHATTERBOX_VOICES` in `src/chatterbox.ts` too. Only use a voice you have the right to.

## Licence

[MIT](https://github.com/agmada-asa/voice-engines/blob/main/LICENSE)
