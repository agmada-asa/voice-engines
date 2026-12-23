"""Chatterbox Turbo text to speech, kept loaded between requests.

src/chatterbox.ts starts it, and workers/speaking.py says what goes back and forth. Its engine is "mlx", and it has no
"speed". argv[1] is the voice to warm up in.

It runs on the GPU through MLX (mlx-audio), so it needs an Apple silicon Mac. Its voices are the files in
workers/voices, each made from a recording by scripts/chatterbox-voice.py. Making one takes another model, 500 MB of
it, which speaking doesn't need, so the worker never downloads or keeps it.
"""

import os
import re
import sys

# Started with -I, Python leaves the script's own folder off the import path.
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from voice_common import leave_with_parent, offline_first, read_utf8  # noqa: E402

WARM_VOICE = sys.argv[1]

leave_with_parent()
read_utf8()
offline_first()
# Its progress bars would fill the log.
os.environ["TQDM_DISABLE"] = "1"

import numpy as np  # noqa: E402
from speaking import serve, trimmed  # noqa: E402

MODEL = "mlx-community/chatterbox-turbo-8bit"
VOICES = os.path.join(HERE, "voices")
RATE = 24_000

# The most characters said in one go. Its sound drifts over long passages, and it stops after 32 s.
MOST = 300
# How loud speech is made, and the loudest any sample may get. Left alone, one piece can be twice as loud as the next.
# This is between Kokoro's Heart (0.06) and Puck (0.09), measured the same way.
LEVEL = 0.07
PEAK = 0.95


def pieces(text):
    """[text] in parts of up to MOST characters, split after a sentence if possible, then a clause, then a word."""
    parts, rest = [], " ".join(text.split())
    while len(rest) > MOST:
        start = rest[: MOST + 1]
        ends = [
            max((match.end() for match in re.finditer(pattern, start)), default=0)
            for pattern in (r"[.!?][\"')”’]*\s", r"[,;:]\s", r"\s")
        ]
        cut = next((end for end in ends if end), MOST)
        parts.append(rest[:cut].strip())
        rest = rest[cut:].strip()
    return [*parts, rest] if rest else parts


def levelled(samples):
    """[samples] as loud as every other piece, judged by the parts where something is said."""
    if samples.size == 0:
        return samples
    frames = np.array_split(samples, max(1, samples.size // (RATE // 50)))
    loudness = np.array([np.sqrt(np.mean(frame**2)) for frame in frames])
    spoken = loudness[loudness > loudness.max() * 0.1]
    if spoken.size == 0:
        return samples
    return samples * min(LEVEL / np.sqrt(np.mean(spoken**2)), PEAK / np.abs(samples).max())


def load():
    """The engine's name and its create function, after speaking once at two lengths: the first of each is slow."""
    import mlx.core as mx
    from huggingface_hub import constants, snapshot_download
    from mlx_audio.tts.models.chatterbox_turbo.chatterbox_turbo import Conditionals, T3Cond
    from mlx_audio.tts.utils import load_model

    folder = snapshot_download(MODEL)
    # Loading would now fetch the model that makes voices.
    constants.HF_HUB_OFFLINE = True
    model = load_model(folder)
    model._s3tokenizer = None

    voices = {}

    def voice_of(name):
        """The voice called [name], read once."""
        if name not in voices:
            path = os.path.join(VOICES, f"{name}.safetensors")
            if not re.fullmatch(r"[a-z-]+", name) or not os.path.isfile(path):
                raise ValueError(f"There's no Chatterbox voice called {name}.")
            saved = mx.load(path)
            voices[name] = Conditionals(
                T3Cond(speaker_emb=saved["t3.speaker_emb"], cond_prompt_speech_tokens=saved["t3.cond_prompt_speech_tokens"]),
                {key.removeprefix("gen."): value for key, value in saved.items() if key.startswith("gen.")},
            )
        return voices[name]

    def create(text, voice, _speed):
        model._conds = voice_of(voice)
        said = []
        for piece in pieces(text):
            samples = np.concatenate([np.array(result.audio) for result in model.generate(text=piece, split_pattern=None)])
            said.append(trimmed(levelled(samples), RATE, piece))
        return np.concatenate(said), RATE

    create("Ready.", WARM_VOICE, 1.0)
    create("Here's a sentence about as long as the opening of a reply, so the first one isn't slow.", WARM_VOICE, 1.0)
    return "mlx", create


serve(load)
