---
layout: home
head:
  - - meta
    - { property: "og:type", content: "website" }
  - - meta
    - { property: "og:url", content: "https://voice-engines.allenasa.com/" }
  - - meta
    - { property: "og:title", content: "voice-engines · Local speech for your app" }
  - - meta
    - { property: "og:description", content: "Speech to text, turn taking and text to speech for Node apps, on your own machine." }
  - - meta
    - { property: "og:image", content: "https://voice-engines.allenasa.com/og.png" }
  - - meta
    - { property: "og:image:type", content: "image/png" }
  - - meta
    - { property: "og:image:width", content: "1200" }
  - - meta
    - { property: "og:image:height", content: "630" }
  - - meta
    - { property: "og:image:alt", content: "voice-engines: Local speech for your app, with a microphone, a waveform, an ear and a speaker." }
  - - meta
    - { name: "twitter:card", content: "summary_large_image" }
hero:
  text: Local speech for your app
  tagline: Write down what people say, know when they've finished, and talk back. Every model runs on your own machine.
  actions:
    - theme: brand
      text: Get started
      link: /guide/getting-started
    - theme: alt
      text: Mac, Windows or Linux?
      link: /models/platforms#what-runs-where
# Shown by HomeHighlights.vue. Icons are Lucide names.
highlights:
  - icon: captions
    title: Quick speech to text
    details: Parakeet Ultra writes down a sentence in about 0.05 seconds on an Apple silicon Mac. Whisper checks what it isn't sure of.
    link: /guide/speech-to-text
  - icon: hourglass
    title: Knows when you've finished
    details: Smart Turn listens to how a sentence ends, so a pause for breath usually isn't taken for the end of a turn.
    link: /guide/turn-taking
  - icon: ear
    title: Doesn't answer itself
    details: The reply coming back through the microphone is recognised and ignored, while a real interruption still gets through.
    link: /guide/echo
  - icon: audio-lines
    title: A natural voice
    details: Kokoro is quick and Chatterbox is more lifelike. The silence around each piece of a reply is cut so that they play as one reading.
    link: /guide/text-to-speech
  - icon: case-sensitive
    title: Says what you mean
    details: Prices, fractions, powers and arrows are put into words before they're spoken. This part also runs in a browser.
    link: /guide/spoken-text
  - icon: cpu
    title: Looks after its models
    details: Each model loads when it's first needed, unloads when idle, restarts after a failure and stops with your app.
    link: /guide/processes
---
