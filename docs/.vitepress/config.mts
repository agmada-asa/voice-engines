import { fileURLToPath } from "node:url";
import { defineConfig } from "vitepress";
import llmstxt, { copyOrDownloadAsMarkdownButtons } from "vitepress-plugin-llms";
import { rewriteMarkdownLinks } from "./markdown-links";

export default defineConfig({
  // Links in the Markdown copies for agents point at the published Markdown.
  async buildEnd(site) {
    await rewriteMarkdownLinks(site.outDir, "https://voice-engines.allenasa.com");
  },
  title: "voice-engines",
  description: "Speech to text, turn taking and text to speech for Node apps, with models that run on your own machine.",
  // Served at the root of its own domain, voice-engines.allenasa.com (GitHub Pages custom domain).
  base: "/",
  cleanUrls: true,
  lastUpdated: true,
  // Light and dark mode follow the system until the reader picks one with the toggle.
  appearance: true,
  head: [
    ["meta", { name: "theme-color", media: "(prefers-color-scheme: light)", content: "#f3f0e8" }],
    ["meta", { name: "theme-color", media: "(prefers-color-scheme: dark)", content: "#0d0c0a" }],
  ],
  markdown: {
    config(md) {
      md.use(copyOrDownloadAsMarkdownButtons, { showDownload: false });
    },
  },
  // Writes llms.txt, llms-full.txt and a Markdown copy of every page, for coding agents.
  vite: {
    // SpokenText.vue runs ../src/text.ts.
    server: { fs: { allow: [fileURLToPath(new URL("../..", import.meta.url))] } },
    resolve: {
      alias: [
        // Our own "Open in ChatGPT / Claude" prompt; see theme/open-in-ai.ts.
        {
          find: /^\.\/composables\/copy-or-download-as-markdown-buttons$/,
          replacement: fileURLToPath(new URL("./theme/open-in-ai.ts", import.meta.url)),
        },
      ],
    },
    plugins: [
      llmstxt({
        domain: "https://voice-engines.allenasa.com",
        details:
          "voice-engines is an npm package (Node 22+, ESM only) that runs speech to text, turn taking and text to speech on the user's own machine. Speech to text and turn taking only work on an Apple silicon Mac; on Windows, Linux and Intel Macs only text to speech runs. If you are a coding agent adding it to someone's project, follow [Set up with a coding agent](https://voice-engines.allenasa.com/guide/agent-setup.md) step by step.",
      }),
    ],
  },
  themeConfig: {
    nav: [
      { text: "Guide", link: "/guide/getting-started" },
      { text: "Models", link: "/models/overview" },
      { text: "Reference", link: "/reference/api" },
      { text: "npm", link: "https://www.npmjs.com/package/voice-engines" },
    ],
    sidebar: [
      {
        text: "Guide",
        items: [
          { text: "Getting started", link: "/guide/getting-started" },
          { text: "Set up with a coding agent", link: "/guide/agent-setup" },
          { text: "Speech to text", link: "/guide/speech-to-text" },
          { text: "Turn taking", link: "/guide/turn-taking" },
          { text: "Echo and cutting in", link: "/guide/echo" },
          { text: "Text to speech", link: "/guide/text-to-speech" },
          { text: "Written text to spoken words", link: "/guide/spoken-text" },
          { text: "Processes and failures", link: "/guide/processes" },
        ],
      },
      {
        text: "Models",
        items: [
          { text: "Models and licences", link: "/models/overview" },
          { text: "Platforms and downloads", link: "/models/platforms" },
        ],
      },
      {
        text: "Reference",
        items: [{ text: "Public API", link: "/reference/api" }],
      },
      {
        text: "Project",
        items: [{ text: "Development", link: "/development" }],
      },
    ],
    socialLinks: [{ icon: "github", link: "https://github.com/agmada-asa/voice-engines" }],
    search: { provider: "local" },
    editLink: {
      pattern: "https://github.com/agmada-asa/voice-engines/edit/main/docs/:path",
      text: "Edit this page on GitHub",
    },
    footer: {
      message: "Released under the MIT Licence. The models have their own licences.",
    },
  },
});
