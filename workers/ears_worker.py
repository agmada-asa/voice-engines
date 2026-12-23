"""Listening for one voice call or dictation: Silero VAD and Smart Turn v3.

src/listener.ts starts one of these per call and talks to it one JSON line at a time. It
decides when someone is speaking and when they have finished a turn; the recognisers
(whisper_worker.py, ultra-worker) and Kokoro (kokoro_worker.py) do the words.

With TitaNet's speaker embeddings (argv[2], the folder holding embedding.onnx), it also
checks whether speech sounds like the voice this call has been talking with, so other
people talking nearby don't cut the reply off, take turns or hold a turn open. That
voice is learnt only from turns the host answered, only for this call, and only once two
of them sound alike, so neither the first nor the loudest voice is assumed to be the
caller's. Nothing about any voice is written anywhere or outlives the process.

While the reply plays, and for a moment after, it also checks speech against the reply's own
audio (EchoMatch), which the host passes on piece by piece, so the reply coming back through the
mic (what a phone's or the Mac's echo canceller leaves) doesn't cut the reply off, carry it on or
take a turn. That needs no model and no learnt voice, so it works from a call's first word. The
"voice" setting turns both checks off.

In:
  {"pcm": "<base64>"}   16 kHz, 16-bit mono audio, any length, in order.
  {"config": {...}}     any of "start_ms", "pause_ms", "recheck_ms", "threshold", "voice" (0 turns the
                        voice check off).
  {"end": true, "id": n}
                        the host took the turn: forget its audio and listen afresh. With an
                        id, the turn's voice is kept aside under it until the host accepts it,
                        and every later event carries "turn": n, so the host can drop events
                        about the old turn that were already on their way.
  {"accept": n}         the host answered turn n: its voice counts towards the call's voice.
  {"reply": "<base64>", "id": n}
                        piece n of the reply, as sent to the client: 24 kHz, 16-bit mono.
  {"playing": n}        the client started playing piece n (sent in order with the mic audio). It may
                        come before piece n's "reply": the audio is placed from here when it comes.
  {"quiet": true}       the client stopped playing the reply.

Out:
  {"ready": true}                              once the models are loaded.
  {"event": "speech", "at": s}                 speech started, s seconds into the call.
  {"event": "pause", "silence_ms": m, "at": s} speech stopped; m ms of silence so far.
  {"event": "turn", "p": p, "ms": t, "silence_ms": m, "at": s}
                                               Smart Turn's chance the turn is over, p in
                                               0..1, taking t ms; sent at the first pause
                                               and again every recheck_ms of silence.
  {"event": "resume", "at": s}                 speech started again before the host took the turn.
  {"event": "partner", "known": b}             whether the call's voice is known, so speech
                                               is checked against it.
  {"event": "voice", "voice": v, "sim": x, "ms": t, "at": s, "from": f}
                                               once the call's voice is known: whether the last
                                               second of speech sounds like it. v is "caller",
                                               "other" or "unsure" (too short, or in between,
                                               such as two people at once). "other" is treated
                                               as silence from then on, and the audio from f to
                                               s seconds is left out of the turn; "unsure" is
                                               treated as the caller. Sent before the speech's
                                               pause, so the host never decides on a pause
                                               without one. When the voice stops being "other",
                                               "until" says where the left-out audio ended (v is
                                               null when it simply went quiet).
                                               While the reply may be echoing, the same event
                                               also comes from the echo check, with "echo": its
                                               match with the reply (0..1): "other" is the reply's
                                               echo; "unsure" (no voice known yet) is speech that
                                               isn't; and v null with "until" is echo the caller
                                               talked over, whose own verdict is still to come.
                                               `voice` on "speech"/"resume" is present whenever a
                                               verdict will follow: null until it does. "afterMask"
                                               on them: dated from where speech a mask (the echo's,
                                               or someone else's voice handing over with no pause)
                                               had hidden began, not from when it showed.

If the embedding model can't load or fails mid-call, the voice check turns itself off
(sending "partner" known false if it was on) and the call carries on as without it.

argv[1] is the folder holding silero_vad.onnx and smart-turn-v3.2-cpu.onnx; argv[2], if
given and holding embedding.onnx, turns the voice check on. It stops when its stdin
closes or the process that started it goes. Ears can be imported to run it on test audio.
"""

import base64
import json
import os
import sys
import time

# Started with -I, Python leaves the script's own folder off the import path.
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from voice_common import leave_with_parent

# Two threads each: the call shares the Mac with Whisper and Kokoro.
for variable in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "VECLIB_MAXIMUM_THREADS"):
    os.environ[variable] = "2"

import importlib.util

import numpy as np
import onnxruntime as rt


