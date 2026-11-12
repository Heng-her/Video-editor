import {
  resolvePreviewSource,
  type FFmpegCapabilities,
  type JobProgressEvent,
  type PlatformServices,
  type ProjectSummary,
  type ResolvedPreviewSource,
} from '@videoforge/media-engine';
import type { MediaAsset, ProjectDocument } from '@videoforge/project-schema';
import {
  createAppError,
  pathsEqualNormalized,
  toJobId,
  type AppError,
  type AssetId,
  type JobId,
  type ProjectId,
  type Result,
} from '@videoforge/shared';
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { getMediaCacheDirs, type MediaCacheDirs } from '../ipc/tauri-commands.js';
import { buildMediaAssetFromProbe, createAssetId, joinCacheFilePath } from '../services/media-asset-factory.js';
import { createDesktopPlatformServices } from '../services/platform-services.js';

export type CacheDirsResolver = () => Promise<Result<MediaCacheDirs>>;

export interface WorkspacePreviewState {
  readonly asset: MediaAsset;
  readonly resolved: ResolvedPreviewSource | null;
  readonly previewUrl: string | null;
}

function createUniqueJobId(prefix: string): JobId {
  const token =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().replaceAll('-', '').slice(0, 10)
      : `${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;
  return toJobId(`${prefix}_${token}`);
}

export const useEditorWorkspaceStore = defineStore('editorWorkspace', () => {
  let services: PlatformServices | null = null;
  let resolveCacheDirs: CacheDirsResolver = getMediaCacheDirs;

  const capabilities = ref<FFmpegCapabilities | null>(null);
  const cacheDirs = ref<MediaCacheDirs | null>(null);
  const projects = ref<ProjectSummary[]>([]);
  const activeProject = ref<ProjectDocument | null>(null);
  const recoveryCandidate = ref<ProjectDocument | null>(null);
  const selectedAssetId = ref<AssetId | null>(null);
  const proxyJobs = ref<Record<string, JobProgressEvent>>({});
  const activeJobIdByAsset = ref<Record<string, JobId>>({});

  const isInitializing = ref(false);
  const isImporting = ref(false);
  const isSaving = ref(false);
  const hasUnsavedChanges = ref(false);
  const lastSavedAtIso = ref<string | null>(null);
  const statusMessage = ref('Ready');
  const errorBanner = ref<AppError | null>(null);
  const isProjectHubOpen = ref(false);

  const selectedAsset = computed<MediaAsset | null>(() => {
    const project = activeProject.value;
    if (!project || !selectedAssetId.value) return null;
    return project.assets.find((item) => item.id === selectedAssetId.value) ?? null;
  });

  const selectedPreview = computed<WorkspacePreviewState | null>(() => {
    const asset = selectedAsset.value;
    if (!asset) return null;
    const resolved = resolvePreviewSource(asset);
    const activeServices = getServices();
    return {
      asset,
      resolved,
      previewUrl: resolved ? activeServices.fileSystem.toPreviewUrl(resolved.path) : null,
    };
  });

  const activeProxyJobCount = computed(() => Object.keys(activeJobIdByAsset.value).length);

  const isFfmpegReady = computed(
    () => Boolean(capabilities.value?.ffmpegAvailable && capabilities.value?.ffprobeAvailable),
  );

  const isKhmerTypographyReady = computed(
    () => Boolean(capabilities.value?.hasLibass && capabilities.value?.hasKhmerFontSupport),
  );

  function getServices(): PlatformServices {
    if (!services) {
      services = createDesktopPlatformServices();
    }
    return services;
  }

  function clearError(): void {
    errorBanner.value = null;
  }

  function selectAsset(assetId: AssetId | null): void {
    selectedAssetId.value = assetId;
  }

  function openProjectHub(open: boolean): void {
    isProjectHubOpen.value = open;
  }

  function resolveAssetUrl(localPath: string): string {
    return getServices().fileSystem.toPreviewUrl(localPath);
  }

  async function refreshProjectList(): Promise<void> {
    const listed = await getServices().projectStorage.listProjects();
    if (!listed.ok) {
      errorBanner.value = listed.error;
      return;
    }
    projects.value = listed.value;
  }

  async function initialize(
    customServices?: PlatformServices,
    customCacheDirsResolver?: CacheDirsResolver,
  ): Promise<void> {
    if (customServices) {
      services = customServices;
    }
    if (customCacheDirsResolver) {
      resolveCacheDirs = customCacheDirsResolver;
    }

    isInitializing.value = true;
    errorBanner.value = null;
    statusMessage.value = 'Checking FFmpeg, fonts, and local project storage...';

    try {
      const [capsRes, cacheRes] = await Promise.all([
        getServices().mediaProcessor.checkCapabilities(),
        resolveCacheDirs(),
      ]);

      if (capsRes.ok) {
        capabilities.value = capsRes.value;
      } else {
        errorBanner.value = capsRes.error;
      }

      if (cacheRes.ok) {
        cacheDirs.value = cacheRes.value;
      } else if (!errorBanner.value) {
        errorBanner.value = cacheRes.error;
      }

      await refreshProjectList();

      if (projects.value.length > 0 && projects.value[0]) {
        await openProject(projects.value[0].id);
      } else {
        await createNewProject('Untitled Project');
      }

      statusMessage.value = 'Workspace ready';
    } finally {
      isInitializing.value = false;
    }
  }

  async function checkAndSetRecoveryCandidate(projectId: ProjectId): Promise<void> {
    const recRes = await getServices().projectStorage.loadRecovery(projectId);
    if (recRes.ok && recRes.value) {
      recoveryCandidate.value = recRes.value;
    } else {
      recoveryCandidate.value = null;
    }
  }

  async function createNewProject(name: string): Promise<boolean> {
    const created = await getServices().projectStorage.createProject(name);
    if (!created.ok) {
      errorBanner.value = created.error;
      return false;
    }

    activeProject.value = created.value;
    recoveryCandidate.value = null;
    selectedAssetId.value = created.value.assets[0]?.id ?? null;
    hasUnsavedChanges.value = false;
    lastSavedAtIso.value = created.value.updatedAtIso;
    statusMessage.value = `Created project "${created.value.name}"`;
    isProjectHubOpen.value = false;
    await refreshProjectList();
    return true;
  }

  async function openProject(projectId: ProjectId): Promise<boolean> {
    const loaded = await getServices().projectStorage.loadProject(projectId);
    if (!loaded.ok) {
      errorBanner.value = loaded.error;
      return false;
    }

    activeProject.value = loaded.value;
    selectedAssetId.value = loaded.value.assets[0]?.id ?? null;
    hasUnsavedChanges.value = false;
    lastSavedAtIso.value = loaded.value.updatedAtIso;
    statusMessage.value = `Opened "${loaded.value.name}"`;
    isProjectHubOpen.value = false;
    await checkAndSetRecoveryCandidate(projectId);
    return true;
  }

  async function restoreRecovery(): Promise<void> {
    const candidate = recoveryCandidate.value;
    if (!candidate) return;
    activeProject.value = candidate;
    selectedAssetId.value = candidate.assets[0]?.id ?? null;
    recoveryCandidate.value = null;
    hasUnsavedChanges.value = true;
    statusMessage.value = 'Recovered autosave snapshot — remember to Save Project.';
  }

  async function dismissRecovery(): Promise<void> {
    const project = activeProject.value;
    if (project) {
      await getServices().projectStorage.clearRecovery(project.id);
    }
    recoveryCandidate.value = null;
    await refreshProjectList();
  }

  async function saveCurrentProject(): Promise<boolean> {
    const project = activeProject.value;
    if (!project) return false;

    isSaving.value = true;
    try {
      const updatedAtIso = new Date().toISOString();
      const snapshot: ProjectDocument = { ...project, updatedAtIso };
      const saved = await getServices().projectStorage.saveProject(snapshot);
      if (!saved.ok) {
        errorBanner.value = saved.error;
        return false;
      }

      activeProject.value = snapshot;
      hasUnsavedChanges.value = false;
      lastSavedAtIso.value = updatedAtIso;
      recoveryCandidate.value = null;
      statusMessage.value = `Saved "${snapshot.name}"`;
      await refreshProjectList();
      return true;
    } finally {
      isSaving.value = false;
    }
  }

  async function persistAutosave(): Promise<void> {
    const project = activeProject.value;
    if (!project) return;
    const updatedAtIso = new Date().toISOString();
    const snapshot: ProjectDocument = { ...project, updatedAtIso };
    activeProject.value = snapshot;
    const saved = await getServices().projectStorage.saveAutosave(snapshot);
    if (saved.ok) {
      await refreshProjectList();
    }
  }

  async function renameCurrentProject(newName: string): Promise<boolean> {
    const project = activeProject.value;
    if (!project) return false;

    const updated: ProjectDocument = {
      ...project,
      name: newName.trim(),
      updatedAtIso: new Date().toISOString(),
    };
    const saved = await getServices().projectStorage.saveProject(updated);
    if (!saved.ok) {
      errorBanner.value = saved.error;
      return false;
    }

    activeProject.value = updated;
    hasUnsavedChanges.value = false;
    lastSavedAtIso.value = updated.updatedAtIso;
    statusMessage.value = `Renamed project to "${updated.name}"`;
    await refreshProjectList();
    return true;
  }

  async function duplicateProjectById(projectId: ProjectId, copyName: string): Promise<boolean> {
    const duplicated = await getServices().projectStorage.duplicateProject(projectId, copyName);
    if (!duplicated.ok) {
      errorBanner.value = duplicated.error;
      return false;
    }
    await refreshProjectList();
    statusMessage.value = `Duplicated project as "${duplicated.value.name}"`;
    return true;
  }

  async function deleteProjectById(projectId: ProjectId): Promise<boolean> {
    const deleted = await getServices().projectStorage.deleteProject(projectId);
    if (!deleted.ok) {
      errorBanner.value = deleted.error;
      return false;
    }

    await refreshProjectList();
    if (activeProject.value?.id === projectId) {
      recoveryCandidate.value = null;
      if (projects.value.length > 0 && projects.value[0]) {
        await openProject(projects.value[0].id);
      } else {
        await createNewProject('Untitled Project');
      }
    }
    statusMessage.value = 'Deleted project';
    return true;
  }

  async function importMediaFiles(): Promise<void> {
    if (isImporting.value) return;
    if (!activeProject.value) {
      const created = await createNewProject('Untitled Project');
      if (!created) return;
    }

    isImporting.value = true;
    errorBanner.value = null;

    try {
      const picked = await getServices().fileSystem.pickMediaFiles({ multiple: true });
      if (!picked.ok) {
        errorBanner.value = picked.error;
        return;
      }
      if (picked.value.length === 0) {
        return;
      }

      const project = activeProject.value;
      if (!project) return;

      const addedAssets: MediaAsset[] = [];
      for (const filePath of picked.value) {
        const duplicate = project.assets.some((existing) =>
          pathsEqualNormalized(existing.originalPath, filePath),
        );
        if (duplicate) {
          continue;
        }

        statusMessage.value = `Probing ${filePath}...`;
        const probed = await getServices().mediaProcessor.probeMedia(filePath);
        if (!probed.ok) {
          errorBanner.value = probed.error;
          continue;
        }

        const assetId = createAssetId();
        let thumbnailPath: string | undefined;
        if (probed.value.video && cacheDirs.value) {
          const thumbSeekMs =
            probed.value.durationMs > 200
              ? Math.min(1000, Math.floor(probed.value.durationMs / 4))
              : 0;
          const tentativeOut = joinCacheFilePath(cacheDirs.value.thumbnailsDir, `${assetId}.jpg`);
          const thumbRes = await getServices().mediaProcessor.generateThumbnail({
            sourcePath: filePath,
            outputPath: tentativeOut,
            timestampMs: thumbSeekMs,
            maxWidth: 320,
          });
          if (thumbRes.ok) {
            thumbnailPath = thumbRes.value.outputPath;
          }
        }

        const built = buildMediaAssetFromProbe({
          id: assetId,
          path: filePath,
          probe: probed.value,
          ...(thumbnailPath !== undefined ? { thumbnailPath } : {}),
        });
        if (!built.ok) {
          errorBanner.value = built.error;
          continue;
        }

        addedAssets.push(built.value);
      }

      if (addedAssets.length > 0 && activeProject.value) {
        activeProject.value = {
          ...activeProject.value,
          assets: [...activeProject.value.assets, ...addedAssets],
        };
        selectedAssetId.value = addedAssets[0]?.id ?? selectedAssetId.value;
        hasUnsavedChanges.value = true;
        statusMessage.value = `Imported ${addedAssets.length} media file(s)`;
        await persistAutosave();
      } else {
        statusMessage.value = 'No new media files imported';
      }
    } finally {
      isImporting.value = false;
    }
  }

  async function generateProxyForAsset(assetId: AssetId): Promise<void> {
    const project = activeProject.value;
    if (!project) return;

    const targetAsset = project.assets.find((item) => item.id === assetId);
    if (!targetAsset || targetAsset.kind !== 'video') return;
    if (activeJobIdByAsset.value[assetId]) return;

    if (!cacheDirs.value) {
      errorBanner.value = createAppError(
        'STORAGE_ERROR',
        'Media cache directories are not initialized.',
        {
          userMessage: 'Cannot generate proxy because local cache folder could not be resolved.',
          recoverable: true,
        },
      );
      return;
    }

    const jobId = createUniqueJobId('proxy');
    const outputPath = joinCacheFilePath(cacheDirs.value.proxiesDir, `${assetId}.proxy.mp4`);

    updateAsset(assetId, (asset) => ({ ...asset, status: 'proxying' }));
    activeJobIdByAsset.value = { ...activeJobIdByAsset.value, [assetId]: jobId };
    statusMessage.value = `Generating preview proxy for "${targetAsset.name}"...`;

    try {
      const res = await getServices().mediaProcessor.generateProxy(
        {
          jobId,
          sourcePath: targetAsset.originalPath,
          outputPath,
          maxHeight: 720,
        },
        (progress) => {
          proxyJobs.value = { ...proxyJobs.value, [assetId]: progress };
        },
      );

      if (!res.ok) {
        updateAsset(assetId, (asset) => ({ ...asset, status: 'ready' }));
        if (res.error.code !== 'JOB_CANCELLED') {
          errorBanner.value = res.error;
          statusMessage.value = `Proxy failed for "${targetAsset.name}"`;
        } else {
          statusMessage.value = `Cancelled proxy for "${targetAsset.name}"`;
        }
        return;
      }

      updateAsset(assetId, (asset) => ({
        ...asset,
        status: 'ready',
        proxy: {
          path: res.value.outputPath,
          width: res.value.width,
          height: res.value.height,
          codec: res.value.codec,
          generatedAtIso: new Date().toISOString(),
        },
      }));
      hasUnsavedChanges.value = true;
      statusMessage.value = `Preview proxy ready for "${targetAsset.name}"`;
      await persistAutosave();
    } finally {
      const nextJobs = { ...proxyJobs.value };
      delete nextJobs[assetId];
      proxyJobs.value = nextJobs;

      const nextActiveIds = { ...activeJobIdByAsset.value };
      delete nextActiveIds[assetId];
      activeJobIdByAsset.value = nextActiveIds;
    }
  }

  async function cancelProxyForAsset(assetId: AssetId): Promise<void> {
    const jobId = activeJobIdByAsset.value[assetId];
    if (!jobId) return;
    await getServices().mediaProcessor.cancelTask(jobId);
  }

  async function removeAsset(assetId: AssetId): Promise<void> {
    const project = activeProject.value;
    if (!project) return;

    const remainingAssets = project.assets.filter((item) => item.id !== assetId);
    const cleanedTracks = project.timeline.tracks.map((track) => ({
      ...track,
      clips: track.clips.filter((clip) => clip.assetId !== assetId),
    }));

    activeProject.value = {
      ...project,
      assets: remainingAssets,
      timeline: {
        ...project.timeline,
        tracks: cleanedTracks,
      },
    };

    if (selectedAssetId.value === assetId) {
      selectedAssetId.value = remainingAssets[0]?.id ?? null;
    }

    hasUnsavedChanges.value = true;
    statusMessage.value = 'Removed asset from project library';
    await persistAutosave();
  }

  function updateAsset(assetId: AssetId, updater: (asset: MediaAsset) => MediaAsset): void {
    const project = activeProject.value;
    if (!project) return;
    activeProject.value = {
      ...project,
      assets: project.assets.map((asset) => (asset.id === assetId ? updater(asset) : asset)),
    };
  }

  return {
    capabilities,
    cacheDirs,
    projects,
    activeProject,
    recoveryCandidate,
    selectedAssetId,
    selectedAsset,
    selectedPreview,
    proxyJobs,
    activeJobIdByAsset,
    activeProxyJobCount,
    isFfmpegReady,
    isKhmerTypographyReady,
    isInitializing,
    isImporting,
    isSaving,
    hasUnsavedChanges,
    lastSavedAtIso,
    statusMessage,
    errorBanner,
    isProjectHubOpen,
    clearError,
    selectAsset,
    openProjectHub,
    resolveAssetUrl,
    initialize,
    refreshProjectList,
    createNewProject,
    openProject,
    restoreRecovery,
    dismissRecovery,
    saveCurrentProject,
    renameCurrentProject,
    duplicateProjectById,
    deleteProjectById,
    importMediaFiles,
    generateProxyForAsset,
    cancelProxyForAsset,
    removeAsset,
  };
});
