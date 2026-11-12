<script setup lang="ts">
import { useEditorWorkspaceStore } from '../stores/editor-workspace.js';

const store = useEditorWorkspaceStore();
</script>

<template>
  <footer class="shrink-0 border-t border-zinc-800 bg-zinc-900">
    <div
      v-if="store.errorBanner"
      class="flex items-center justify-between gap-3 border-b border-rose-800/70 bg-rose-950/60 px-4 py-1.5 text-xs text-rose-200"
    >
      <div class="min-w-0 truncate">
        <span class="font-semibold">[{{ store.errorBanner.code }}]</span>
        <span class="ml-1.5">{{ store.errorBanner.userMessage }}</span>
        <span class="ml-2 font-mono text-[11px] text-rose-300/80">{{ store.errorBanner.message }}</span>
      </div>
      <button
        type="button"
        class="shrink-0 rounded border border-rose-700 px-2 py-0.5 text-[11px] hover:bg-rose-900"
        @click="store.clearError()"
      >
        Dismiss
      </button>
    </div>

    <div class="flex h-7 items-center justify-between px-4 text-[11px] text-zinc-400">
      <span class="truncate">{{ store.statusMessage }}</span>
      <div class="flex shrink-0 items-center gap-4">
        <span v-if="store.isGeneratingSubtitles" class="text-sky-400">
          AI Subtitles: {{ Math.round(store.subtitleProgress?.percent ?? 0) }}%
        </span>
        <span v-if="store.isExporting" class="text-emerald-400">
          Exporting: {{ Math.round(store.exportProgress?.percent ?? 0) }}%
        </span>
        <span v-if="store.activeProxyJobCount > 0" class="text-indigo-400">
          Active proxy jobs: {{ store.activeProxyJobCount }}
        </span>
        <span v-if="store.lastSavedAtIso">
          Last saved: {{ new Date(store.lastSavedAtIso).toLocaleTimeString() }}
        </span>
        <span>Phase 1 · Task 1.7 Foundation Complete</span>
      </div>
    </div>
  </footer>
</template>

