"""Kokoro text to speech, kept loaded between requests.

src/kokoro.ts starts it, and workers/speaking.py says what goes back and forth. Its engine is "mlx" or "onnx".

Kokoro runs on the GPU through MLX (mlx-audio) on an Apple silicon Mac that has it, about three times faster than on
the CPU. Otherwise it runs on the CPU through kokoro-onnx, whose model files are downloaded into argv[1] if they aren't
there. argv[2] is the voice to warm up in and argv[3] the CPU threads the ONNX engine may use.
"""

import contextlib
import hashlib
import os
import platform
import re
import sys
import urllib.request

# Started with -I, Python leaves the script's own folder off the import path.
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from voice_common import leave_with_parent, offline_first, read_utf8  # noqa: E402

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
# The model, then its voices: each file's size and SHA-256.
ONNX_FILES = {
    "kokoro-v1.0.onnx": (325_505_369, "beb0d1848dee9a49da392cc3df26958d46cfa35d321edf434f52949153f0df3a"),
    "voices-v1.0.bin": (28_214_398, "bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d"),
}
RATE = 24_000


def british(voice):
    """Whether [voice] is one of Kokoro's British ones, which need British pronunciations."""
    return voice.startswith("b")


def load_mlx():
    """Kokoro on the GPU, as a function from text, voice and speed to samples and their rate."""
    from mlx_audio.tts.utils import load_model

    model = load_model(MLX_MODEL)

    def create(text, voice, speed):
        parts = [
            np.array(result.audio)
            for result in model.generate(text=text, voice=voice, speed=speed, lang_code="b" if british(voice) else "a")
        ]
        return (np.concatenate(parts) if parts else np.zeros(0, dtype=np.float32)), RATE

    return create


def gone(pid):
    """Whether the process [pid] has exited. Never sure on Windows, where asking could stop it."""
    if os.name == "nt":
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return True
    except PermissionError:
        pass
    return False


def claim(target):
    """This process's partial of [target], carrying on from one left by a process that quit, if there is one."""
    mine = f"{target}.{os.getpid()}.download"
    for name in os.listdir(FILES):
        pid = re.fullmatch(re.escape(os.path.basename(target)) + r"\.(\d+)\.download", name)
        if not pid or not gone(int(pid[1])):
            continue
        with contextlib.suppress(FileNotFoundError):
            left = os.path.join(FILES, name)
            os.remove(left) if os.path.exists(mine) else os.rename(left, mine)
    return mine


def download(name):
    """
    Fetches one ONNX model file into FILES, whole or not at all. What had arrived is kept if it fails or is stopped,
    and carried on from next time: a slow connection may need longer than a load is given.
    """
    target = os.path.join(FILES, name)
    import ssl

    import certifi

    size, sha256 = ONNX_FILES[name]
    os.makedirs(FILES, exist_ok=True)
    partial = claim(target)
    had = os.path.getsize(partial) if os.path.exists(partial) else 0
    if had < size:
        request = urllib.request.Request(f"{RELEASE}/{name}", headers={"Range": f"bytes={had}-"} if had else {})
        context = ssl.create_default_context(cafile=certifi.where())
        with urllib.request.urlopen(request, context=context, timeout=60) as response:
            # 206 is the rest of it; anything else is the whole file again. Unbuffered, so being killed loses nothing.
            with open(partial, "ab" if response.status == 206 else "wb", buffering=0) as out:
                while chunk := response.read1(1 << 20):
                    out.write(chunk)
        had = os.path.getsize(partial)
    # A connection that closes early isn't an error to urllib.
    if had < size:
        raise OSError(f"{name} didn't download whole: {had} of {size} bytes")
    digest = hashlib.sha256()
    with open(partial, "rb") as whole:
        while chunk := whole.read(1 << 20):
            digest.update(chunk)
    if digest.hexdigest() != sha256:
        os.remove(partial)
        raise OSError(f"{name} isn't the file expected")
    os.replace(partial, target)


def load_onnx():
    """Kokoro on the CPU, as load_mlx gives it."""
    import onnxruntime as rt
    from kokoro_onnx import Kokoro

    def size(name):
        path = os.path.join(FILES, name)
        return os.path.getsize(path) if os.path.isfile(path) else 0

    for name in ONNX_FILES:
        if not size(name):
            download(name)
    try:
        return open_onnx(rt, Kokoro)
    except Exception:  # noqa: BLE001 - whatever a damaged file does to its reader
        # Version 0.2.0 kept downloads that had been cut off.
        short = [name for name, (whole, _) in ONNX_FILES.items() if size(name) < whole]
        if not short:
            raise
        for name in short:
            download(name)
        return open_onnx(rt, Kokoro)


def open_onnx(rt, Kokoro):  # noqa: N803 - a class
    """Reads the ONNX model's files and gives its create function."""
    options = rt.SessionOptions()
    options.intra_op_num_threads = int(THREADS)
    options.inter_op_num_threads = 1
    options.execution_mode = rt.ExecutionMode.ORT_SEQUENTIAL
    # Idle threads sleep between requests instead of spinning.
    options.add_session_config_entry("session.intra_op.allow_spinning", "0")
    options.add_session_config_entry("session.inter_op.allow_spinning", "0")
    model, voices = (os.path.join(FILES, name) for name in ONNX_FILES)
    session = rt.InferenceSession(model, sess_options=options, providers=["CPUExecutionProvider"])
    kokoro = Kokoro.from_session(session, voices)

    def create(text, voice, speed):
        return kokoro.create(text, voice=voice, speed=speed, lang="en-gb" if british(voice) else "en-us")

    return create


def load():
    """The engine's name and its create function, after speaking once at two lengths: the first of each is slow."""
    engine, create = "onnx", None
    if platform.system() == "Darwin" and platform.machine() == "arm64" and importable("mlx_audio"):
        engine, create = "mlx", load_mlx()
    create = create or load_onnx()
    create("Ready.", WARM_VOICE, 1.0)
    create("Here's a sentence about as long as the opening of a reply, so the first one isn't slow.", WARM_VOICE, 1.0)
    return engine, create


def importable(name):
    """Whether the module [name] is installed."""
    import importlib.util

    return importlib.util.find_spec(name) is not None


serve(load)
