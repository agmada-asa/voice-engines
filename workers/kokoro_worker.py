"""Kokoro text to speech, kept loaded between requests.

src/kokoro.ts starts it and exchanges one JSON object per line. A request has an "id", the "text", a "voice", an
optional "speed" (1 by default) and the absolute "path" to write the speech to, as a 24 kHz, 16-bit mono WAV. The reply
is the "id", with an "error" if it failed. The first line out is {"ready": true, "engine": "mlx" | "onnx"} once the
model has spoken once, or {"ready": false, "error"}. It exits when its input closes.

Kokoro runs on the GPU through MLX (mlx-audio) on an Apple silicon Mac that has it, about three times faster than on
the CPU. Otherwise it runs on the CPU through kokoro-onnx, whose model files are downloaded into argv[1] if they aren't
there. argv[2] is the voice to warm up in and argv[3] the CPU threads the ONNX engine may use.
"""

import contextlib
import json
import os
import platform
import shutil
import sys
import urllib.request
import wave

# Started with -I, Python leaves the script's own folder off the import path.
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from voice_common import leave_with_parent, offline_first, read_utf8, retry_online  # noqa: E402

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

MLX_MODEL = "mlx-community/Kokoro-82M-bf16"
RELEASE = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1"
ONNX_FILES = ("kokoro-v1.0.onnx", "voices-v1.0.bin")
RATE = 24_000

# Quieter than this is silence at the edges of the speech.
QUIET = 0.01
# Silence kept before the first word, and after the last: a full stop's pause after a sentence, a comma's after a
# clause. Kokoro on MLX leaves about 0.3 s before and 0.5 s after, so pieces played back to back had 0.8 s breaks.
LEAD_S = 0.05
END_S = 0.25
CLAUSE_S = 0.12
FADE_S = 0.005


def trimmed(samples, rate, text):
    """[samples] with the silence at either end cut to a natural pause, faded so the cut doesn't click."""
    loud = np.flatnonzero(np.abs(samples) >= QUIET)
    if loud.size == 0:
        return samples
    tail = END_S if text.rstrip()[-1:] in ".!?\"')”’" else CLAUSE_S
    start = max(0, loud[0] - int(LEAD_S * rate))
    end = min(samples.size, loud[-1] + 1 + int(tail * rate))
    out = np.array(samples[start:end], dtype=np.float32)
    fade = min(int(FADE_S * rate), out.size // 2)
    if fade:
        ramp = np.linspace(0, 1, fade, dtype=np.float32)
        out[:fade] *= ramp
        out[-fade:] *= ramp[::-1]
    return out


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


def write(path, samples, rate):
    """Writes [samples] to [path] as a 16-bit mono WAV, renamed into place so nobody reads half of one."""
    pcm = (np.clip(samples, -1, 1) * 32767).astype("<i2")
    partial = f"{path}.part"
    with wave.open(partial, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(rate)
        out.writeframes(pcm.tobytes())
    os.replace(partial, path)


def answer(create, request):
    """Speaks one [request] into its file."""
    text, voice, path = request["text"], request["voice"], request["path"]
    if not text.strip():
        raise ValueError("There's nothing to say.")
    if not os.path.isabs(path):
        raise ValueError("The audio path must be absolute.")
    samples, rate = create(text, voice, float(request.get("speed", 1.0)))
    write(path, trimmed(np.asarray(samples), rate, text), rate)


def main():
    """Loads Kokoro, says so, then answers each line in order."""
    # Libraries print to stdout as they load; only protocol lines may go there.
    protocol = sys.stdout

    def send(message):
        print(json.dumps(message), file=protocol, flush=True)

    with contextlib.redirect_stdout(sys.stderr):
        try:
            try:
                engine, create = load()
            except Exception as error:  # noqa: BLE001 - anything missing from the cache shows up here
                retry_online(error)
        except Exception as error:  # noqa: BLE001
            send({"ready": False, "error": str(error)})
            return
        send({"ready": True, "engine": engine})
        for line in sys.stdin:
            request = json.loads(line)
            try:
                answer(create, request)
                send({"id": request.get("id")})
            except Exception as error:  # noqa: BLE001 - one bad piece mustn't stop the worker
                send({"id": request.get("id"), "error": str(error)})


main()
