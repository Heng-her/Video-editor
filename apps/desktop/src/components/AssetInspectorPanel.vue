<script setup lang="ts">
import { formatMsTimecode } from '@videoforge/shared';
import { formatBytes } from '../services/media-asset-factory.js';
import { useEditorWorkspaceStore } from '../stores/editor-workspace.js';

const store = useEditorWorkspaceStore();
</script>

<template>
  <aside class="flex h-full w-80 shrink-0 flex-col border-l border-zinc-800 bg-zinc-900/60">
    <div class="border-b border-zinc-800 px-3 py-2.5">
      <h2 class="text-xs font-semibold uppercase tracking-wider text-zinc-300">Inspector</h2>
      <p class="text-[11px] text-zinc-500">Metadata, Engine & Font Diagnostics</p>
    </div>

    <div class="flex-1 space-y-4 overflow-y-auto p-3 text-xs">
      <div v-if="store.selectedAsset" class="space-y-3 rounded-lg border border-zinc-800 bg-zinc-900 p-3">
        <div>
          <p class="text-[11px] uppercase tracking-wide text-zinc-500">Selected Clip</p>
          <p class="mt-0.5 break-words font-medium text-zinc-100">{{ store.selectedAsset.name }}</p>
        </div>

        <dl class="grid grid-cols-2 gap-x-2 gap-y-1.5 text-[11px]">
          <dt class="text-zinc-500">Type</dt>
          <dd class="text-right font-medium text-zinc-200">{{ store.selectedAsset.kind }}</dd>

          <dt class="text-zinc-500">Duration</dt>
          <dd class="text-right font-mono text-zinc-200">
            {{
              store.selectedAsset.durationMs > 0
                ? formatMsTimecode(store.selectedAsset.durationMs)
                : 'Still / N/A'
            }}
          </dd>

          <dt class="text-zinc-500">Size</dt>
          <dd class="text-right text-zinc-200">{{ formatBytes(store.selectedAsset.fileSizeBytes) }}</dd>

          <template v-if="store.selectedAsset.video">
            <dt class="text-zinc-500">Resolution</dt>
            <dd class="text-right text-zinc-200">
              {{ store.selectedAsset.video.width }} × {{ store.selectedAsset.video.height }}
            </dd>

            <dt class="text-zinc-500">Video Codec</dt>
            <dd class="text-right text-zinc-200">{{ store.selectedAsset.video.codec }}</dd>

            <dt class="text-zinc-500">Frame Rate</dt>
            <dd class="text-right text-zinc-200">
              {{ store.selectedAsset.video.fps.toFixed(2) }} fps
              <span v-if="store.selectedAsset.video.isVfr" class="text-amber-400">(VFR)</span>
            </dd>
          </template>

          <template v-if="store.selectedAsset.audio">
            <dt class="text-zinc-500">Audio</dt>
            <dd class="text-right text-zinc-200">
              {{ store.selectedAsset.audio.codec }} · {{ store.selectedAsset.audio.channels }}ch
            </dd>

            <dt class="text-zinc-500">Sample Rate</dt>
            <dd class="text-right text-zinc-200">{{ store.selectedAsset.audio.sampleRate }} Hz</dd>
          </template>
        </dl>

        <div class="border-t border-zinc-800 pt-2">
          <p class="text-[10px] uppercase text-zinc-500">Original Path (Read-Only)</p>
          <p class="mt-0.5 break-all font-mono text-[10px] text-zinc-400">
            {{ store.selectedAsset.originalPath }}
          </p>
        </div>

        <div v-if="store.selectedAsset.proxy" class="border-t border-zinc-800 pt-2">
          <p class="text-[10px] uppercase text-emerald-400">Cached Proxy</p>
          <p class="mt-0.5 text-[11px] text-zinc-300">
            {{ store.selectedAsset.proxy.width }}×{{ store.selectedAsset.proxy.height }} ·
            {{ store.selectedAsset.proxy.codec }}
          </p>
          <p class="mt-0.5 break-all font-mono text-[10px] text-zinc-500">
            {{ store.selectedAsset.proxy.path }}
          </p>
        </div>
      </div>

      <div v-else class="rounded-lg border border-zinc-800 bg-zinc-900/50 p-3 text-zinc-400">
        Select an imported clip to view stream metadata and proxy status.
      </div>

      <div v-if="store.activeProject" class="space-y-2 rounded-lg border border-zinc-800 bg-zinc-900 p-3">
        <p class="text-[11px] font-semibold uppercase tracking-wide text-zinc-400">Project Settings</p>
        <dl class="grid grid-cols-2 gap-1.5 text-[11px]">
          <dt class="text-zinc-500">Canvas</dt>
          <dd class="text-right text-zinc-200">
            {{ store.activeProject.timeline.width }}×{{ store.activeProject.timeline.height }}
          </dd>
          <dt class="text-zinc-500">Tracks</dt>
          <dd class="text-right text-zinc-200">{{ store.activeProject.timeline.tracks.length }}</dd>
          <dt class="text-zinc-500">Default Encoder</dt>
          <dd class="text-right text-zinc-200">{{ store.activeProject.exportSettings.videoEncoder }}</dd>
        </dl>
      </div>

      <div v-if="store.capabilities" class="space-y-2 rounded-lg border border-zinc-800 bg-zinc-900 p-3">
        <p class="text-[11px] font-semibold uppercase tracking-wide text-zinc-400">System Diagnostics</p>
        <p v-if="store.capabilities.ffmpegVersion" class="text-[11px] text-zinc-300">
          {{ store.capabilities.ffmpegVersion }}
        </p>
        <div class="flex flex-wrap gap-1">
          <span
            v-for="enc in store.capabilities.availableVideoEncoders"
            :key="enc"
            class="rounded border border-zinc-700 bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300"
          >
            {{ enc }}
          </span>
        </div>
        <ul v-if="store.capabilities.issues.length > 0" class="space-y-1 pt-1">
          <li
            v-for="(issue, idx) in store.capabilities.issues"
            :key="idx"
            class="rounded bg-amber-950/40 px-2 py-1 text-[10px] text-amber-200"
          >
            {{ issue }}
          </li>
        </ul>
      </div>
    </div>
  </aside>
</template>

