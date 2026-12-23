# Examples

Small programs that run, each in one file you can copy.

| Example | What it shows |
| --- | --- |
| [speak.ts](speak.ts) | Text to speech. Puts notation such as "£2.50" into words, then says it into a WAV file. |
| [transcribe.ts](transcribe.ts) | Speech to text. Writes down any audio file, with the time each sentence starts. |
| [turns.ts](turns.ts) | Turn taking. Plays an audio file to the listener as if it were a microphone, and prints when the speaker starts, pauses and finishes, with the words of each turn. |

`transcribe.ts` and `turns.ts` need an Apple silicon Mac. `speak.ts` should also run on Windows, Linux and Intel Macs, but hasn't been tested there yet.

## Running them

From a clone of this repo:

```sh
npm install
python3 -m venv venv
venv/bin/python3 -m pip install -r requirements.txt

node --import tsx examples/speak.ts "It costs £2.50." speech.wav
node --import tsx examples/transcribe.ts speech.wav
node --import tsx examples/turns.ts speech.wav
```

The first run of each downloads its models. If your Python environment is somewhere else, set `VOICE_ENGINES_PYTHON` to its `python3`.

In your own project, copy the file and run it the same way with `tsx` installed, or with plain `node` on Node 23.6 or later.
