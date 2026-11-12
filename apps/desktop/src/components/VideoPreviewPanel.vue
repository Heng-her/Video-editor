<script setup lang="ts">
import { findActiveSubtitleCue, resolveCueDisplayText } from '@videoforge/media-engine';
import { formatMsTimecode, secondsToMs } from '@videoforge/shared';
import { computed, ref, watch } from 'vue';
import { useEditorWorkspaceStore } from '../stores/editor-workspace.js';

const store = useEditorWorkspaceStore();
const playheadMs = ref(0);
const playbackError = ref<string | null>(null);

const activeSubtitles = computed(() => store.activeAssetSubtitles);

const hasTranslatedSubtitles = computed<boolean>(() =>
  Boolean(activeSubtitles.value?.cues.some((cue) => Boolean(cue.translatedText?.trim()))),
);

const activeSubtitleLines = computed<string[]>(() => {
  const subs = activeSubtitles.value;
  if (!subs || subs.cues.length === 0 || store.previewSubtitleMode === 'off') {
    return [];
  }
  const cue = findActiveSubtitleCue(subs.cues, playheadMs.value);
  if (!cue) return [];
  return resolveCueDisplayText(cue, store.previewSubtitleMode)
    .split('\n')
    .filter((line) => line.trim().length > 0);
});

watch(
  () => store.selectedAssetId,
  () => {
    playheadMs.value = 0;
    playbackError.value = null;
  },
);

function handleTimeUpdate(event: Event): void {
  const target = event.target as HTMLMediaElement | null;
  if (!target || !Number.isFinite(target.currentTime) || target.currentTime < 0) return;
  playheadMs.value = secondsToMs(target.currentTime);
}

function handleMediaError(): void {
  playbackError.value =
    'This format could not play directly in the preview engine. Generate a H.264 preview proxy for smooth playback.';
}
</script>

