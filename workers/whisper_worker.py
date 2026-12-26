"""Whisper large-v3-turbo on an Apple silicon GPU, kept loaded between requests.

src/whisper.ts starts it and exchanges one JSON object per line. A request has an "id" and an audio "path", with
"pcm": true when that's raw 16 kHz, 16-bit mono samples. Optional: "prompt", the names and words to expect; "language";
"segments": true for sentence and word times; "fast": true for one pass with no retries; and "warm": true, instead of
a path, to read the model's weights back into memory. A reply has the "id", "text" and "language", and "segments" when
asked, or the "id" and an "error". The first line out is {"ready": true} once the model is loaded, or
{"ready": false, "error"}. Segments Whisper made up are left out. It exits when its input closes.
"""

import importlib
import json
import os
import sys

# Started with -I, Python leaves the script's own folder off the import path.
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from voice_common import cap_spare_memory, leave_with_parent, offline_first, read_utf8, retry_online  # noqa: E402

leave_with_parent()
read_utf8()
offline_first()
# Measured to be as fast as with no limit, on short clips and on two minutes. With none kept it's 7 to 13% slower.
cap_spare_memory(512)

import mlx.core as mx  # noqa: E402
import mlx_whisper  # noqa: E402
import numpy as np  # noqa: E402
from mlx.utils import tree_flatten  # noqa: E402

# The module, not the function the package exports under the same name: it holds the loaded model.
ModelHolder = importlib.import_module("mlx_whisper.transcribe").ModelHolder

MODEL = os.environ.get("VOICE_ENGINES_WHISPER_MODEL", "mlx-community/whisper-large-v3-turbo")


def invented(segment):
    """
    Whether Whisper made [segment] up rather than heard it. On noise or near silence it can loop on a word, which
    compresses far better than speech, or write words where it was fairly sure nobody spoke. The limits are
    Whisper's own defaults for retrying a pass.
    """
    looped = segment.get("compression_ratio", 0) > 2.4
    unspoken = segment.get("no_speech_prob", 0) > 0.6 and segment.get("avg_logprob", 0) < -1
    return looped or unspoken


def load():
    """Loads the model and reads every weight once: ones that were swapped out would hold up the first words."""
    model = ModelHolder.get_model(MODEL, mx.float16)
    mx.eval([weight.sum() for _, weight in tree_flatten(model.parameters())])


def hear(request):
    """The reply to one transcription [request], without its id."""
    audio = request["path"]
    if request.get("pcm"):
        audio = np.fromfile(audio, dtype="<i2").astype(np.float32) / 32768
    # Whisper's retries at higher temperatures can take seconds and still come back with a loop.
    options = {"temperature": 0.0} if request.get("fast") else {}
    result = mlx_whisper.transcribe(
        audio,
        path_or_hf_repo=MODEL,
        initial_prompt=request.get("prompt") or None,
        condition_on_previous_text=False,
        language=request.get("language"),
        word_timestamps=bool(request.get("segments")),
        **options,
    )
    segments = [segment for segment in result["segments"] if not invented(segment)]
    reply = {"text": " ".join(segment["text"].strip() for segment in segments).strip(), "language": result.get("language")}
    if request.get("segments"):
        reply["segments"] = [
            {
                "start": segment["start"],
                "end": segment["end"],
                "text": segment["text"].strip(),
                "words": [{"start": word["start"], "end": word["end"], "text": word["word"]} for word in segment.get("words", [])],
            }
            for segment in segments
        ]
    return reply


def main():
    """Loads the model, says so, then answers each line in order."""
    try:
        try:
            load()
        except Exception as error:  # noqa: BLE001 - anything missing from the cache shows up here
            retry_online(error)
    except Exception as error:  # noqa: BLE001
        print(json.dumps({"ready": False, "error": str(error)}), flush=True)
        return
    print(json.dumps({"ready": True}), flush=True)
    for line in sys.stdin:
        request = json.loads(line)
        try:
            if request.get("warm"):
                load()
                reply = {"text": ""}
            else:
                reply = hear(request)
        except Exception as error:  # noqa: BLE001 - one bad recording mustn't stop the worker
            reply = {"error": str(error)}
        print(json.dumps({"id": request.get("id"), **reply}), flush=True)


main()
