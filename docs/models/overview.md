---
description: The speech models voice-engines runs, what each is for, where it comes from and its licence.
---

# Models and licences

| Model | What it's for | Runs on |
| --- | --- | --- |
| [Parakeet Ultra](https://huggingface.co/FluidInference/parakeet-ultra-coreml) | Speech to text, first choice | Neural Engine, through [FluidAudio](https://github.com/FluidInference/FluidAudio) |
| [Whisper large-v3-turbo](https://huggingface.co/mlx-community/whisper-large-v3-turbo) | Speech to text, second opinion | GPU, through [MLX](https://github.com/ml-explore/mlx-examples) |
| [Silero VAD](https://github.com/snakers4/silero-vad) | Hearing when there's speech | CPU |
| [Smart Turn v3.2](https://github.com/pipecat-ai/smart-turn) | Judging whether a turn is over | CPU |
| [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) | Quick text to speech | GPU through MLX, or CPU through [kokoro-onnx](https://github.com/thewh1teagle/kokoro-onnx) |
| [Chatterbox Turbo](https://huggingface.co/mlx-community/chatterbox-turbo-8bit) | More lifelike text to speech | GPU, through MLX |

voice-engines doesn't include any of them. They're downloaded from their publishers the first time they're needed.

## Licences

voice-engines is under the MIT licence. The models have licences of their own, so check each one before you ship an app that uses it.

**Parakeet Ultra is under CC BY 4.0, which asks for credit.** The Core ML version is by FluidInference, from Moondream's and NVIDIA's work. If your app uses `Recognizer`, credit them somewhere people can find it.

## Chatterbox's voices

Chatterbox copies a voice from a recording. voice-engines comes with two, `young` and `american`, already prepared. Their recordings were made up from a written description with [Qwen3-TTS VoiceDesign](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign), so they aren't of real people.

## Using a different Whisper

`Whisper` takes the Hugging Face name of any Whisper model in MLX format:

```ts
import { Recognizer, Whisper } from "voice-engines";

const whisper = new Whisper({ python, model: "mlx-community/whisper-small-mlx" });
const recognizer = new Recognizer({ python, whisper });
```

A smaller model saves memory and time, and gets more words wrong.
