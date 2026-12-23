---
description: How to stop an app hearing its own reply through the microphone, while people can still cut in.
---

# Echo and cutting in

When a reply plays through a speaker, the microphone hears it too. Without help, an app stops its own reply, or answers itself. The browser's or system's echo cancellation removes most of it, and this deals with what's left.

Two checks work together. One compares the sound of what's heard with the reply's own audio. The other compares the words, for echo too damaged to recognise by its sound.

## Tell the listener about the reply

Give each piece of the reply an id that goes up through the conversation, then:

```ts
import { pcmOf } from "voice-engines";

listener.says(id, text); // as soon as you know what the piece will say
listener.reply(id, pcmOf(wav)); // its audio: raw 24 kHz, 16-bit mono, as Kokoro makes it
listener.playing(id); // the moment it starts playing
listener.quiet(); // if playback stops before the end
```

- **Send `playing` as soon as sound starts**, within about 0.2 seconds. That's how the echo is lined up with the reply.
- **Send it even if the audio is still on its way.** The audio is lined up when it comes, as long as that's within 2 seconds.
- **Pieces should be a sentence or so.** Shorter ones also start sooner.

Speech that turns out to be the echo never reaches `speech`. If that's all a turn held, you get `aside` instead of `over`.

## Check the words too

An echo canceller takes about a second to settle each time a reply starts. What it lets through until then no longer sounds like the reply, but a recogniser still writes down most of its letters.

So before acting on a turn or a caption, ask whether it's only the reply's words:

```ts
const { text } = await recognizer.transcribe(said, { fast: true });
if (listener.echoed(text, from)) return; // only the reply
```

`from` is where the audio starts, in samples since the listener's first audio. Commands such as "stop", "wait" and "yes" always count as the person's, even when the reply is saying them too. So does anything said once the reply has finished: "a queue" is an answer to "is it a stack or a queue?", not its echo.

## Clean a turn before transcribing it

If someone talks just after the echo, a turn's audio can hold both. `clean` silences the echo where a pause separates it from the person's words:

```ts
const { audio, mixed } = listener.clean(said, from);
```

When the two ran together, the audio is left whole and `mixed` is `true`: the words may not all be theirs.

## What it can't do

- It doesn't replace echo cancellation. Ask for `echoCancellation: true` when you open a microphone in a browser.
- It only knows about the reply you pass in. A television or another person in the room is heard as the person talking.
