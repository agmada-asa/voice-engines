<script setup lang="ts">
// Try `voice-engines/text` in the page: what you type, and what would be said.
// It runs the library's own source, which has no Node imports.
import { computed, ref } from "vue";
import { spokenProse } from "../../../src/text.ts";

const written = ref("The train is £8.50, takes ~40 min, and it's 21°C there.");
const spoken = computed(() => spokenProse(written.value));
</script>

<template>
  <div class="ve-spoken">
    <label class="side">
      <span class="label">Written</span>
      <textarea v-model="written" rows="3" spellcheck="false" />
    </label>
    <div class="side">
      <span class="label">Spoken</span>
      <output aria-live="polite">{{ spoken }}</output>
    </div>
  </div>
</template>

<style scoped>
.ve-spoken {
  display: grid;
  margin: 24px 0;
  border: 1px solid var(--ve-rule-soft);
  border-radius: 18px;
  background: var(--ve-panel);
  overflow: hidden;
}

.side {
  display: flex;
  flex-direction: column;
  padding: 18px 22px 20px;
}

.side + .side {
  border-top: 1px solid var(--ve-rule-soft);
}

@media (min-width: 640px) {
  .ve-spoken {
    grid-template-columns: 1fr 1fr;
  }

  .side + .side {
    border-top: 0;
    border-left: 1px solid var(--ve-rule-soft);
  }
}

.ve-spoken:focus-within {
  border-color: var(--ve-ink);
}

.label {
  margin-bottom: 8px;
  font-size: 12px;
  font-weight: 550;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--ve-ink-subtle);
}

textarea,
output {
  flex: 1;
  width: 100%;
  font-size: 16px;
  line-height: 1.6;
  color: var(--ve-ink);
}

textarea {
  resize: none;
  background: transparent;
  outline: none;
}

output {
  color: var(--ve-blue-deep);
}
</style>
