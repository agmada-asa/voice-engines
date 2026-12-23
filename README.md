# voice-engines

**Speech to text, turn taking and text to speech for voice apps, running on your own machine.**

It gives a Node app the parts of a spoken conversation that are hard to get right: words written down as they're said, knowing when someone has finished talking, not mistaking the reply's own echo for them, and a voice that pauses where a reader would. Nothing is sent to a cloud service once the models are downloaded.

Your app keeps the microphone, the speaker, the agent and the interface.

```ts
import { installListener, Kokoro, Listener, pcmOf, Recognizer } from "voice-engines";

const python = "/path/to/venv/bin/python3"; // with requirements.txt installed
const recognizer = new Recognizer({ python });
const kokoro = new Kokoro({ python });
await Promise.all([recognizer.warm(true), kokoro.warm(), installListener()]);

let turn: Buffer[] = [];
const listener = new Listener({
  python,
  on: {
    ready: () => openMic((pcm) => { turn.push(pcm); listener.audio(pcm); }), // 16 kHz, 16-bit mono
    speech: () => {},   // they started talking
    pause: () => {},    // they stopped, perhaps for breath
    aside: () => { turn = []; listener.endTurn(); }, // that was only the reply's echo
    over: async () => { // they've finished
      const said = Buffer.concat(turn);
      turn = [];
      listener.endTurn();
      const { text } = await recognizer.transcribe(said);
      const wav = await kokoro.speak({ text: await answer(text), voice: "af_heart" });
      listener.reply(1, pcmOf(wav)); // so its echo can be recognised
      play(wav, { onStart: () => listener.playing(1), onStop: () => listener.quiet() });
    },
    failed: console.error,
  },
});
```

## What's in it

| Part | What it does | Models |
| --- | --- | --- |
| `Recognizer` | Speech to text. Parakeet Ultra writes a sentence in about 0.05 s, and Whisper takes over when Ultra isn't sure, isn't installed or doesn't know the language. `caption` writes down unfinished speech. | Parakeet Ultra (Core ML), Whisper large-v3-turbo (MLX) |
| `Listener` | Says when the caller starts, pauses and finishes, and ignores the reply coming back through the mic. | Silero VAD, Smart Turn v3.2 |
| `Kokoro` | Text to speech, with the silence around each piece cut to a natural pause, and British pronunciations for British voices. | Kokoro-82M (MLX, or ONNX on the CPU) |
| `voice-engines/text` | Puts notation into words before it's spoken: "£2.50", "3/4", "x²", "→". Works in a browser. | None |

Each model runs in its own process, loads when it's first needed, and unloads after ten idle minutes. Every process stops with the app that started it. A model that breaks is restarted by the next request.

## What it needs

- Node 22 or later. ESM only.
- Python 3.10 to 3.13 with `requirements.txt` installed:

  ```sh
  python3 -m venv venv
  venv/bin/python3 -m pip install -r node_modules/voice-engines/requirements.txt
  ```
- **Speech to text** needs an Apple silicon Mac. Parakeet Ultra also needs Xcode's command line tools: its worker is built on your Mac the first time, which takes a few minutes in the background. Whisper does the work until then.
- **Text to speech** runs on macOS and Linux, faster on Apple silicon.

Models download the first time they're used: about 600 MB for Parakeet Ultra, 1.6 GB for Whisper and 11 MB for listening. Parakeet Ultra and the listening models are kept in `~/Library/Application Support/voice-engines` and shared by every app that uses this package (`VOICE_ENGINES_DIR` moves it). Whisper and Kokoro go in the Hugging Face cache.

## Good to know

- `transcribe` takes a `prompt` of names and terms to expect. Only Whisper can use it, so an unusual word that Parakeet Ultra is sure it heard isn't corrected.
- `fast: true` gives Whisper one pass. Use it in conversation, where a late answer is worse than a slightly doubtful one.
- The echo check needs the reply's audio and `playing` as it starts, give or take 0.2 s. Send `playing` straight away even if the audio is still on its way: it's lined up from there when it comes, within 2 s. Without them, a loud speaker can interrupt itself. It adds to the browser's echo cancellation rather than replacing it.
- An echo canceller takes about a second to settle each time a reply starts, and lets scraps through that no longer sound like the reply. Pass each piece's words to `says`, and drop a turn or caption when `echoed(text, from)` says its words are only the reply's. Commands such as "stop" and "wait" are always the caller's.
- While a reply plays, speech is held for up to 0.9 s until it's known not to be the echo. `speech` then says when it really started, so keep the last couple of seconds of audio.
- Errors are `WorkerError`s with a `kind`: `missing`, `loading`, `timeout`, `stopped` or `failed`.

## Credits

Parakeet Ultra's Core ML model is by [FluidInference](https://huggingface.co/FluidInference/parakeet-ultra-coreml), from Moondream's and NVIDIA's work, under CC BY 4.0: credit it if your app uses it. It runs through [FluidAudio](https://github.com/FluidInference/FluidAudio). Thanks also to [Whisper](https://github.com/openai/whisper) and [MLX](https://github.com/ml-explore/mlx-examples), [Silero VAD](https://github.com/snakers4/silero-vad), [Smart Turn](https://github.com/pipecat-ai/smart-turn) and [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M).

MIT licensed. The models have their own licences.
