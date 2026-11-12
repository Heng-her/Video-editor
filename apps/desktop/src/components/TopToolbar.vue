<script setup lang="ts">
import { useEditorWorkspaceStore } from '../stores/editor-workspace.js';

const store = useEditorWorkspaceStore();
</script>

<template>
  <header class="flex h-12 shrink-0 items-center justify-between border-b border-zinc-800 bg-zinc-900/90 px-4">
    <div class="flex items-center gap-3">
      <div class="flex items-center gap-2">
        <span class="inline-flex h-7 w-7 items-center justify-center rounded-md bg-indigo-600 text-xs font-bold text-white">
          VF
        </span>
        <span class="text-sm font-semibold tracking-tight text-zinc-100">VideoForge AI</span>
      </div>

      <span class="text-zinc-700">|</span>

      <button
        type="button"
        class="flex items-center gap-2 rounded-md border border-zinc-700/80 bg-zinc-800/80 px-2.5 py-1 text-xs font-medium text-zinc-200 transition hover:border-zinc-600 hover:bg-zinc-800"
        title="Manage saved projects (Ctrl+P)"
        @click="store.openProjectHub(true)"
      >
        <span>{{ store.activeProject?.name ?? 'No Project' }}</span>
        <span
          v-if="store.hasUnsavedChanges"
          class="h-2 w-2 rounded-full bg-amber-400"
          title="Unsaved changes"
        />
        <span class="text-zinc-400">▾</span>
      </button>

      <button
        type="button"
        class="rounded-md border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-xs font-medium text-zinc-200 transition hover:border-zinc-500 hover:bg-zinc-700 disabled:opacity-50"
        :disabled="!store.activeProject || store.isSaving"
        title="Save project (Ctrl+S)"
        @click="store.saveCurrentProject()"
      >
        {{ store.isSaving ? 'Saving...' : 'Save' }}
      </button>

      <button
        type="button"
        class="rounded-md bg-indigo-600 px-3 py-1 text-xs font-medium text-white transition hover:bg-indigo-500 disabled:opacity-50"
        :disabled="store.isImporting || !store.isFfmpegReady"
        title="Import local video, audio, or image files (Ctrl+I)"
        @click="store.importMediaFiles()"
      >
        {{ store.isImporting ? 'Importing...' : '+ Import Media' }}
      </button>

      <button
        type="button"
        class="rounded-md border border-sky-700/70 bg-sky-950/60 px-2.5 py-1 text-xs font-medium text-sky-200 transition hover:border-sky-500 hover:bg-sky-900/60"
        title="Open Khmer Typography Prototype Lab (Noto Sans Khmer + libass)"
        @click="store.openKhmerLab(true)"
      >
        ក ខ Khmer Lab
      </button>

      <button
        type="button"
        class="rounded-md border border-violet-700/70 bg-violet-950/60 px-2.5 py-1 text-xs font-medium text-violet-200 transition hover:border-violet-500 hover:bg-violet-900/60 disabled:opacity-40"
        :disabled="(store.activeProject?.assets.length ?? 0) === 0"
        title="Convert video or audio speech to Khmer / English subtitles and text"
        @click="store.openSubtitleDialog()"
      >
        Auto Subtitles
      </button>

      <button
        type="button"
        class="rounded-md border border-teal-700/70 bg-teal-950/60 px-2.5 py-1 text-xs font-medium text-teal-200 transition hover:border-teal-500 hover:bg-teal-900/60 disabled:opacity-40"
        :disabled="!store.isFfmpegReady || (store.activeProject?.assets.length ?? 0) === 0"
        title="Remove background noise (RNNoise AI, DeepFilterNet3, FFmpeg FFT) with A/B preview"
        @click="store.openAudioStudio()"
      >
        Noise Studio
      </button>

      <button
        type="button"
        class="rounded-md border border-emerald-700/70 bg-emerald-950/60 px-3 py-1 text-xs font-medium text-emerald-200 transition hover:border-emerald-500 hover:bg-emerald-900/60 disabled:opacity-40"
        :disabled="!store.isFfmpegReady || (store.activeProject?.assets.length ?? 0) === 0"
        title="Export video or convert video to audio (Ctrl+E)"
        @click="store.openExportDialog()"
      >
        Export / Audio
      </button>
    </div>

    <div class="flex items-center gap-2 text-xs">
      <span
        class="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-medium"
        :class="
          store.isFfmpegReady
            ? 'border-emerald-700/60 bg-emerald-950/60 text-emerald-300'
            : 'border-rose-700/60 bg-rose-950/60 text-rose-300'
        "
      >
        <span
          class="h-1.5 w-1.5 rounded-full"
          :class="store.isFfmpegReady ? 'bg-emerald-400' : 'bg-rose-400'"
        />
        {{ store.isFfmpegReady ? 'FFmpeg Ready' : 'FFmpeg Unavailable' }}
      </span>

      <span
        class="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-medium"
        :class="
          store.isKhmerTypographyReady
            ? 'border-sky-700/60 bg-sky-950/60 text-sky-300'
            : 'border-amber-700/60 bg-amber-950/60 text-amber-300'
        "
      >
        <span
          class="h-1.5 w-1.5 rounded-full"
          :class="store.isKhmerTypographyReady ? 'bg-sky-400' : 'bg-amber-400'"
        />
        {{ store.isKhmerTypographyReady ? 'ភាសាខ្មែរ + libass Ready' : 'Khmer Font Pending' }}
      </span>
    </div>
  </header>
</template>

