---
description: What each Listener event means, when a turn counts as over, and how to tune it for conversation or dictation.
---

# Turn taking

Works on Apple silicon Macs only. On Windows, Linux and Intel Macs, check `Recognizer.supported` first: it's `false` there.

A `Listener` hears one conversation or dictation and says what the person is doing. Silero VAD hears when there's speech, and Smart Turn judges from the sound of it whether they've finished.

```ts
import { installListener, Listener } from "voice-engines";

await installListener(); // about 11 MB, the first time only

const listener = new Listener({ python, on: { ready, speech, pause, over, aside, failed } });
listener.audio(pcm); // raw 16 kHz, 16-bit mono, in order
```

Pass audio in as it's recorded, in pieces of any length. Around 80 ms works well. Anything sent before `ready` is kept and heard.

## Events

| Event | What it means | What to do |
| --- | --- | --- |
| `ready` | The models are loaded. | Start the microphone, or show that you're listening. |
| `speech(at, since)` | The person started or carried on talking. | Stop playing the reply. |
| `pause` | They stopped, perhaps only for breath. | A good time to start transcribing, to save time if the turn is over. |
| `over` | Their turn is finished. | Take the turn's audio and call `endTurn()`. |
| `aside` | What was heard wasn't them, only the reply's [echo](/guide/echo). | Forget the audio and call `endTurn()`. |
| `failed(error)` | It stopped by itself, and hears nothing more. | Start a new `Listener`. |

`at` is in seconds of microphone audio. `since` is a clock time, in milliseconds.

**Always call `endTurn()` after `over` or `aside`.** It clears what was heard, so the next speech starts a new turn. Events still on their way about the old turn are dropped.

## When a turn is over

At 200 ms of silence, and every 400 ms after that, Smart Turn gives the chance that the person has finished. The turn is over when that reaches `threshold`, or when they've been quiet for `maxSilenceMs`.

```ts
new Listener({ python, threshold: 0.5, maxSilenceMs: 1400, on });
```

| Option | Default | Change it when |
| --- | --- | --- |
| `threshold` | `0.5` | People get cut off (raise it), or replies come late (lower it). |
| `maxSilenceMs` | `1400` | People think out loud, as in dictation (raise it). |
| `waitMs` | `900` | Rarely. It's the longest that speech waits to be judged an echo or not. |

Smart Turn can be wrong, most often when someone trails off mid-sentence. If they carry on straight after `over`, your app can join the two turns before answering. The optional `judged` event reports each decision, which helps when tuning.

## Keep a little audio from before

While a reply plays, speech is held for up to 0.9 seconds until it's known not to be the echo. `speech` then says when it really began, so keep the last couple of seconds of audio rather than starting to record at the event.

## Closing

Call `listener.close()` when the conversation ends. Each listener is its own process, so don't keep one open for a conversation that's over.
