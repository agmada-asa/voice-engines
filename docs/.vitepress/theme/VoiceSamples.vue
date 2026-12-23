<script setup lang="ts">
// Voices to listen to on the home page. The recordings and voices.json are made
// by scripts/voice-samples.ts, with the library itself.
import { onBeforeUnmount, ref } from "vue";
import { withBase } from "vitepress";
import { Pause, Play } from "lucide-vue-next";
import voices from "./voices.json";

/** The voice being heard, and how far through it is, from 0 to 1. */
const playing = ref<string>();
const progress = ref(0);
let audio: HTMLAudioElement | undefined;
let frame = 0;

function stop() {
  cancelAnimationFrame(frame);
  audio?.pause();
  audio = undefined;
  playing.value = undefined;
  progress.value = 0;
}

function follow() {
  if (!audio) return;
  progress.value = audio.duration ? audio.currentTime / audio.duration : 0;
  frame = requestAnimationFrame(follow);
}

/** Plays [voice] from its start, or stops it if it's the one playing. */
function toggle(voice: string) {
  const again = playing.value === voice;
  stop();
  if (again) return;
  const started = new Audio(withBase(`/voices/${voice}.m4a`));
  audio = started;
  playing.value = voice;
  started.addEventListener("ended", stop);
  // Another voice may have been started before this one could play.
  started.play().then(follow, () => audio === started && stop());
}

onBeforeUnmount(stop);
</script>

<template>
  <section class="ve-voices">
    <div class="container">
      <h2 class="heading">Hear it</h2>
      <p class="intro">Four of Kokoro's voices and both of Chatterbox's, recorded with voice-engines.</p>
      <div class="grid">
        <button
          v-for="v in voices"
          :key="v.voice"
          type="button"
          class="card"
          :class="{ on: playing === v.voice }"
          :aria-pressed="playing === v.voice"
          :aria-label="`Play ${v.name}, ${v.accent} voice: ${v.text}`"
          @click="toggle(v.voice)"
        >
          <span class="top">
            <span class="play"><component :is="playing === v.voice ? Pause : Play" :size="18" fill="currentColor" :stroke-width="0" /></span>
            <span class="wave">
              <span
                v-for="(level, i) in v.levels"
                :key="i"
                class="bar"
                :class="{ heard: playing === v.voice && i / v.levels.length < progress }"
                :style="{ height: Math.max(6, level * 100) + '%' }"
              />
            </span>
          </span>
          <span class="text">“{{ v.text }}”</span>
          <span class="who"
            ><span class="name">{{ v.name }}</span> {{ v.accent }} <code>{{ v.voice }}</code></span
          >
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
/* Side padding follows the hero's, so the cards line up with the headline. */
.ve-voices {
  padding: 8px 20px 48px;
}

@media (min-width: 768px) {
  .ve-voices {
    padding: 16px 48px 56px;
  }
}

@media (min-width: 960px) {
  .ve-voices {
    padding: 24px 64px 64px;
  }
}

.container {
  max-width: 1152px;
  margin: 0 auto;
}

.heading {
  margin: 0;
  padding-top: 40px;
  border-top: 1px solid var(--ve-rule-soft);
  font-family: var(--ve-font-display);
  font-stretch: 125%;
  font-size: clamp(24px, 3vw, 34px);
  font-weight: 640;
  line-height: 1.1;
  letter-spacing: -0.045em;
  color: var(--ve-ink);
}

.intro {
  margin: 12px 0 28px;
  font-size: 16px;
  line-height: 1.6;
  color: var(--ve-ink-muted);
}

.grid {
  display: grid;
  gap: 14px;
}

@media (min-width: 640px) {
  .grid {
    grid-template-columns: repeat(2, 1fr);
  }
}

.card {
  display: flex;
  flex-direction: column;
  padding: 22px 26px 24px;
  border: 1px solid var(--ve-rule-soft);
  border-radius: 22px;
  background: var(--ve-panel);
  text-align: left;
  transition: border-color 0.25s;
}

.card:hover,
.card.on {
  border-color: var(--ve-rule);
}

.card:focus-visible {
  outline: 2px solid var(--ve-blue-deep);
  outline-offset: 3px;
}

.top {
  display: flex;
  align-items: center;
  gap: 18px;
}

.play {
  flex: none;
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border-radius: 999px;
  background: var(--ve-ink);
  color: var(--ve-paper);
}

.wave {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 44px;
}

.bar {
  width: 3px;
  border-radius: 999px;
  background: var(--ve-outline);
}

.bar.heard {
  background: var(--ve-blue);
}

/* 48 bars are too fine for a narrow card, so every other one goes. */
@media (max-width: 420px) {
  .bar:nth-child(2n) {
    display: none;
  }
}

.text {
  margin-top: 20px;
  font-size: 17px;
  line-height: 1.5;
  letter-spacing: -0.01em;
  color: var(--ve-ink);
}

.who {
  margin-top: auto;
  padding-top: 14px;
  font-size: 14px;
  color: var(--ve-ink-muted);
}

.name {
  font-weight: 600;
  color: var(--ve-ink);
}

.who code {
  margin-left: 6px;
  font-family: var(--vp-font-family-mono);
  font-size: 12.5px;
  color: var(--ve-ink-subtle);
}
</style>
