"""
What the Python workers here share: leaving with their parent, reading requests as UTF-8, keeping memory down, and
loading cached models without the network.
"""

import os
import sys
import threading
import time


def leave_with_parent():
    """Exits as soon as the process that started this worker is gone, even in the middle of native inference."""
    parent = os.getppid()

    def watch():
        while True:
            if os.getppid() != parent or parent == 1:
                # A signal or a normal exit would wait for the inference to return.
                os._exit(1)
            time.sleep(1)

    threading.Thread(target=watch, daemon=True).start()


def read_utf8():
    """Reads requests as UTF-8, which Node writes. Windows would otherwise use its own encoding and garble "£"."""
    sys.stdin.reconfigure(encoding="utf-8")


def cap_spare_memory(megabytes):
    """
    Lets MLX keep up to this many [megabytes] it has finished with. It keeps freed buffers to use again, with next to
    no limit of its own: after 83 clips and a few long recordings Whisper held 4.2 GB of them, for as long as
    the process lived, and speaking took Kokoro and Chatterbox to between 5 and 8 GB. Call it before loading the model.
    """
    import mlx.core as mx

    mx.set_cache_limit(megabytes * 1024 * 1024)


# Set on the second try, when the models weren't all in the local cache.
ONLINE = "VOICE_ENGINES_ONLINE"


def offline_first():
    """
    Keeps Hugging Face to its local cache, so a start never waits on a check for updates. Call it before importing
    anything that uses huggingface_hub, which reads the setting once.
    """
    if os.environ.get(ONLINE) != "1":
        os.environ["HF_HUB_OFFLINE"] = "1"
    else:
        os.environ.pop("HF_HUB_OFFLINE", None)


def retry_online(error):
    """
    Starts this worker again with downloads allowed, after [error] while loading offline: a model that isn't in the
    cache yet. The process keeps its pipes, so requests already sent still wait there. Raises [error] if downloads
    were allowed already.
    """
    if os.environ.get(ONLINE) == "1":
        raise error
    print(f"not in the local cache, downloading: {error}", file=sys.stderr, flush=True)
    os.environ[ONLINE] = "1"
    os.execv(sys.executable, [sys.executable, "-I", *sys.argv])
