<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue';
import AssetInspectorPanel from './components/AssetInspectorPanel.vue';
import AudioNoiseStudioDialog from './components/AudioNoiseStudioDialog.vue';
import ExportDialog from './components/ExportDialog.vue';
import KhmerPrototypeDialog from './components/KhmerPrototypeDialog.vue';
import MediaLibraryPanel from './components/MediaLibraryPanel.vue';
import ProjectHubDialog from './components/ProjectHubDialog.vue';
import StatusFooter from './components/StatusFooter.vue';
import SubtitleGeneratorDialog from './components/SubtitleGeneratorDialog.vue';
import TopToolbar from './components/TopToolbar.vue';
import VideoPreviewPanel from './components/VideoPreviewPanel.vue';
import { useEditorWorkspaceStore } from './stores/editor-workspace.js';

const store = useEditorWorkspaceStore();

function handleKeydown(event: KeyboardEvent): void {
  const isMod = event.ctrlKey || event.metaKey;
  if (!isMod) return;

  const key = event.key.toLowerCase();
  if (key === 's') {
    event.preventDefault();
    void store.saveCurrentProject();
  } else if (key === 'i') {
    event.preventDefault();
    void store.importMediaFiles();
  } else if (key === 'p') {
    event.preventDefault();
    store.openProjectHub(true);
  } else if (key === 'e') {
    event.preventDefault();
    if (store.isFfmpegReady && (store.activeProject?.assets.length ?? 0) > 0) {
      store.openExportDialog();
    }
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleKeydown);
  void store.initialize();
});

onUnmounted(() => {
  window.removeEventListener('keydown', handleKeydown);
});
</script>

<template>
  <div class="flex h-screen flex-col bg-zinc-950 text-zinc-100">
    <TopToolbar />

    <div
      v-if="store.recoveryCandidate"
      class="flex items-center justify-between border-b border-amber-700/60 bg-amber-950/50 px-4 py-2 text-xs text-amber-200"
    >
      <span>
        An unsaved autosave recovery snapshot exists from
        {{ new Date(store.recoveryCandidate.updatedAtIso).toLocaleString() }}.
      </span>
      <div class="flex items-center gap-2">
        <button
          type="button"
          class="rounded bg-amber-500 px-2.5 py-1 font-medium text-zinc-950 hover:bg-amber-400"
          @click="store.restoreRecovery()"
        >
          Restore Autosave
        </button>
        <button
          type="button"
          class="rounded border border-amber-700 px-2.5 py-1 text-amber-200 hover:bg-amber-900/50"
          @click="store.dismissRecovery()"
        >
          Discard
        </button>
      </div>
    </div>

    <main class="flex min-h-0 flex-1 overflow-hidden">
      <MediaLibraryPanel />
      <VideoPreviewPanel />
      <AssetInspectorPanel />
    </main>

    <StatusFooter />
    <ProjectHubDialog />
    <KhmerPrototypeDialog />
    <SubtitleGeneratorDialog />
    <AudioNoiseStudioDialog />
    <ExportDialog />
  </div>
</template>

