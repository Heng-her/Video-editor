<script setup lang="ts">
import type { ProjectId } from '@videoforge/shared';
import { ref, watch } from 'vue';
import { useEditorWorkspaceStore } from '../stores/editor-workspace.js';

const store = useEditorWorkspaceStore();
const newProjectName = ref('');
const renameInput = ref('');
const pendingDeleteProjectId = ref<ProjectId | null>(null);

watch(
  () => store.isProjectHubOpen,
  (isOpen) => {
    if (isOpen) {
      renameInput.value = store.activeProject?.name ?? '';
      pendingDeleteProjectId.value = null;
      void store.refreshProjectList();
    }
  },
);

async function handleCreateProject(): Promise<void> {
  const name = newProjectName.value.trim();
  if (!name) return;
  const ok = await store.createNewProject(name);
  if (ok) {
    newProjectName.value = '';
  }
}

async function handleRenameActive(): Promise<void> {
  const trimmed = renameInput.value.trim();
  if (!trimmed) return;
  await store.renameCurrentProject(trimmed);
}

async function handleDuplicate(projectId: ProjectId, currentName: string): Promise<void> {
  await store.duplicateProjectById(projectId, `${currentName} Copy`);
}

async function confirmDelete(projectId: ProjectId): Promise<void> {
  pendingDeleteProjectId.value = null;
  await store.deleteProjectById(projectId);
}
</script>

<template>
  <div
    v-if="store.isProjectHubOpen"
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
    @click.self="store.openProjectHub(false)"
  >
    <div class="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-xl border border-zinc-700 bg-zinc-900 shadow-2xl">
      <div class="flex items-center justify-between border-b border-zinc-800 px-5 py-3.5">
        <div>
          <h2 class="text-sm font-semibold text-zinc-100">Project Manager</h2>
          <p class="text-xs text-zinc-400">Local `.vfproj.json` storage inside AppData</p>
        </div>
        <button
          type="button"
          class="rounded-md px-2 py-1 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
          @click="store.openProjectHub(false)"
        >
          Close
        </button>
      </div>

      <div class="space-y-4 overflow-y-auto p-5 text-xs">
        <form class="flex gap-2" @submit.prevent="handleCreateProject">
          <input
            v-model="newProjectName"
            type="text"
            placeholder="New project name (e.g. Khmer Vlog Ep 1)"
            class="flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-zinc-100 placeholder:text-zinc-500 focus:border-indigo-500 focus:outline-none"
          />
          <button
            type="submit"
            class="rounded-md bg-indigo-600 px-3.5 py-2 font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
            :disabled="!newProjectName.trim()"
          >
            Create Project
          </button>
        </form>

        <form
          v-if="store.activeProject"
          class="flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-950/60 p-3"
          @submit.prevent="handleRenameActive"
        >
          <span class="shrink-0 text-zinc-400">Rename active:</span>
          <input
            v-model="renameInput"
            type="text"
            class="flex-1 rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-zinc-100 focus:border-indigo-500 focus:outline-none"
          />
          <button
            type="submit"
            class="rounded border border-zinc-700 bg-zinc-800 px-3 py-1.5 font-medium text-zinc-200 hover:bg-zinc-700"
          >
            Apply
          </button>
        </form>

        <div class="space-y-2">
          <p class="text-[11px] font-semibold uppercase tracking-wide text-zinc-400">
            Saved Projects ({{ store.projects.length }})
          </p>

          <div
            v-if="store.projects.length === 0"
            class="rounded-lg border border-dashed border-zinc-800 p-6 text-center text-zinc-500"
          >
            No saved projects found yet.
          </div>

          <div
            v-for="proj in store.projects"
            :key="proj.id"
            class="flex items-center justify-between gap-3 rounded-lg border p-3"
            :class="
              store.activeProject?.id === proj.id
                ? 'border-indigo-500/70 bg-indigo-950/20'
                : 'border-zinc-800 bg-zinc-950/40'
            "
          >
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2">
                <p class="truncate font-medium text-zinc-100">{{ proj.name }}</p>
                <span
                  v-if="store.activeProject?.id === proj.id"
                  class="rounded bg-indigo-600/30 px-1.5 py-0.5 text-[10px] text-indigo-300"
                >
                  Active
                </span>
                <span
                  v-if="proj.hasRecovery"
                  class="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-300"
                >
                  Autosave
                </span>
              </div>
              <p class="mt-0.5 truncate font-mono text-[10px] text-zinc-500">{{ proj.location }}</p>
            </div>

            <div class="flex shrink-0 items-center gap-1.5">
              <button
                v-if="store.activeProject?.id !== proj.id"
                type="button"
                class="rounded bg-zinc-800 px-2.5 py-1 font-medium text-zinc-200 hover:bg-zinc-700"
                @click="store.openProject(proj.id)"
              >
                Open
              </button>
              <button
                type="button"
                class="rounded bg-zinc-800 px-2 py-1 text-zinc-300 hover:bg-zinc-700"
                @click="handleDuplicate(proj.id, proj.name)"
              >
                Duplicate
              </button>

              <template v-if="pendingDeleteProjectId === proj.id">
                <button
                  type="button"
                  class="rounded bg-rose-600 px-2 py-1 font-medium text-white hover:bg-rose-500"
                  @click="confirmDelete(proj.id)"
                >
                  Confirm
                </button>
                <button
                  type="button"
                  class="rounded bg-zinc-800 px-2 py-1 text-zinc-300 hover:bg-zinc-700"
                  @click="pendingDeleteProjectId = null"
                >
                  No
                </button>
              </template>
              <button
                v-else
                type="button"
                class="rounded px-2 py-1 text-zinc-500 hover:bg-rose-950/60 hover:text-rose-300"
                @click="pendingDeleteProjectId = proj.id"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

