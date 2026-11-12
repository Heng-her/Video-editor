<script setup lang="ts">
import type { MediaAsset } from '@videoforge/project-schema';
import { formatMsTimecode, type AssetId } from '@videoforge/shared';
import { ref } from 'vue';
import { formatBytes } from '../services/media-asset-factory.js';
import { useEditorWorkspaceStore } from '../stores/editor-workspace.js';

const store = useEditorWorkspaceStore();
const pendingDeleteId = ref<AssetId | null>(null);

function compatibilityBadge(asset: MediaAsset): { label: string; classes: string } {
  if (asset.status === 'missing') {
    return { label: 'Missing', classes: 'border-rose-700/70 bg-rose-950/60 text-rose-300' };
  }
  if (asset.proxy) {
    return { label: 'Proxy Ready', classes: 'border-emerald-700/70 bg-emerald-950/60 text-emerald-300' };
  }
  if (asset.previewCompatibility === 'proxy-required') {
    return { label: 'Proxy Required', classes: 'border-amber-700/70 bg-amber-950/60 text-amber-300' };
  }
  if (asset.previewCompatibility === 'proxy-recommended') {
    return { label: 'VFR · Proxy Rec.', classes: 'border-amber-700/60 bg-amber-950/40 text-amber-200' };
  }
  return { label: 'Native Preview', classes: 'border-zinc-700 bg-zinc-800 text-zinc-300' };
}

async function confirmRemoveAsset(assetId: AssetId): Promise<void> {
  pendingDeleteId.value = null;
  await store.removeAsset(assetId);
}
</script>

