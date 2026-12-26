"""Kokoro text to speech, kept loaded between requests.

src/kokoro.ts starts it, and workers/speaking.py says what goes back and forth. Its engine is "mlx" or "onnx".

Kokoro runs on the GPU through MLX (mlx-audio) on an Apple silicon Mac that has it, about three times faster than on
the CPU. Otherwise it runs on the CPU through kokoro-onnx, whose model files are downloaded into argv[1] if they aren't
there. argv[2] is the voice to warm up in and argv[3] the CPU threads the ONNX engine may use.
"""

import contextlib
import os
import platform
import shutil
import sys
import urllib.request

# Started with -I, Python leaves the script's own folder off the import path.
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from voice_common import cap_spare_memory, leave_with_parent, offline_first, read_utf8  # noqa: E402

FILES = sys.argv[1]
WARM_VOICE = sys.argv[2]
THREADS = sys.argv[3]

leave_with_parent()
read_utf8()
offline_first()
# Set before NumPy and ONNX load.
for variable in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS", "VECLIB_MAXIMUM_THREADS", "NUMEXPR_NUM_THREADS"):
    os.environ[variable] = THREADS

import numpy as np  # noqa: E402
from speaking import serve  # noqa: E402

MLX_MODEL = "mlx-community/Kokoro-82M-bf16"
RELEASE = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1"
ONNX_FILES = ("kokoro-v1.0.onnx", "voices-v1.0.bin")
RATE = 24_000


def british(voice):
    """Whether [voice] is one of Kokoro's British ones, which need British pronunciations."""
    return voice.startswith("b")


def load_mlx():
    """Kokoro on the GPU, as a function from text, voice and speed to samples and their rate."""
    from mlx_audio.tts.utils import load_model

    # Measured to be within 1% of the speed with no limit.
    cap_spare_memory(256)
    model = load_model(MLX_MODEL)

    def create(text, voice, speed):
        parts = [
            np.array(result.audio)
            for result in model.generate(text=text, voice=voice, speed=speed, lang_code="b" if british(voice) else "a")
        ]
        return (np.concatenate(parts) if parts else np.zeros(0, dtype=np.float32)), RATE

    return create


def download(name):
    """Fetches one ONNX model file into FILES, whole or not at all."""
    target = os.path.join(FILES, name)
    if os.path.isfile(target) and os.path.getsize(target) > 0:
        return
    import ssl

    import certifi

    os.makedirs(FILES, exist_ok=True)
    partial = f"{target}.{os.getpid()}.download"
    try:
        context = ssl.create_default_context(cafile=certifi.where())
        with urllib.request.urlopen(f"{RELEASE}/{name}", context=context, timeout=60) as response, open(partial, "wb") as out:
            shutil.copyfileobj(response, out)
        os.replace(partial, target)
    finally:
        with contextlib.suppress(FileNotFoundError):
            os.remove(partial)


def load_onnx():
    """Kokoro on the CPU, as load_mlx gives it."""
    import onnxruntime as rt
    from kokoro_onnx import Kokoro

    for name in ONNX_FILES:
        download(name)
    options = rt.SessionOptions()
    options.intra_op_num_threads = int(THREADS)
    options.inter_op_num_threads = 1
    options.execution_mode = rt.ExecutionMode.ORT_SEQUENTIAL
    # Idle threads sleep between requests instead of spinning.
    options.add_session_config_entry("session.intra_op.allow_spinning", "0")
    options.add_session_config_entry("session.inter_op.allow_spinning", "0")
    session = rt.InferenceSession(os.path.join(FILES, ONNX_FILES[0]), sess_options=options, providers=["CPUExecutionProvider"])
    kokoro = Kokoro.from_session(session, os.path.join(FILES, ONNX_FILES[1]))

    def create(text, voice, speed):
        return kokoro.create(text, voice=voice, speed=speed, lang="en-gb" if british(voice) else "en-us")

    return create


def load():
    """
    The engine's name and its create function, after speaking once: that's when the weights and English are read. On the
    CPU it speaks at two lengths. On the GPU the second took 0.3 s of every start and made the first request no faster.
    """
    engine, create = "onnx", None
    if platform.system() == "Darwin" and platform.machine() == "arm64" and importable("mlx_audio"):
        engine, create = "mlx", load_mlx()
    create = create or load_onnx()
    create("Ready.", WARM_VOICE, 1.0)
    if engine == "onnx":
        create("Here's a sentence about as long as the opening of a reply, so the first one isn't slow.", WARM_VOICE, 1.0)
    return engine, create


def importable(name):
    """Whether the module [name] is installed."""
    import importlib.util

    return importlib.util.find_spec(name) is not None


serve(load)
