"""Kokoro text to speech, kept loaded between requests.

src/kokoro.ts starts it, and workers/speaking.py says what goes back and forth. Its engine is "mlx" or "onnx".

Kokoro runs on the GPU through MLX (mlx-audio) on an Apple silicon Mac that has it, about three times faster than on
the CPU. Otherwise it runs on the CPU through kokoro-onnx, whose model files are downloaded into argv[1] if they aren't
there. argv[2] is the voice to warm up in and argv[3] the CPU threads the ONNX engine may use.
"""

import contextlib
import errno
import hashlib
import os
import platform
import shutil
import sys
import urllib.error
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


@contextlib.contextmanager
def fetching(name):
    """
    Waits for any other process fetching [name] into FILES to finish or quit, then keeps others waiting. The system
    lets go of the lock when the process that has it ends, however it ends. (The empty .lock file stays.)
    """
    lock = os.open(os.path.join(FILES, f"{name}.lock"), os.O_RDONLY | os.O_CREAT, 0o644)
    try:
        if os.name == "nt":
            import msvcrt

            while True:
                try:
                    msvcrt.locking(lock, msvcrt.LK_LOCK, 1)
                    break
                except OSError as error:
                    # It only waits ten seconds at a time.
                    if error.errno != errno.EDEADLOCK:
                        raise
        else:
            import fcntl

            # Some network drives have no locks. The hash still catches two processes writing at once.
            with contextlib.suppress(OSError):
                fcntl.flock(lock, fcntl.LOCK_EX)
        yield
    finally:
        os.close(lock)


def ask(name, had):
    """The reply with the ONNX model file [name], from byte [had] on if the server will, and the byte it starts from."""
    import ssl

    import certifi

    context = ssl.create_default_context(cafile=certifi.where())
    if had:
        request = urllib.request.Request(f"{RELEASE}/{name}", headers={"Range": f"bytes={had}-"})
        try:
            reply = urllib.request.urlopen(request, context=context, timeout=60)
            if reply.status == 206 and reply.headers.get("Content-Range", "").startswith(f"bytes {had}-"):
                return reply, had
            if reply.status == 200:
                return reply, 0
            reply.close()
        except urllib.error.HTTPError as error:
            # Some proxies refuse to send part of a file but will send it whole.
            if error.code >= 500 or error.code in (408, 429):
                raise
    return urllib.request.urlopen(f"{RELEASE}/{name}", context=context, timeout=60), 0


def download(name):
    """
    Fetches one ONNX model file into FILES, whole or not at all. What had arrived is kept if it fails or is stopped,
    and carried on from next time: a slow connection may need longer than a load is given.
    """
    size, sha256 = ONNX_FILES[name]
    target = os.path.join(FILES, name)
    partial = f"{target}.download"
    os.makedirs(FILES, exist_ok=True)
    with fetching(name):
        # Another process may have fetched it while this one waited.
        kept = size_of(target)
        if kept == size:
            return
        # One this process can't add to, such as after a run with sudo.
        if os.path.exists(partial) and not os.access(partial, os.R_OK | os.W_OK):
            os.remove(partial)
        try:
            # What's there may be the start of it. If it isn't, the hash is wrong and it's left as it was.
            if size_of(partial) < kept < size:
                shutil.copyfile(target, partial)
            receive(name, partial, size)
        except OSError as error:
            if error.errno == errno.ENOSPC:
                with contextlib.suppress(FileNotFoundError):
                    os.remove(partial)
            raise
        digest = hashlib.sha256()
        with open(partial, "rb") as whole:
            while chunk := whole.read(1 << 20):
                digest.update(chunk)
        if digest.hexdigest() != sha256:
            os.remove(partial)
            raise OSError(f"{name} isn't the file expected")
        os.replace(partial, target)


def receive(name, partial, size):
    """Adds the rest of the ONNX model file [name], which is [size] bytes, to [partial]."""
    had = size_of(partial)
    if had < size:
        reply, start = ask(name, had)
        # Unbuffered, so being killed loses nothing.
        with reply, open(partial, "ab", buffering=0) as out:
            length = reply.headers.get("Content-Length")
            if length and start + int(length) != size:
                raise OSError(f"{name} came as {length} bytes, not {size - start}")
            # What's here already is passed over if it's sent again.
            skip = had - start
            while chunk := reply.read1(1 << 20):
                out.write(chunk[skip:])
                skip = max(0, skip - len(chunk))
    # A connection that closes early isn't an error to urllib.
    if size_of(partial) < size:
        raise OSError(f"{name} didn't download whole: {size_of(partial)} of {size} bytes")


def size_of(path):
    """The size of the file at [path], or 0 if there isn't one."""
    return os.path.getsize(path) if os.path.isfile(path) else 0


def load_onnx():
    """Kokoro on the CPU, as load_mlx gives it."""
    import onnxruntime as rt
    from kokoro_onnx import Kokoro

    for name in ONNX_FILES:
        if not size_of(os.path.join(FILES, name)):
            download(name)
    try:
        return open_onnx(rt, Kokoro)
    except Exception:  # noqa: BLE001 - whatever a damaged file does to its reader
        # Version 0.2.0 kept downloads that had been cut off, so finish any that are the start of the real file. A
        # short file that isn't, such as a smaller version of the model, is left alone.
        finished = False
        for name, (whole, _) in ONNX_FILES.items():
            if size_of(os.path.join(FILES, name)) < whole:
                with contextlib.suppress(OSError):
                    download(name)
                    finished = True
        if not finished:
            raise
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