<template>
  <aside class="flex h-full w-80 shrink-0 flex-col border-r border-zinc-800 bg-zinc-900/60">
    <div class="flex items-center justify-between border-b border-zinc-800 px-3 py-2.5">
      <div>
        <h2 class="text-xs font-semibold uppercase tracking-wider text-zinc-300">Media Library</h2>
        <p class="text-[11px] text-zinc-500">
          {{ store.activeProject?.assets.length ?? 0 }} imported item(s)
        </p>
      </div>
      <button
        type="button"
        class="rounded border border-zinc-700 bg-zinc-800 px-2 py-1 text-xs font-medium text-zinc-200 transition hover:border-zinc-500 hover:bg-zinc-700 disabled:opacity-50"
        :disabled="store.isImporting || !store.isFfmpegReady"
        @click="store.importMediaFiles()"
      >
        + Import
      </button>
    </div>

    <div class="flex-1 space-y-2 overflow-y-auto p-3">
      <div
        v-if="!store.activeProject || store.activeProject.assets.length === 0"
        class="flex flex-col items-center justify-center rounded-lg border border-dashed border-zinc-700 bg-zinc-950/50 px-4 py-10 text-center"
      >
        <p class="text-sm font-medium text-zinc-300">No Media Imported</p>
        <p class="mt-1 text-xs text-zinc-500">
          Import local MP4, MOV, MKV, audio, or image files without copying or modifying originals.
        </p>
        <button
          type="button"
          class="mt-4 rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-indigo-500 disabled:opacity-50"
          :disabled="store.isImporting || !store.isFfmpegReady"
          @click="store.importMediaFiles()"
        >
          Select Media Files
        </button>
      </div>

      <div
        v-for="asset in store.activeProject?.assets ?? []"
        :key="asset.id"
        role="button"
        tabindex="0"
        class="group rounded-lg border p-2.5 transition focus:outline-none focus:ring-2 focus:ring-indigo-500"
        :class="
          store.selectedAssetId === asset.id
            ? 'border-indigo-500 bg-indigo-950/30'
            : 'border-zinc-800 bg-zinc-900 hover:border-zinc-700'
        "
        @click="store.selectAsset(asset.id)"
        @keydown.enter="store.selectAsset(asset.id)"
      >
        <div class="flex gap-2.5">
          <div class="flex h-14 w-24 shrink-0 items-center justify-center overflow-hidden rounded bg-zinc-950 border border-zinc-800">
            <img
              v-if="asset.thumbnailPath && asset.status !== 'missing'"
              :src="store.resolveAssetUrl(asset.thumbnailPath)"
              :alt="asset.name"
              class="h-full w-full object-cover"
            />
            <span v-else class="text-[10px] font-semibold uppercase text-zinc-500">
              {{ asset.kind }}
            </span>
          </div>

          <div class="min-w-0 flex-1">
            <p class="truncate text-xs font-medium text-zinc-100" :title="asset.name">
              {{ asset.name }}
            </p>
            <p class="mt-0.5 text-[11px] text-zinc-400">
              <span v-if="asset.video">{{ asset.video.width }}×{{ asset.video.height }}</span>
              <span v-if="asset.durationMs > 0"> · {{ formatMsTimecode(asset.durationMs).slice(0, 8) }}</span>
              <span> · {{ formatBytes(asset.fileSizeBytes) }}</span>
            </p>

            <div class="mt-1.5 flex items-center gap-1.5">
              <span
                class="rounded border px-1.5 py-0.5 text-[10px] font-medium"
                :class="compatibilityBadge(asset).classes"
              >
                {{ compatibilityBadge(asset).label }}
              </span>
            </div>
          </div>
        </div>

        <div
          v-if="asset.status === 'proxying' && store.proxyJobs[asset.id]"
          class="mt-2 rounded bg-zinc-950/80 p-2"
          @click.stop
        >
          <div class="flex items-center justify-between text-[11px] text-zinc-300">
            <span>Generating proxy...</span>
            <span>{{ Math.round(store.proxyJobs[asset.id]?.percent ?? 0) }}%</span>
          </div>
          <div class="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
            <div
              class="h-full bg-indigo-500 transition-all"
              :style="{ width: `${store.proxyJobs[asset.id]?.percent ?? 0}%` }"
            />
          </div>
          <button
            type="button"
            class="mt-1.5 text-[11px] font-medium text-rose-400 hover:text-rose-300"
            @click="store.cancelProxyForAsset(asset.id)"
          >
            Cancel Proxy
          </button>
        </div>

        <div class="mt-2 flex items-center justify-between gap-2 border-t border-zinc-800/80 pt-2" @click.stop>
          <div class="flex flex-wrap items-center gap-1.5">
            <button
              v-if="asset.kind === 'video' && !asset.proxy && asset.status === 'ready'"
              type="button"
              class="rounded border border-zinc-700 bg-zinc-800 px-2 py-0.5 text-[11px] font-medium text-zinc-200 hover:border-indigo-500 hover:text-indigo-200"
              @click="store.generateProxyForAsset(asset.id)"
            >
              Create Proxy
            </button>
            <button
              v-if="asset.audio && asset.status === 'ready'"
              type="button"
              class="rounded border border-emerald-800/70 bg-emerald-950/50 px-2 py-0.5 text-[11px] font-medium text-emerald-200 hover:border-emerald-500 hover:bg-emerald-900/60"
              title="Extract or convert audio to MP3, WAV, AAC, FLAC, or M4A"
              @click="store.openExportDialog({ mode: 'audio', assetId: asset.id })"
            >
              To Audio
            </button>
            <button
              v-if="asset.audio && asset.status === 'ready'"
              type="button"
              class="rounded border border-sky-800/70 bg-sky-950/50 px-2 py-0.5 text-[11px] font-medium text-sky-200 hover:border-sky-500 hover:bg-sky-900/60"
              title="Convert speech to Khmer or English subtitles and text"
              @click="store.openSubtitleDialog(asset.id)"
            >
              {{ store.getAssetSubtitles(asset.id)?.cues.length ? `Subtitles (${store.getAssetSubtitles(asset.id)?.cues.length})` : 'To Text / Sub' }}
            </button>
            <button
              v-if="asset.audio && asset.status === 'ready'"
              type="button"
              class="rounded border border-teal-800/70 bg-teal-950/50 px-2 py-0.5 text-[11px] font-medium text-teal-200 hover:border-teal-500 hover:bg-teal-900/60"
              title="Remove background noise, wind rumble, or hum and compare Original vs Clean"
              @click="store.openAudioStudio(asset.id)"
            >
              {{ store.getCleanedPreview(asset.id) ? 'Cleaned A/B' : 'Clean Audio' }}
            </button>
            <span
              v-if="!(asset.kind === 'video' && !asset.proxy && asset.status === 'ready') && !(asset.audio && asset.status === 'ready')"
              class="text-[11px] text-zinc-500"
            >
              {{ asset.proxy ? '720p H.264 Proxy' : asset.kind.toUpperCase() }}
            </span>
          </div>

          <div v-if="pendingDeleteId === asset.id" class="flex items-center gap-1.5">
            <button
              type="button"
              class="rounded bg-rose-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-rose-500"
              @click="confirmRemoveAsset(asset.id)"
            >
              Confirm
            </button>
            <button
              type="button"
              class="rounded bg-zinc-800 px-2 py-0.5 text-[11px] text-zinc-300 hover:bg-zinc-700"
              @click="pendingDeleteId = null"
            >
              Cancel
            </button>
          </div>
          <button
            v-else
            type="button"
            class="text-[11px] text-zinc-500 opacity-80 transition hover:text-rose-400 group-hover:opacity-100"
            @click="pendingDeleteId = asset.id"
          >
            Remove
          </button>
        </div>
      </div>
    </div>
  </aside>
</template>