def whisper_audio():
    """
    mlx_whisper/audio.py on its own, for its log_mel_spectrogram (Smart Turn's input). Importing it as
    mlx_whisper.audio runs the package's __init__, which loads transcription (scipy.signal, numba): over
    half a second of every call's start spent on code this worker never uses. The file needs only mlx
    and numpy, and finds its mel filters next to itself.
    """
    package = importlib.util.find_spec("mlx_whisper").submodule_search_locations[0]
    spec = importlib.util.spec_from_file_location("voice_engines_whisper_audio", os.path.join(package, "audio.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


log_mel_spectrogram = whisper_audio().log_mel_spectrogram

RATE = 16_000
# Silero v5 takes 512 new samples at 16 kHz, after the last 64 of the chunk before.
CHUNK = 512
CONTEXT = 64
CHUNK_MS = CHUNK * 1000 / RATE
# Smart Turn reads the last 8 s of a turn.
TURN_SAMPLES = 8 * RATE
# Audio kept from before speech was detected, so the first syllable isn't lost.
PRE_ROLL = int(0.3 * RATE)

# The voice check embeds the last second of voiced audio. Below 0.5 s TitaNet's prints
# scatter widely (one synthetic voice scored 0.07 against itself on 0.4 s), so a short
# stretch needs a much lower score to count as someone else.
VOICE_WINDOW = int(1.0 * RATE / CHUNK)
VOICE_SHORT_MS = 400
# Cosine against the call's voice. Measured on TitaNet-small with eight macOS voices:
# the same voice scored 0.42+ on 0.6 s windows and 0.59+ on 1 s; others averaged 0.22-0.27.
OTHER_BELOW = 0.30
OTHER_BELOW_SHORT = 0.20
CALLER_FROM = 0.50
# Once a voice is left out, it takes this much to bring speech back in, so a run of someone
# else's speech that scores near the line doesn't flicker in and out (chatter measured up to 0.38).
UNMASK_FROM = 0.40
# Two answered turns this alike are one voice. diarize.py measured two people at most 0.40 on long
# turns; here one voice's turns scored 0.83-0.90 and a 1 s fragment of someone else reached 0.54.
SAME_TURN = 0.60
# A turn print needs this much voiced audio of its own to be kept: shorter prints scatter too much.
TURN_PRINT_MIN_S = 1.5
TURN_PRINT_MAX_S = 8.0

# The echo check compares the mic's short-time spectra with the reply's own audio. Frames are 32 ms
# windows every 16 ms, at either rate (512 samples at 16 kHz, 768 at Kokoro's 24 kHz), so their bins
# fall on the same 31.25 Hz grid; only 150 Hz to 3 kHz is compared, where a canceller's leftovers
# and a phone's speaker both keep the voice's harmonics.
ECHO_HOP = 256
ECHO_WIN = 512
ECHO_BINS = slice(5, 96)
# How far the reply's echo may sit from where the client said it started playing, in frames: a
# client's mic batches and a speaker's own delay put it later, a late `playing` earlier.
ECHO_LAGS = range(-12, 51)
# How long a piece that started playing before its audio came counts as maybe echoing (2 s, in frames).
ECHO_WAIT = 125
# Frames compared at once (256 ms), and how far below the window's peak a bin is floored: without the
# floor, the noise in the gaps between words decides the score instead of the speech.
ECHO_FRAMES = 16
ECHO_FLOOR_DB = 25.0
# The longer window (512 ms) `confirm` compares changes over, the frames of sound it needs, and the step
# of each change (48 ms: changes from one 16 ms frame to the next are mostly smeared by a room's reverberation).
ECHO_LONG = 32
ECHO_LONG_MIN = 12
ECHO_STEP = 3
# A `confirm` score at or over this, two checks in three, is the reply's echo; under ECHO_NOT, three
# running, it isn't. Measured on 84 caller utterances over a reply with no echo at all (7 lines, 4
# voices, 3 replies) and 15 echoes (5 paths and delays): callers scored at most 0.53, echo 0.53-0.95
# (most over 0.7; reverberant echo lowest), and every echo was confirmed within 504 ms of its start.
ECHO_CONFIRM = 0.6
ECHO_NOT = 0.5
# A frame within this much of the window's loudest counts as sound; half the window must be, on both sides.
ECHO_SOUND_DB = 20.0
# Scores are correlations of floored log spectra (see EchoMatch). Measured with `say` voices through
# delayed, low-passed, reverberant and clipped echo paths: an echo scored a median 0.6-0.99 at its
# own lag. Other speech over the reply mostly scores lower, but a third of callers reached 0.62 at some
# lag (up to 0.86), which is why speech is only taken for echo once `confirm` agrees (ECHO_CONFIRM).
ECHO_FROM = 0.62
ECHO_CLEAR = 0.35
# Once the call's echo has matched for a while, a score this far below its level, for three checks
# running, with the mic no quieter than the echo has been, means someone is talking over it: a caller
# as quiet as the echo brought it down by 0.25-0.35 within 100 ms; a reverberant echo dips on its own.
ECHO_DROP = 0.25
ECHO_DROP_CHECKS = 3
# A room's reverberation keeps a sound going after the reply moved on, so the reply's spectra are
# compared with a tail that fades this many dB per frame (about 240 ms to fade 60 dB): on reverberant
# echo it raised the 10th-percentile score from 0.49 to 0.54-0.58 and left others' speech unchanged.
ECHO_TAIL_DB = 4.0
# Checks (one per 32 ms chunk of voiced audio) before speech that doesn't match is let through, and
# the most spent waiting on an in-between score before it counts as the caller's anyway.
ECHO_CLEAR_CHECKS = 3
# (20 checks is 640 ms: the 512 ms `confirm` window takes about that to fill with echo; the host holds an onset 900 ms at most.)
ECHO_MAX_CHECKS = 20


class EchoMatch:
    """Whether what the mic hears is the reply coming back from the speaker.

    The host passes each piece of the reply as it is made (`add`), says when the client started playing
    it (`playing`, placed at the mic's own sample clock, since mic audio and that message share one
    stream) and when playback stopped (`quiet`). `hear` keeps the mic's recent spectra, and `score`
    says how well the latest of them match the reply's at some delay. Nothing here learns anyone's
    voice: it only matches the call's own output, so it works from the first word of a call.
    """

    def __init__(self):
        self.hann16 = np.hanning(ECHO_WIN).astype(np.float32)
        self.hann24 = np.hanning(ECHO_WIN * 3 // 2).astype(np.float32)
        self.tail = np.zeros(ECHO_WIN - ECHO_HOP, dtype=np.float32)  # mic samples carried into the next frame
        self.mic = []  # the mic's recent frames, newest last
        self.frame = 0  # number of the next mic frame
        self.pieces = {}  # piece id -> its frames, until it plays
        # piece id -> [first frame, last frame or None] of a piece that started playing before its audio came
        self.waiting = {}
        self.placed = []  # (first frame, frames) of pieces playing or played lately, oldest first
        self.recent = []  # this stretch's scores, newest last, with its `confirm` score, mic frame and level each was taken at
        self.confirmed = []
        self.frames = []
        self.levels = []
        # Scores and mic levels while the echo had the floor, newest last: how this call's echo matches and how loud it is.
        self.matched = []
        self.matched_levels = []

    @staticmethod
    def spectra(samples, window, hop, hann):
        """Log power (dB) of [samples] in frames of [window] every [hop], over ECHO_BINS."""
        count = (len(samples) - window) // hop + 1
        if count <= 0:
            return np.zeros((0, ECHO_BINS.stop - ECHO_BINS.start), dtype=np.float32)
        index = np.arange(window)[None, :] + hop * np.arange(count)[:, None]
        power = np.abs(np.fft.rfft(samples[index] * hann, axis=1)[:, ECHO_BINS]) ** 2
        return (10 * np.log10(power + 1e-12)).astype(np.float32)

    def add(self, piece_id, samples):
        """A piece of the reply as made, [samples] float at 24 kHz, kept until the client plays it."""
        frames = self.spectra(samples, ECHO_WIN * 3 // 2, ECHO_HOP * 3 // 2, self.hann24)
        # Each bin fades no faster than a room lets it (ECHO_TAIL_DB).
        for t in range(1, len(frames)):
            frames[t] = np.maximum(frames[t], frames[t - 1] - ECHO_TAIL_DB)
        # Already playing: it goes where it started, cut where playback stopped.
        if piece_id in self.waiting:
            start, stop = self.waiting.pop(piece_id)
            self.place(start, frames if stop is None else frames[:max(0, stop - start)])
            return
        self.pieces[piece_id] = frames
        for old in sorted(self.pieces)[:-16]:
            del self.pieces[old]

    def playing(self, piece_id):
        """The client started playing [piece_id] now: its echo follows from here, give or take ECHO_LAGS.

        A piece whose audio hasn't come yet is placed here once it does, so a host that fetches the audio
        after the client starts playing it still lines it up with the mic.
        """
        frames = self.pieces.pop(piece_id, None)
        if frames is None:
            self.waiting[piece_id] = [self.frame, None]
            for old in sorted(self.waiting)[:-16]:
                del self.waiting[old]
            return
        self.place(self.frame, frames)

    def place(self, start, frames):
        """Puts a playing piece's [frames] on the mic's frame clock from [start], forgetting pieces long past."""
        if len(frames):
            self.placed.append((start, frames))
        self.placed = [(first, f) for first, f in self.placed if first + len(f) + ECHO_LAGS.stop + ECHO_FRAMES > self.frame]

    def quiet(self):
        """Playback stopped now: nothing more of the reply follows."""
        self.placed = [(start, frames[:max(0, self.frame - start)]) for start, frames in self.placed if self.frame > start]
        self.pieces = {}
        for span in self.waiting.values():
            if span[1] is None:
                span[1] = self.frame

    def hear(self, chunk):
        """Adds a chunk of mic audio (float, 16 kHz) to the mic's frames."""
        samples = np.concatenate([self.tail, chunk])
        frames = self.spectra(samples, ECHO_WIN, ECHO_HOP, self.hann16)
        self.tail = samples[len(frames) * ECHO_HOP:]
        self.mic = (self.mic + list(frames))[-ECHO_LONG:]
        self.frame += len(frames)

    def loudness(self):
        """The mic's level over its last two frames, in dB over ECHO_BINS (0 before any)."""
        if not self.mic:
            return 0.0
        return float(10 * np.log10(np.mean([np.sum(10 ** (frame / 10)) for frame in self.mic[-2:]]) + 1e-12))

    def armed(self):
        """Whether some of the reply played recently enough that the mic may be hearing it now."""
        # Reply frame r can be heard as mic frame r + lag; the mic window is the last ECHO_FRAMES frames.
        earliest = self.frame - ECHO_FRAMES - (ECHO_LAGS.stop - 1)
        latest = self.frame - 1 - ECHO_LAGS.start
        # A piece playing whose audio hasn't come yet may be what the mic hears: speech waits for it.
        if any(stop is None and self.frame - start < ECHO_WAIT for start, stop in self.waiting.values()):
            return True
        return any(start <= latest and start + len(frames) - 1 >= earliest for start, frames in self.placed)

    def reference(self, first, count):
        """The reply's frames [first, first + count) on the mic's frame clock; rows of NaN where nothing played."""
        out = np.full((count, ECHO_BINS.stop - ECHO_BINS.start), np.nan, dtype=np.float32)
        for start, frames in self.placed:
            a, b = max(first, start), min(first + count, start + len(frames))
            if a < b:
                out[a - first:b - first] = frames[a - start:b - start]
        return out

    @staticmethod
    def sounding(frames):
        """How many of [frames] (log spectra) are within ECHO_SOUND_DB of the loudest: sound rather than a gap."""
        levels = 10 * np.log10(np.sum(10 ** (frames / 10), axis=1) + 1e-12)
        return int(np.sum(levels >= levels.max() - ECHO_SOUND_DB))

    def score(self, lags=ECHO_LAGS):
        """The best match of the mic's latest ECHO_FRAMES with the reply at any of [lags], and that lag; (None, None) if there's nothing to compare.

        Both sides are floored ECHO_FLOOR_DB below their own peak, then each bin's mean over time (a fixed
        filter on the echo path) and each frame's mean over bins (its loudness) are taken out, so what's
        compared is how the spectrum moves: the harmonics and syllables of one recording. The score is the
        Pearson correlation of what's left.
        """
        # Half the window must be sound, or the few frames of a word's onset decide it: the first 64 ms of a
        # caller's "No" scored 0.73 against the reply with the rest of the window floored to a constant.
        return self.compare(ECHO_FRAMES, ECHO_FRAMES // 2, False, lags)

    def confirm(self, lags=ECHO_LAGS):
        """The best match of the mic's latest ECHO_LONG frames with the reply, comparing how each frame's
        spectrum changed from the one before (None if there's nothing to compare).

        Any two voices' spectra share a shape, so on its own `score` matched a caller who talked during the
        reply with no echo at all 28 times in 84; their frame-to-frame changes only line up for one recording.
        """
        value, _ = self.compare(ECHO_LONG, ECHO_LONG_MIN, True, lags)
        return value

    def compare(self, count, minimum, changes, lags):
        """The best correlation, and its lag, of the mic's latest [count] frames with the reply's at any of [lags];
        each side needs [minimum] frames of sound (and the reply's of playing). [changes] compares each frame
        less the one before instead of the frames."""
        if len(self.mic) < count or not self.placed:
            return None, None

        def detail(frames):
            frames = np.maximum(frames, frames.max() - ECHO_FLOOR_DB)
            frames = frames - frames.mean(1, keepdims=True)
            if changes:
                frames = frames[ECHO_STEP:] - frames[:-ECHO_STEP]
            return frames - frames.mean(0)

        mic = np.array(self.mic[-count:])
        if self.sounding(mic) < minimum:
            return None, None
        mic = detail(mic)
        first = self.frame - count
        span = self.reference(first - lags.stop + 1, count + len(lags) - 1)
        best, best_lag = None, None
        for lag in lags:
            offset = lags.stop - 1 - lag
            ref = span[offset:offset + count]
            playing = ~np.isnan(ref[:, 0])
            # Enough of the window must have had the reply playing, and sounding, or a single word decides it.
            if playing.sum() < minimum:
                continue
            ref = np.where(playing[:, None], ref, np.nanmin(ref))
            if self.sounding(ref) < minimum:
                continue
            ref = detail(ref)
            value = float((mic * ref).sum() / (np.sqrt((mic * mic).sum() * (ref * ref).sum()) + 1e-9))
            if best is None or value > best:
                best, best_lag = value, lag
        return best, best_lag

    def check(self, sure=True):
        """Scores the latest frames and notes the score for the stretch; returns it, or None with nothing to compare."""
        value, _ = self.score()
        if value is None:
            return None
        # Only a score that could be echo needs confirming (a few ms): one under the line already isn't, and
        # [sure] False (the echo is masked, and only its drop matters) skips it.
        sure = 0.0 if value < self.below() else self.confirm() if sure else None
        self.confirmed = (self.confirmed + [sure])[-ECHO_MAX_CHECKS:]
        self.recent = (self.recent + [value])[-ECHO_MAX_CHECKS:]
        self.frames = (self.frames + [self.frame])[-ECHO_MAX_CHECKS:]
        self.levels = (self.levels + [self.loudness()])[-ECHO_MAX_CHECKS:]
        return value

    def matching(self, value):
        """The echo, on its own, scored [value] just now: noted as what this call's echo looks like."""
        self.matched = (self.matched + [value])[-40:]
        self.matched_levels = (self.matched_levels + [self.levels[-1] if self.levels else self.loudness()])[-40:]

    def level(self):
        """How well this call's echo has matched lately (the median while it had the floor), or None before any."""
        return float(np.median(self.matched)) if len(self.matched) >= 3 else None

    def below(self):
        """The score under which speech is taken not to be (only) echo: well under this call's echo level.

        A caller talking over the echo lowers the score without taking it near zero, since the echo is
        still in the mix, so a fixed line would let a quiet caller through only once they'd nearly finished.
        """
        level = self.level()
        return ECHO_CLEAR if level is None else min(ECHO_FROM, max(ECHO_CLEAR, level - ECHO_DROP))

    def matches(self, checks=3, needed=2):
        """Whether [needed] of the stretch's last [checks] checks matched the reply on both scores."""
        last = list(zip(self.recent[-checks:], self.confirmed[-checks:]))
        return sum(value >= ECHO_FROM and sure is not None and sure >= ECHO_CONFIRM for value, sure in last) >= needed

    def verdict(self):
        """"echo" once two of the stretch's last three checks matched on both scores, "clear" once its last
        ECHO_CLEAR_CHECKS were below either line (or after ECHO_MAX_CHECKS in between), else None."""
        if self.matches():
            return "echo"
        line = self.below()
        if len(self.recent) >= ECHO_CLEAR_CHECKS and all(value < line for value in self.recent[-ECHO_CLEAR_CHECKS:]):
            return "clear"
        last = self.confirmed[-ECHO_CLEAR_CHECKS:]
        if len(last) >= ECHO_CLEAR_CHECKS and all(sure is not None and sure < ECHO_NOT for sure in last):
            return "clear"
        if len(self.recent) >= ECHO_MAX_CHECKS:
            return "clear"
        return None

    def dropped(self, checks=ECHO_DROP_CHECKS):
        """Whether the last [checks] scores fell below the line with the mic no quieter than the echo has
        been: the mic hears more than the echo. A dip with the mic quieter is the echo's own soft stretch."""
        if len(self.recent) < checks or max(self.recent[-checks:]) >= self.below():
            return False
        if len(self.matched_levels) < 3:
            return True
        return float(np.mean(self.levels[-checks:])) >= float(np.median(self.matched_levels)) - 1.0

    def drop_frame(self):
        """The mic frame where the stretch's latest run of scores below the line began, or None."""
        line, start = self.below(), None
        for value, frame in zip(reversed(self.recent), reversed(self.frames)):
            if value >= line:
                break
            # A score covers the ECHO_FRAMES before it; the new voice came in during the newest of them.
            start = frame - ECHO_FRAMES // 2
        return start

    def fresh(self):
        """A new stretch of speech: its verdict starts afresh."""
        self.recent, self.frames, self.levels, self.confirmed = [], [], [], []


def session(path):
    """An ONNX session for the CPU, single-threaded between operators."""
    options = rt.SessionOptions()
    options.inter_op_num_threads = 1
    options.intra_op_num_threads = 2
    options.execution_mode = rt.ExecutionMode.ORT_SEQUENTIAL
    options.graph_optimization_level = rt.GraphOptimizationLevel.ORT_ENABLE_ALL
    options.add_session_config_entry("session.intra_op.allow_spinning", "0")
    return rt.InferenceSession(path, sess_options=options, providers=["CPUExecutionProvider"])


class Silero:
    """Silero VAD v5 over a stream of 512-sample chunks, carrying its state and context."""

    def __init__(self, model):
        self.model = model
        self.state = np.zeros((2, 1, 128), dtype=np.float32)
        self.context = np.zeros((1, CONTEXT), dtype=np.float32)
        self.sr = np.array(RATE, dtype=np.int64)

    def prob(self, chunk):
        """The chance [chunk] (512 float samples) is speech."""
        x = np.concatenate([self.context, chunk[np.newaxis, :]], axis=1)
        out, self.state = self.model.run(None, {"input": x, "state": self.state, "sr": self.sr})
        self.context = x[:, -CONTEXT:]
        return float(out[0][0])


class Voiceprints:
    """TitaNet speaker embeddings through sherpa-onnx, one thread, unit length."""

    def __init__(self, path):
        import sherpa_onnx

        config = sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=path, num_threads=1)
        self.extractor = sherpa_onnx.SpeakerEmbeddingExtractor(config)

    def of(self, samples):
        """The unit-length embedding of [samples] (float, 16 kHz)."""
        stream = self.extractor.create_stream()
        stream.accept_waveform(RATE, samples)
        stream.input_finished()
        vector = np.array(self.extractor.compute(stream), dtype=np.float32)
        return vector / (np.linalg.norm(vector) or 1)


class Ears:
    """One call's listening: feed it audio, and it calls [emit] with each event above.

    [models] holds Silero and Smart Turn; [embedding], when given, is TitaNet's model and
    turns the voice check on. Time is the audio's own, so a test can run it faster than real time.
    """

    def __init__(self, models, embedding=None, emit=None):
        self.emit = emit or (lambda message: print(json.dumps(message), flush=True))
        self.vad = session(os.path.join(models, "silero_vad.onnx"))
        self.turn_model = session(os.path.join(models, "smart-turn-v3.2-cpu.onnx"))
        self.prints = self.load_prints(embedding)
        self.settings = {
            # Voiced audio needed before it counts as speech (filters clicks and coughs).
            "start_ms": 96,
            # Silence after speech before Smart Turn is first asked.
            "pause_ms": 200,
            # Further silence between later asks, as more silence makes an ending likelier.
            "recheck_ms": 400,
            # Silero's speech probability: above `on` is voiced; below `off` is silence (hysteresis).
            "on": 0.5,
            "off": 0.35,
            # Whether speech is checked against the call's voice (needs the embedding model).
            "voice": 1,
            # Voiced audio before a stretch's first voice check, and between later ones.
            "voice_first_ms": 480,
            "voice_every_ms": 480,
            # Silence after which the next speech is checked afresh rather than as more of the same.
            "voice_hold_ms": 600,
            # Shortest speech worth a check at all; shorter is "unsure".
            "voice_min_ms": 250,
        }
        # Warm the models so the first real turn isn't slow.
        Silero(self.vad).prob(np.zeros(CHUNK, dtype=np.float32))
        self.turn_probability(np.zeros(RATE, dtype=np.float32))
        self.silero = Silero(self.vad)

        self.pending = np.zeros(0, dtype=np.float32)  # samples not yet a whole chunk
        self.heard = 0  # samples processed since the call started
        self.recent = np.zeros(0, dtype=np.float32)  # the last PRE_ROLL samples, for the next turn's start
        self.turn = []  # chunks of the turn in progress, pre-roll included, masked chunks zeroed
        self.turn_raw = []  # the same chunks as heard, so a mask can be taken back
        self.turn_first = 0  # chunk number (see self.chunks) of self.turn[1], the first after the pre-roll
        self.speaking = False  # inside a stretch of speech
        self.in_turn = False  # speech heard that the host hasn't taken yet
        self.voiced_ms = 0.0  # voiced audio in a row while not yet speaking
        self.silence_ms = 0.0  # silence since speech last stopped
        self.next_ask_ms = 0.0  # silence at which Smart Turn is next asked
        # Chunks processed since the call started; the chunk being processed is number self.chunks.
        self.chunks = 0

        # The voice check. The window is recent voiced chunks as (number, samples).
        self.window = []
        self.window_new_ms = 0.0  # voiced audio added since the last check
        self.window_quiet_ms = 0.0  # silence since the window last grew
        self.verdict = None  # the last check's verdict for this run of speech; None until its first
        self.masked = False  # the last check said "other": voiced audio counts as silence
        self.clear_from = 0  # first chunk number a mask may reach: the last non-other check covered those before
        self.last_other = 0  # chunk number of the last "other" verdict: later chunks are unmasked if the voice changes
        self.turn_voice = []  # (number, samples) of the turn's voiced, unmasked chunks, for its print
        self.held = {}  # turn id -> (print, seconds), waiting for the host to accept it
        self.accepted = []  # (print, seconds) of answered turns, this call only
        self.partner = None  # the call's voice, once two answered turns agree
        # The echo check: the reply's own audio, which needs no model and no learnt voice.
        self.echo = EchoMatch()
        self.echo_masked = False  # the mask is on because the speech matched the reply's echo
        self.mask_resumed = None  # where speech a mask had hidden began, for the next onset (seconds)

    @staticmethod
    def load_prints(embedding):
        """TitaNet from [embedding], warmed; None when it's absent or won't load, so the call goes on without the check."""
        if not embedding or not os.path.exists(embedding):
            return None
        try:
            prints = Voiceprints(embedding)
            prints.of(np.zeros(RATE // 2, dtype=np.float32) + 1e-3)
            return prints
        except Exception as error:  # noqa: BLE001 - optional: any failure only turns the check off
            print(f"voice check off: {error}", file=sys.stderr, flush=True)
            return None

    def drop_voice(self, error):
        """Turns the voice check off for the rest of the call after [error], telling the host to stop waiting on it."""
        print(f"voice check off: {error}", file=sys.stderr, flush=True)
        known = self.partner is not None
        if self.masked:
            self.emit({"event": "voice", "voice": None, "at": self.now(), "until": self.now()})
        self.prints, self.partner, self.masked, self.window, self.verdict = None, None, False, [], None
        self.held, self.accepted, self.echo_masked = {}, [], False
        self.echo.fresh()
        if known:
            self.emit({"event": "partner", "known": False})

    def knows_voice(self):
        """Whether speech is being checked against a known voice for the call."""
        return self.prints is not None and bool(self.settings["voice"]) and self.partner is not None

    def checking(self):
        """Whether speech gets a verdict: against the call's known voice, or against the reply while it may be echoing."""
        return self.knows_voice() or (bool(self.settings["voice"]) and self.echo.armed())

    def configure(self, config):
        """Applies host settings; unknown keys are ignored."""
        self.settings.update({key: float(value) for key, value in config.items() if key in self.settings})

    def end(self, turn_id=None):
        """The host took the turn: forget it, keeping its voice under [turn_id] until accepted."""
        if turn_id is not None and self.prints is not None:
            voiced = [samples for _, samples in self.turn_voice[-int(TURN_PRINT_MAX_S * RATE / CHUNK):]]
            seconds = len(voiced) * CHUNK / RATE
            if seconds >= TURN_PRINT_MIN_S:
                try:
                    self.held[turn_id] = (self.prints.of(np.concatenate(voiced)), seconds)
                except Exception as error:  # noqa: BLE001 - optional check
                    self.drop_voice(error)
                # Only the last few are ever accepted; older ones went on into later turns.
                for old in sorted(self.held)[:-4]:
                    del self.held[old]
        self.turn, self.turn_raw, self.in_turn, self.speaking, self.voiced_ms, self.silence_ms = [], [], False, False, 0.0, 0.0
        # Each turn's print is its own speech only. The host may carry earlier turns' words into an
        # answered one, but those can be someone else's (a bystander, then the caller going on), so
        # they never count towards the call's voice.
        self.turn_voice = []
        if not self.masked:
            # The next speech is judged on its own voice, not on the end of this turn's.
            self.window, self.verdict, self.window_new_ms = [], None, 0.0
            self.clear_from = self.chunks + 1
            self.echo.fresh()

    def accept(self, turn_id):
        """The host answered [turn_id]: its voice joins this call's, which is known once two agree."""
        held = self.held.pop(turn_id, None)
        if held is None:
            return
        self.accepted = (self.accepted + [held])[-8:]
        known = self.partner is not None
        # The voice heard in the most answered turns, the latest winning a tie; never just the first.
        best, group = -1, []
        for i, (vector, _) in enumerate(self.accepted):
            alike = [j for j, (other, _) in enumerate(self.accepted) if float(vector @ other) >= SAME_TURN]
            if len(alike) >= 2 and len(alike) >= best:
                best, group = len(alike), alike
        if group:
            total = sum(self.accepted[j][0] * self.accepted[j][1] for j in group)
            self.partner = total / (np.linalg.norm(total) or 1)
        else:
            self.partner = None
        if known != (self.partner is not None):
            self.emit({"event": "partner", "known": self.partner is not None})

    def turn_probability(self, audio):
        """Smart Turn v3's chance that [audio] (float samples of the turn so far) ends a turn.

        Mirrors pipecat-ai/smart-turn's inference.py: the last 8 s, zero-padded at the
        start, normalised to zero mean and unit variance over all 8 s, then Whisper's
        80-band log-mel features. mlx-whisper's log_mel_spectrogram computes the same
        features as transformers' WhisperFeatureExtractor, without needing transformers.
        """
        audio = audio[-TURN_SAMPLES:]
        if len(audio) < TURN_SAMPLES:
            audio = np.pad(audio, (TURN_SAMPLES - len(audio), 0))
        audio = (audio - audio.mean()) / np.sqrt(audio.var() + 1e-7)
        features = np.array(log_mel_spectrogram(audio.astype(np.float32), n_mels=80)).T[:, :800]
        out = self.turn_model.run(None, {"input_features": features[np.newaxis].astype(np.float32)})
        return float(out[0].reshape(-1)[0])

    def now(self):
        """Seconds of audio processed so far."""
        return round(self.heard / RATE, 3)

    def check_voice(self):
        """Compares the voice window with the call's voice and emits the verdict.

        Runs once the window has grown by voice_first_ms (or voice_every_ms after a verdict), or at
        a pause when this run of speech has no verdict yet. "other" masks this window's audio out
        of the turn and treats the voice as silence until a later check says otherwise. With no voice
        known for the call (only the echo check on), the pause gets the echo check's verdict instead.
        """
        ms = min(len(self.window), VOICE_WINDOW) * CHUNK_MS
        if not self.knows_voice():
            echo = self.echo.recent[-1] if self.echo.recent else 0.0
            return self.settle("other" if self.echo.verdict() == "echo" else "unsure", None, ms, echo=echo)
        took = None
        if ms < self.settings["voice_min_ms"]:
            verdict, sim = "unsure", None
        else:
            started = time.perf_counter()
            try:
                vector = self.prints.of(np.concatenate([samples for _, samples in self.window[-VOICE_WINDOW:]]))
            except Exception as error:  # noqa: BLE001 - optional check: the call carries on without it
                return self.drop_voice(error)
            sim = float(vector @ self.partner)
            below = OTHER_BELOW_SHORT if ms < VOICE_SHORT_MS else OTHER_BELOW
            if self.masked:
                below = UNMASK_FROM
            verdict = "other" if sim < below else "caller" if sim >= CALLER_FROM else "unsure"
            took = (time.perf_counter() - started) * 1000
        self.settle(verdict, sim, ms, took)

    def settle(self, verdict, sim, ms, took=None, echo=None):
        """Emits a verdict on the latest speech and applies it to the turn.

        [sim] is TitaNet's score against the call's voice, None when it wasn't asked; [echo] is the echo
        check's score against the reply, None when it wasn't asked. "other" masks the window's audio out
        of the turn and treats the voice as silence until a later verdict; any other verdict with a score
        stands for this speech and brings back what came after the last "other". A verdict with neither
        score was too short to judge: it answers the coming pause without standing for what follows.
        """
        first = max(self.window[-VOICE_WINDOW:][0][0], self.clear_from)
        message = {"event": "voice", "voice": verdict, "sim": None if sim is None else round(sim, 3), "ms": round(ms), "at": self.now()}
        if took is not None:
            message["took_ms"] = round(took, 1)
        if echo is not None:
            message["echo"] = round(echo, 3)
        if verdict == "other":
            message["from"] = round((first - 1) * CHUNK / RATE, 3)
            # Leave that audio out of the turn, for Smart Turn and the turn's print as for the host's Whisper.
            # The chunk being processed isn't in the turn yet; it goes in masked.
            if self.in_turn:
                for number in range(max(first, self.turn_first), self.chunks):
                    position = number - self.turn_first + 1
                    if 0 < position < len(self.turn):
                        self.turn[position] = np.zeros(CHUNK, dtype=np.float32)
            self.turn_voice = [(number, samples) for number, samples in self.turn_voice if number < first]
            self.last_other = self.chunks
        elif sim is None and echo is None:
            # Too short to judge: this answers the pause the host is about to get, but doesn't stand
            # for what follows, so the next speech waits for a real verdict.
            self.emit(message)
            return
        else:
            self.clear_from = self.chunks + 1
            if self.masked:
                # The voice changed since the last check: what came after it goes back in, since it may
                # be the caller's first words; only what was judged "other" stays out. Their next onset is
                # dated from there too, so the turn's audio starts with those words rather than after them.
                message["until"] = round(self.last_other * CHUNK / RATE, 3)
                self.mask_resumed = round((self.last_other + 1) * CHUNK / RATE, 3)
                if self.in_turn:
                    for number in range(max(self.last_other + 1, self.turn_first), self.chunks):
                        position = number - self.turn_first + 1
                        if 0 < position < len(self.turn):
                            self.turn[position] = self.turn_raw[position]
        self.verdict = verdict
        self.window_new_ms = 0.0
        self.emit(message)
        was = self.masked
        self.masked = verdict == "other"
        self.echo_masked = self.masked and echo is not None
        if self.masked and not was and self.speaking:
            # Someone else has the floor: for the turn, the caller went quiet as they started.
            self.speaking = False
            self.voiced_ms = 0.0
            self.silence_ms = (self.chunks - first + 1) * CHUNK_MS
            self.next_ask_ms = self.settings["pause_ms"]
            self.emit({"event": "pause", "silence_ms": round(self.silence_ms), "at": self.now(), "voice": "other"})

    def track_voice(self, chunk, p):
        """Keeps the voice window up to date with [chunk] (Silero said [p]) and runs checks when due."""
        if p >= self.settings["on"]:
            self.window = (self.window + [(self.chunks, chunk)])[-VOICE_WINDOW * 2:]
            self.window_new_ms += CHUNK_MS
            self.window_quiet_ms = 0.0
        else:
            self.window_quiet_ms += CHUNK_MS
            if self.window and self.window_quiet_ms >= self.settings["voice_hold_ms"]:
                self.start_afresh()
                return
        if not self.window:
            return
        if p >= self.settings["on"] and self.settings["voice"] and self.echo.armed():
            self.check_echo()
        # While the reply's echo has the floor, the echo check decides when it ends; the voice check waits.
        if not self.knows_voice() or self.echo_masked:
            return
        due = self.settings["voice_first_ms"] if self.verdict is None else self.settings["voice_every_ms"]
        if p >= self.settings["on"] and self.window_new_ms >= due:
            self.check_voice()

    def start_afresh(self):
        """A pause long enough that the next speech gets its own verdict; a mask, if on, ends now."""
        if self.masked:
            self.emit({"event": "voice", "voice": None, "at": self.now(), "until": self.now()})
        self.window, self.verdict, self.masked, self.echo_masked, self.window_new_ms = [], None, False, False, 0.0
        self.clear_from = self.chunks + 1
        self.mask_resumed = None
        self.echo.fresh()

    def check_echo(self):
        """Scores the latest voiced chunk against the reply's echo and acts on the stretch's verdict.

        Speech with no verdict yet is "other" once it matches the reply (on both scores: EchoMatch.matches),
        and, while no voice is known for the call, let through as "unsure" once it clearly doesn't. Speech
        already judged someone's needs three matching checks in a row before it's taken for echo, so a long turn isn't masked
        on a chance match. Echo that stops matching (the caller talking over it) ends its mask without
        a verdict of its own, so what follows is judged afresh rather than let through as the caller's.
        """
        value = self.echo.check(sure=not self.masked)
        if value is None:
            return
        ms = min(len(self.window), VOICE_WINDOW) * CHUNK_MS
        if self.masked:
            if not self.echo_masked:
                return
            if self.echo.dropped():
                self.end_echo(value)
            elif value >= ECHO_FROM:
                # The echo on its own: what this call's echo scores, for telling when someone talks over it.
                self.echo.matching(value)
                self.last_other = self.chunks
            return
        verdict = self.echo.verdict()
        if self.verdict is None:
            if verdict == "echo":
                self.settle("other", None, ms, echo=value)
            elif verdict == "clear" and not self.knows_voice():
                self.settle("unsure", None, ms, echo=value)
        elif self.echo.matches(3, 3):
            self.settle("other", None, ms, echo=value)

    def end_echo(self, value):
        """The echo mask ends: speech since the last echo verdict goes back into the turn, with no verdict yet.

        The next onset is dated from where the match began to fall, not from when the mask came off,
        so a caller who talked over the echo has their speech counted from its start (for a cut-in).
        """
        # The echo had the floor up to where the match began to fall, or the last check that matched it if that
        # was earlier: a check can still match while the caller's first syllable is in its window, and masking
        # that syllable could drop a "don't".
        began = self.echo.drop_frame()
        until = self.last_other
        if began is not None:
            until = max(0, min(until, int(began * ECHO_HOP / CHUNK) - 1))
            self.mask_resumed = round((until + 1) * CHUNK / RATE, 3)
        self.emit({"event": "voice", "voice": None, "at": self.now(), "until": round(until * CHUNK / RATE, 3), "echo": round(value, 3)})
        if self.in_turn:
            for number in range(max(until + 1, self.turn_first), self.chunks):
                position = number - self.turn_first + 1
                if 0 < position < len(self.turn):
                    self.turn[position] = self.turn_raw[position]
        # What's judged next is the speech since the echo, not the echo itself.
        self.window = [(number, samples) for number, samples in self.window if number > until]
        self.window_new_ms = len(self.window) * CHUNK_MS
        self.verdict, self.masked, self.echo_masked = None, False, False
        self.clear_from = until + 1
        self.echo.fresh()

    def feed(self, samples):
        """Listens to [samples] (float, 16 kHz) and emits whatever they change."""
        self.pending = np.concatenate([self.pending, samples])
        settings = self.settings
        while len(self.pending) >= CHUNK:
            chunk, self.pending = self.pending[:CHUNK], self.pending[CHUNK:]
            self.heard += CHUNK
            self.chunks += 1
            p = self.silero.prob(chunk)
            self.echo.hear(chunk)
            checking = self.checking()
            if not checking and self.masked:
                # The reply's echo had the floor and the reply is long over: nothing is masked any more.
                self.start_afresh()
            if checking:
                self.track_voice(chunk, p)
                if self.masked:
                    # Someone else talking: silence as far as the turn is concerned.
                    p = 0.0
            if self.in_turn:
                self.turn.append(np.zeros(CHUNK, dtype=np.float32) if checking and self.masked else chunk)
                self.turn_raw.append(chunk)
            else:
                self.recent = np.concatenate([self.recent, chunk])[-PRE_ROLL:]
            if self.prints is not None and p >= settings["on"]:
                # Kept from before the onset too, so a turn's print starts with its first syllables.
                self.turn_voice = (self.turn_voice + [(self.chunks, chunk)])[-int(TURN_PRINT_MAX_S * RATE / CHUNK):]

            if not self.speaking:
                self.voiced_ms = self.voiced_ms + CHUNK_MS if p >= settings["on"] else 0.0
                if self.voiced_ms >= settings["start_ms"]:
                    self.speaking = True
                    self.silence_ms = 0.0
                    onset = {"at": self.now()}
                    if checking:
                        # None: this speech's verdict is still to come, and the host may wait for it.
                        onset["voice"] = self.verdict
                    if self.in_turn:
                        if self.mask_resumed is not None:
                            onset["at"], onset["afterMask"] = min(onset["at"], self.mask_resumed), True
                        self.emit({"event": "resume", **onset})
                    else:
                        self.in_turn = True
                        self.turn = [self.recent.copy()]
                        self.turn_raw = [self.turn[0]]
                        self.turn_first = self.chunks + 1
                        self.recent = np.zeros(0, dtype=np.float32)
                        self.turn_voice = self.turn_voice[-int(self.voiced_ms / CHUNK_MS):]
                        onset["at"] = round((self.heard / RATE) - self.voiced_ms / 1000, 3)
                        if self.mask_resumed is not None:
                            onset["at"], onset["afterMask"] = min(onset["at"], self.mask_resumed), True
                        self.emit({"event": "speech", **onset})
                    self.mask_resumed = None
                elif self.in_turn:
                    self.silence_ms += CHUNK_MS
            elif p < settings["off"]:
                if checking and self.verdict is None and self.window:
                    # The host decides on a pause: give it this speech's verdict first.
                    self.check_voice()
                if self.speaking:
                    self.speaking = False
                    self.voiced_ms = 0.0
                    self.silence_ms = CHUNK_MS
                    self.next_ask_ms = settings["pause_ms"]
                    self.emit({"event": "pause", "silence_ms": 0, "at": self.now()})

            # Ask Smart Turn at the first pause, then again as the silence grows.
            if self.in_turn and not self.speaking and self.silence_ms >= self.next_ask_ms:
                started = time.perf_counter()
                probability = self.turn_probability(np.concatenate(self.turn))
                self.emit({
                    "event": "turn",
                    "p": round(probability, 3),
                    "ms": round((time.perf_counter() - started) * 1000, 1),
                    "silence_ms": round(self.silence_ms),
                    "at": self.now(),
                })
                self.next_ask_ms = self.silence_ms + settings["recheck_ms"]


def main():
    """Runs one call's ears over stdin and stdout, as described at the top."""
    leave_with_parent()
    embedding = os.path.join(sys.argv[2], "embedding.onnx") if len(sys.argv) > 2 else None
    taken = {}  # {"turn": n} once the host has taken turn n, stamped on every event
    ears = Ears(sys.argv[1], embedding, lambda message: print(json.dumps({**message, **taken}), flush=True))
    ears.emit({"ready": True})
    for line in sys.stdin:
        request = json.loads(line)
        if "config" in request:
            ears.configure(request["config"])
        elif request.get("end"):
            ears.end(request.get("id"))
            if request.get("id") is not None:
                taken["turn"] = request["id"]
        elif "accept" in request:
            ears.accept(request["accept"])
        elif "reply" in request:
            ears.echo.add(request["id"], np.frombuffer(base64.b64decode(request["reply"]), dtype="<i2").astype(np.float32) / 32768)
        elif "playing" in request:
            ears.echo.playing(request["playing"])
        elif request.get("quiet"):
            ears.echo.quiet()
        elif "pcm" in request:
            ears.feed(np.frombuffer(base64.b64decode(request["pcm"]), dtype="<i2").astype(np.float32) / 32768)


if __name__ == "__main__":
    main()