<template>
  <section class="flex min-w-0 flex-1 flex-col bg-zinc-950">
    <div class="flex items-center justify-between border-b border-zinc-800 bg-zinc-900/40 px-4 py-2">
      <div class="flex items-center gap-2">
        <span class="text-xs font-semibold uppercase tracking-wider text-zinc-400">Preview</span>
        <span v-if="store.selectedPreview" class="text-xs text-zinc-200">
          — {{ store.selectedPreview.asset.name }}
        </span>
      </div>

      <div v-if="store.selectedPreview" class="flex flex-wrap items-center gap-2 text-xs">
        <div
          v-if="activeSubtitles && activeSubtitles.cues.length > 0"
          class="flex items-center gap-1 rounded border border-sky-800/70 bg-sky-950/40 px-1.5 py-0.5 text-[11px]"
        >
          <span class="text-sky-300">Sub:</span>
          <button
            type="button"
            class="rounded px-1.5 py-0.5 transition"
            :class="store.previewSubtitleMode === 'off' ? 'bg-zinc-700 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'"
            @click="store.setPreviewSubtitleMode('off')"
          >
            Off
          </button>
          <button
            type="button"
            class="rounded px-1.5 py-0.5 transition"
            :class="store.previewSubtitleMode === 'source' ? 'bg-sky-600 text-white' : 'text-zinc-300 hover:text-white'"
            @click="store.setPreviewSubtitleMode('source')"
          >
            {{ activeSubtitles.detectedLanguage.toUpperCase() }}
          </button>
          <button
            v-if="hasTranslatedSubtitles"
            type="button"
            class="rounded px-1.5 py-0.5 transition"
            :class="store.previewSubtitleMode === 'translated' ? 'bg-sky-600 text-white' : 'text-zinc-300 hover:text-white'"
            @click="store.setPreviewSubtitleMode('translated')"
          >
            Trans
          </button>
          <button
            v-if="hasTranslatedSubtitles"
            type="button"
            class="rounded px-1.5 py-0.5 transition"
            :class="store.previewSubtitleMode === 'bilingual' ? 'bg-sky-600 text-white' : 'text-zinc-300 hover:text-white'"
            @click="store.setPreviewSubtitleMode('bilingual')"
          >
            Both
          </button>
        </div>
        <span
          v-if="store.selectedPreview.resolved"
          class="rounded border px-2 py-0.5 text-[11px] font-medium"
          :class="
            store.selectedPreview.resolved.source === 'proxy'
              ? 'border-emerald-700/70 bg-emerald-950/60 text-emerald-300'
              : 'border-zinc-700 bg-zinc-800 text-zinc-300'
          "
        >
          {{ store.selectedPreview.resolved.source === 'proxy' ? 'Stream: Proxy MP4' : 'Stream: Original Source' }}
        </span>
        <span
          v-if="store.selectedPreview.asset.durationMs > 0"
          class="font-mono text-zinc-400"
        >
          {{ formatMsTimecode(playheadMs).slice(0, 8) }} /
          {{ formatMsTimecode(store.selectedPreview.asset.durationMs).slice(0, 8) }}
        </span>
      </div>
    </div>

    <div class="relative flex flex-1 items-center justify-center overflow-hidden p-4">
      <div
        v-if="!store.selectedPreview"
        class="max-w-md rounded-xl border border-zinc-800 bg-zinc-900/50 p-8 text-center"
      >
        <h3 class="text-base font-medium text-zinc-200">Desktop Media Preview</h3>
        <p class="mt-2 text-xs leading-relaxed text-zinc-400">
          Select an imported clip from the Media Library or import local footage to inspect metadata and stream playback directly from disk.
        </p>
        <p class="mt-3 text-xs text-sky-400">
          សាកល្បងអក្សរខ្មែរ៖ វីដេអូហ្វច អេអាយ (Noto Sans Khmer Ready)
        </p>
      </div>

      <div
        v-else-if="store.selectedPreview.asset.status === 'missing'"
        class="max-w-md rounded-xl border border-rose-800/60 bg-rose-950/30 p-6 text-center"
      >
        <p class="text-sm font-semibold text-rose-300">Source Media Missing</p>
        <p class="mt-1 break-all text-xs text-zinc-400">
          {{ store.selectedPreview.asset.originalPath }}
        </p>
        <p class="mt-2 text-xs text-zinc-400">
          Original file was moved or deleted from disk. Non-destructive project metadata has been preserved.
        </p>
      </div>

      <div
        v-else-if="!store.selectedPreview.previewUrl || playbackError"
        class="max-w-md rounded-xl border border-amber-700/60 bg-amber-950/20 p-6 text-center"
      >
        <p class="text-sm font-semibold text-amber-300">Preview Proxy Recommended / Required</p>
        <p class="mt-1.5 text-xs text-zinc-300">
          {{
            playbackError ??
              'This source codec or container requires a lightweight H.264/AAC preview proxy for reliable playback.'
          }}
        </p>
        <div class="mt-4 flex justify-center gap-2">
          <button
            v-if="store.selectedPreview.asset.kind === 'video' && store.selectedPreview.asset.status !== 'proxying'"
            type="button"
            class="rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
            @click="store.generateProxyForAsset(store.selectedPreview.asset.id)"
          >
            Generate 720p Preview Proxy
          </button>
          <button
            v-else-if="store.selectedPreview.asset.status === 'proxying'"
            type="button"
            class="rounded-md border border-rose-600 px-3 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-950"
            @click="store.cancelProxyForAsset(store.selectedPreview.asset.id)"
          >
            Cancel Running Proxy ({{ Math.round(store.proxyJobs[store.selectedPreview.asset.id]?.percent ?? 0) }}%)
          </button>
        </div>
      </div>

      <div
        v-else-if="store.selectedPreview.asset.kind === 'video'"
        class="relative flex max-h-full max-w-full items-center justify-center"
      >
        <video
          :key="store.selectedPreview.previewUrl"
          :src="store.selectedPreview.previewUrl"
          controls
          playsinline
          preload="metadata"
          class="max-h-full max-w-full rounded-lg border border-zinc-800 bg-black shadow-2xl"
          @timeupdate="handleTimeUpdate"
          @error="handleMediaError"
        />
        <div
          v-if="activeSubtitleLines.length > 0"
          class="pointer-events-none absolute inset-x-4 bottom-12 flex justify-center"
        >
          <div class="max-w-2xl rounded-md bg-zinc-950/85 px-3.5 py-1.5 text-center text-sm font-medium leading-snug text-white shadow-lg ring-1 ring-white/10">
            <p v-for="(line, idx) in activeSubtitleLines" :key="idx">
              {{ line }}
            </p>
          </div>
        </div>
      </div>

      <img
        v-else-if="store.selectedPreview.asset.kind === 'image'"
        :key="store.selectedPreview.previewUrl"
        :src="store.selectedPreview.previewUrl"
        :alt="store.selectedPreview.asset.name"
        class="max-h-full max-w-full rounded-lg border border-zinc-800 bg-black object-contain shadow-2xl"
      />

      <div
        v-else
        class="w-full max-w-lg rounded-xl border border-zinc-800 bg-zinc-900 p-6 text-center"
      >
        <p class="text-sm font-medium text-zinc-200">{{ store.selectedPreview.asset.name }}</p>
        <p class="mt-1 text-xs text-zinc-400">
          Audio Stream · {{ store.selectedPreview.asset.audio?.sampleRate ?? '-' }} Hz ·
          {{ store.selectedPreview.asset.audio?.channels ?? '-' }} ch
        </p>
        <audio
          :key="store.selectedPreview.previewUrl"
          :src="store.selectedPreview.previewUrl"
          controls
          class="mt-4 w-full"
          @timeupdate="handleTimeUpdate"
          @error="handleMediaError"
        />
        <div
          v-if="activeSubtitleLines.length > 0"
          class="mt-4 rounded-md border border-sky-800/60 bg-zinc-950/90 px-3 py-2 text-sm font-medium text-sky-100"
        >
          <p v-for="(line, idx) in activeSubtitleLines" :key="idx">
            {{ line }}
          </p>
        </div>
      </div>
    </div>
  </section>
</template>
