"""
What the text to speech workers share: cutting the silence around a piece, writing it out, and answering requests.

A worker sets up its own environment and then calls `serve`. src/speaker.ts starts it and exchanges one JSON object per
line. A request has an "id", the "text", a "voice", an optional "speed" (1 by default) and the absolute "path" to write
the speech to, as a 24 kHz, 16-bit mono WAV. The reply is the "id", with an "error" if it failed. The first line out is
{"ready": true, "engine"} once the model has spoken once, or {"ready": false, "error"}. It exits when its input closes.
"""

import contextlib
import json
import os
import sys
import wave

import numpy as np
from voice_common import retry_online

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


def serve(load):
    """
    Loads the model with [load], says so, then answers each line in order. [load] returns the engine's name and a
    function from text, voice and speed to samples and their rate.
    """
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
