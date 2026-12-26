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
from bisect import bisect_right
from itertools import accumulate

# Started with -I, Python leaves the script's own folder off the import path.
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from voice_common import cap_spare_memory, leave_with_parent, offline_first, read_utf8  # noqa: E402

WARM_VOICE = sys.argv[1]

leave_with_parent()
read_utf8()
offline_first()
# Its progress bars would fill the log.
os.environ["TQDM_DISABLE"] = "1"

import numpy as np  # noqa: E402
from speaking import END_S, serve, trimmed  # noqa: E402

MODEL = "mlx-community/chatterbox-turbo-8bit"
VOICES = os.path.join(HERE, "voices")
RATE = 24_000

# The most said in one go, in letters' worth of time. Its sound drifts over long passages, and it stops after 32 s,
# finished or not. This much takes about 19 s.
MOST = 300
STOPS_S = 32
# How many letters' worth a digit takes to say ("1987" is "nineteen eighty-seven"), and a capital, which may be spelt out.
DIGIT = 4
CAPITAL = 3
# How loud speech is made, and the loudest any sample may get. Left alone, one piece can be twice as loud as the next.
# This is between Kokoro's Heart (0.06) and Puck (0.09), measured the same way.
LEVEL = 0.07
PEAK = 0.95


def lengths(text):
    """How much of MOST is used by the end of each character of [text]."""
    return list(accumulate(DIGIT if char.isdigit() else CAPITAL if char.isupper() else 1 for char in text))


def pieces(text, most=MOST):
    """
    [text] in parts that each take up to [most] to say, split after a sentence if possible, then a clause, then a word.
    Parts with no letter or digit are left out, since the model makes up words for them.
    """
    parts, rest = [], " ".join(text.split())
    while rest:
        fits = max(1, bisect_right(lengths(rest), most))
        cut = len(rest)
        if fits < cut:
            start = rest[: fits + 1]
            ends = [
                max((match.end() for match in re.finditer(pattern, start)), default=0)
                for pattern in (r"[.!?][\"')”’]*\s", r"[,;:]\s", r"\s")
            ]
            cut = next((end for end in ends if end), fits)
        parts.append(rest[:cut].strip())
        rest = rest[cut:].strip()
    return [part for part in parts if any(char.isalnum() for char in part)]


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

    # Measured to be as fast as with no limit.
    cap_spare_memory(512)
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

    def say(piece, tries=3):
        """
        The samples of [piece]. If the model ran until it was stopped, the end is missing or it was rambling, so the
        piece is said again in halves.
        """
        samples = np.concatenate([np.array(result.audio) for result in model.generate(text=piece, split_pattern=None)])
        if samples.size < (STOPS_S - 0.5) * RATE:
            return [trimmed(levelled(samples), RATE, piece)]
        if tries == 1:
            raise ValueError("Chatterbox couldn't finish saying that.")
        # A long web address has no spaces to split at, but a single word isn't worth breaking.
        size = lengths(piece)[-1]
        halves = pieces(piece, size // 2 + 1) if " " in piece or size > 40 else [piece]
        return [part for half in halves for part in say(half, tries - 1)]

    def create(text, voice, _speed):
        model._conds = voice_of(voice)
        said = [part for piece in pieces(text) for part in say(piece)]
        # Punctuation alone is a pause.
        return np.concatenate(said) if said else np.zeros(int(END_S * RATE), dtype=np.float32), RATE

    create("Ready.", WARM_VOICE, 1.0)
    create("Here's a sentence about as long as the opening of a reply, so the first one isn't slow.", WARM_VOICE, 1.0)
    return "mlx", create


serve(load)
