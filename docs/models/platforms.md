---
description: What voice-engines needs on each platform, how much it downloads and where the models are kept.
---

# Platforms and downloads

## What runs where

| | Apple silicon Mac | Windows, Linux, Intel Mac |
| --- | --- | --- |
| Speech to text (`Recognizer`) | Yes | No |
| Turn taking and echo (`Listener`) | Yes | No |
| Quick text to speech (`Kokoro`) | Yes, on the GPU | Yes, on the CPU, but not tested there yet |
| More lifelike text to speech (`Chatterbox`) | Yes, on the GPU | No |
| Written text to spoken words (`voice-engines/text`) | Yes | Yes, and in browsers |

**On Windows, voice-engines can talk but not listen.** The same goes for Linux and Intel Macs. Speech to text and turn taking use Apple's Neural Engine and MLX, which only Apple silicon Macs have.

So far voice-engines has only been run on an Apple silicon Mac. The engine that other platforms use was tested there too, and its packages are available for Windows, Linux and Intel Macs. If it doesn't work on yours, please [open an issue](https://github.com/agmada-asa/voice-engines/issues).

Check `Recognizer.supported` before using `Recognizer` or `Listener`. It's `false` anywhere they can't run:

```ts
import { Recognizer } from "voice-engines";

if (!Recognizer.supported) hideMicrophone(); // still fine to use Kokoro
```

`Chatterbox.supported` says the same for `Chatterbox`.

If you use them anyway, `Recognizer` and `Chatterbox` reject with a `WorkerError` and `Listener` calls `failed`.

## What it needs

- **Node 22 or later.** ESM only.
- **Python 3.10 to 3.13**, with `requirements.txt` installed. A virtual environment keeps it apart from your other projects. On Windows its Python is `venv\Scripts\python.exe`, not `venv/bin/python3`.
- **Xcode's command line tools**, on a Mac and for Parakeet Ultra only: `xcode-select --install`. Its worker is built on your Mac the first time, at low priority, which takes a few minutes. Without them, Whisper does all the speech to text.

## Downloads

Models download the first time they're used, and work offline after that.

| Model | Size | Where it's kept |
| --- | --- | --- |
| Parakeet Ultra | About 600 MB | The shared folder |
| Silero VAD and Smart Turn | About 11 MB | The shared folder |
| Whisper large-v3-turbo | 1.6 GB | The Hugging Face cache |
| Kokoro on a GPU | About 340 MB | The Hugging Face cache |
| Kokoro on a CPU | About 350 MB | The shared folder |
| Chatterbox Turbo | About 710 MB | The Hugging Face cache |

The shared folder is used by every app that has voice-engines, so a model is only downloaded once:

- macOS: `~/Library/Application Support/voice-engines`
- Windows: `%LOCALAPPDATA%\voice-engines`
- Linux: `~/.local/share/voice-engines`, or under `XDG_DATA_HOME`

Set `VOICE_ENGINES_DIR` to keep it somewhere else. `dataDir()` returns the folder in use.

If the connection drops, or the app quits partway, the next try carries on from what had arrived. That applies to Parakeet Ultra's large files and Kokoro on a CPU, which are checked against a known hash. Until they're finished they stay in the shared folder, with names ending in `.partial` or `.download`, which are safe to delete when nothing is downloading. Kokoro also leaves an empty `.lock` file beside each of its files, so two apps don't download the same one at once.

## Removing it

Delete the shared folder to remove its models. Whisper, Kokoro and Chatterbox are in `~/.cache/huggingface/hub`, which other tools may use too.
