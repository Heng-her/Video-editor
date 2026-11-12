<script setup lang="ts">
import { formatMsTimecode, secondsToMs } from '@videoforge/shared';
import { ref, watch } from 'vue';
import { useEditorWorkspaceStore } from '../stores/editor-workspace.js';

const store = useEditorWorkspaceStore();
const playheadMs = ref(0);
const playbackError = ref<string | null>(null);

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

      <div v-if="store.selectedPreview" class="flex items-center gap-2 text-xs">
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

      <video
        v-else-if="store.selectedPreview.asset.kind === 'video'"
        :key="store.selectedPreview.previewUrl"
        :src="store.selectedPreview.previewUrl"
        controls
        playsinline
        preload="metadata"
        class="max-h-full max-w-full rounded-lg border border-zinc-800 bg-black shadow-2xl"
        @timeupdate="handleTimeUpdate"
        @error="handleMediaError"
      />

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
      </div>
    </div>
  </section>
</template>
