---
description: Which processes voice-engines starts, when models load and unload, shutting down, and what each error means.
---

# Processes and failures

## How the models run

Each model has its own process, started when it's first needed:

- **Parakeet Ultra, Whisper, Kokoro and Chatterbox** each have one, shared by everything that uses the same `Recognizer`, `Kokoro` or `Chatterbox`. Keep one of each for the life of your app.
- **Each `Listener`** has its own, from when you create it until you `close()` it.

A model unloads after ten minutes with nothing asked of it, to give its memory back. The next request loads it again. `idleMs` changes the time for `Kokoro`, `Chatterbox`, `Ultra` and `Whisper`.

Call `warm()` when you can tell that speech is coming, such as when someone opens a call, so the first request doesn't wait for a model to load.

## Shutting down

```ts
listener.close();
await Promise.all([recognizer.stop(), kokoro.stop()]);
```

`stop()` lets a model finish what it's working on, for up to two seconds. Speech still waiting its turn is rejected. When your app is exiting and can't wait, `killNow()` ends the processes at once. If your app crashes, they notice and exit by themselves.

## When something fails

Requests reject with a `WorkerError`, whose `kind` says what to do:

| `kind` | What it means | What to do |
| --- | --- | --- |
| `missing` | There's no Python at the path you gave, or Parakeet Ultra isn't installed yet. | Check `python`. `Recognizer` handles Parakeet Ultra for you. |
| `loading` | The model didn't load in time. | Try again. It may still be downloading. |
| `timeout` | It didn't answer in time, and was restarted. | Try again. |
| `stopped` | Its process ended. | Try again: the next request starts a new one. If it keeps happening, `message` says why, such as a Python package that isn't installed. |
| `failed` | The model couldn't load, or answered with an error such as having nothing to say. | Read `message`. |

A model that breaks doesn't take your app with it, and needs no clean-up from you.

A `Listener` doesn't restart by itself, because the conversation it was hearing is lost. It calls `failed` once, and you start a new one.

## Logs

`Recognizer`, `Kokoro`, `Chatterbox` and `Listener` take a `log` function for diagnostics. It's told what went wrong, never anyone's words, so it's safe to keep. Without it, a failed Parakeet Ultra install is silent and Whisper carries on doing the work.
