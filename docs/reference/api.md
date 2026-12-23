---
description: Every class, function, option and type that voice-engines exports.
---

# Public API

Import everything from `voice-engines`. The text functions are also in `voice-engines/text`, which works in a browser.

## `Recognizer`

Speech to text. See the [guide](/guide/speech-to-text).

`new Recognizer({ python, log, ultra, whisper })`. Only `python` is needed. Pass your own `Ultra` or `Whisper` to change their settings.

| Member | What it does |
| --- | --- |
| `Recognizer.supported` | Whether `Recognizer` and `Listener` work on this machine: `true` on Apple silicon Macs only. |
| `warm(call?)` | Resolves once something can hear speech. `true` loads Whisper as well. |
| `transcribe(pcm, options?)` | Writes down raw 16 kHz, 16-bit mono samples. Resolves to `Heard`. |
| `caption(pcm)` | Quick words for unfinished speech, or `undefined` if Parakeet Ultra isn't loaded. |
| `live` | Whether `caption` can answer now. |
| `stop()`, `killNow()` | Ends the models' processes, after what they're doing or at once. |

`HearOptions`: `language`, `prompt`, `segments`, `fast`.

`Heard`: `text`, `language` and `segments`. Each `Segment` has `start`, `end`, `text` and `words`, and each `Word` has `start`, `end` and `text`. Times are in seconds.

## `Listener`

Turn taking for one conversation. See [Turn taking](/guide/turn-taking) and [Echo and cutting in](/guide/echo).

`new Listener({ python, on, dir, threshold, maxSilenceMs, waitMs, log })`. `python` and `on` are needed.

| Method | What it does |
| --- | --- |
| `audio(pcm)` | Microphone audio: raw 16 kHz, 16-bit mono, in order. |
| `endTurn()` | The turn was taken or dropped. What's heard next starts a new one. |
| `says(id, text)` | The words of a piece of the reply. |
| `reply(id, pcm)` | Its audio: raw 24 kHz, 16-bit mono. |
| `playing(id)` | It started playing now. |
| `quiet()` | Playback stopped before the end. |
| `echoed(text, from)` | Whether words heard are only the reply's. |
| `clean(audio, from)` | The turn's audio with separate echo silenced: `{ audio, mixed }`. |
| `close()` | Stops listening. |

`on` has `ready`, `speech`, `pause`, `over`, `aside` and `failed`, and optionally `judged`. `from` is in samples since the listener's first audio.

`installListener(dir?)` downloads the listening models if they aren't there, and resolves to their folder.

## `Kokoro`

Text to speech. See the [guide](/guide/text-to-speech).

`new Kokoro({ python, voice, dir, threads, idleMs, log })`. Only `python` is needed. `threads` is for the CPU engine, and is 2 by default.

| Member | What it does |
| --- | --- |
| `warm()` | Loads the model. |
| `speak({ text, voice, speed })` | Resolves to a 24 kHz, 16-bit mono WAV. |
| `speakTo(path, speech)` | Writes the WAV to an absolute path. |
| `loaded` | Whether the model is in memory. |
| `stop()`, `killNow()` | Ends its process, after what it's doing or at once. |

`KOKORO_VERSION` changes when the same text would sound different. `pcmOf(wav)` takes the samples out of a WAV file.

## `Chatterbox`

More lifelike text to speech, on Apple silicon Macs only. See the [guide](/guide/text-to-speech#chatterbox).

`new Chatterbox({ python, voice, idleMs, log })`. Only `python` is needed.

`Chatterbox.supported` is whether it works on this machine. Otherwise it has the same members as `Kokoro`, and its speech is `{ text, voice }`, with no `speed`. `voice` is one of `CHATTERBOX_VOICES`: `young` or `american`.

`CHATTERBOX_VERSION` changes when the voices would sound noticeably different.

## `Ultra` and `Whisper`

The two recognisers behind `Recognizer`, for when you want just one.

`new Ultra({ dir, idleMs, log })` runs Parakeet Ultra. `install()` downloads the model and builds its worker, and resolves to whether that worked. `Ultra.supported`, `installed` and `loaded` say where it stands.

`new Whisper({ python, model, idleMs, log })` runs Whisper. `model` is the Hugging Face name of a Whisper model in MLX format.

Both have `hear`, which reads samples from a file, along with `warm`, `stop` and `killNow`.

## Text

See [Written text to spoken words](/guide/spoken-text).

- `spokenProse(text, { power }?)`
- `pronounce(text)`
- `placeName(text)`
- `hasWords(text)`

## Errors

`WorkerError` has a `kind` of `missing`, `loading`, `timeout`, `stopped` or `failed`. See [what each one means](/guide/processes#when-something-fails).

## Constants and folders

- `RATE`: 16,000, the sample rate of audio going in
- `ULTRA_LANGUAGES`: the languages Parakeet Ultra knows, as ISO 639-1 codes
- `dataDir()`: the [shared folder](/models/platforms#downloads) for models

## Types

`ChatterboxSpeech`, `ChatterboxVoice`, `CleanAudio`, `GateEvents`, `GateOptions`, `Heard`, `HearOptions`, `ListenerOptions`, `Log`, `Segment`, `Speech`, `Word`, `WorkerFailure`.
