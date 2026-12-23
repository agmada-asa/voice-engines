"""Makes a voice for the Chatterbox worker out of a recording, as workers/voices/<name>.safetensors.

    venv/bin/python3 scripts/chatterbox-voice.py young recording.wav

The recording should be 10 to 15 seconds of one person speaking, with nothing else in it. Only use a voice you have the
right to: the two here were made up with Qwen3-TTS VoiceDesign, so they aren't anyone's.

This downloads the 500 MB model that turns a recording into speech tokens. mlx-audio carries on without it if it can't
be fetched, and the voice it then makes speaks nonsense, so this fetches it first and stops if that fails.
"""

import pathlib
import sys

import mlx.core as mx
from huggingface_hub import hf_hub_download
from mlx_audio.tts.utils import load_model

name, recording = sys.argv[1:]
hf_hub_download("mlx-community/S3TokenizerV2", "model.safetensors")
model = load_model("mlx-community/chatterbox-turbo-8bit")
model.prepare_conditionals(recording, exaggeration=0.0)
voice = {
    "t3.speaker_emb": model._conds.t3.speaker_emb,
    "t3.cond_prompt_speech_tokens": model._conds.t3.cond_prompt_speech_tokens,
    **{f"gen.{key}": value for key, value in model._conds.gen.items() if isinstance(value, mx.array)},
}
path = pathlib.Path(__file__).parent.parent / "workers" / "voices" / f"{name}.safetensors"
path.parent.mkdir(exist_ok=True)
mx.save_safetensors(str(path), voice)
print(f"{path}: {path.stat().st_size // 1000} KB, {', '.join(f'{key} {value.shape}' for key, value in voice.items())}")
