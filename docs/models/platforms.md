---
description: What voice-engines needs on each platform, how much it downloads and where the models are kept.
---

# Platforms and downloads

## What runs where

| | Apple silicon Mac | Intel Mac, Linux |
| --- | --- | --- |
| Speech to text | Yes | No |
| Turn taking and echo | Yes | Not tested |
| Text to speech | Yes, on the GPU | Yes, on the CPU |
| `voice-engines/text` | Yes | Yes, and in browsers |

`Recognizer.supported` says whether this machine can turn speech into text.

## What it needs

- **Node 22 or later.** ESM only.
- **Python 3.10 to 3.13**, with `requirements.txt` installed. A virtual environment keeps it apart from your other projects.
- **Xcode's command line tools**, for Parakeet Ultra only: `xcode-select --install`. Its worker is built on your Mac the first time, at low priority, which takes a few minutes. Without them, Whisper does all the speech to text.

## Downloads

Models download the first time they're used, and work offline after that.

| Model | Size | Where it's kept |
| --- | --- | --- |
| Parakeet Ultra | About 600 MB | The shared folder |
| Silero VAD and Smart Turn | About 11 MB | The shared folder |
| Whisper large-v3-turbo | 1.6 GB | The Hugging Face cache |
| Kokoro on a GPU | About 340 MB | The Hugging Face cache |
| Kokoro on a CPU | About 350 MB | The shared folder |

The shared folder is used by every app that has voice-engines, so a model is only downloaded once:

- macOS: `~/Library/Application Support/voice-engines`
- Linux: `~/.local/share/voice-engines`, or under `XDG_DATA_HOME`

Set `VOICE_ENGINES_DIR` to keep it somewhere else. `dataDir()` returns the folder in use.

## Removing it

Delete the shared folder to remove its models. Whisper and Kokoro are in `~/.cache/huggingface/hub`, which other tools may use too.
