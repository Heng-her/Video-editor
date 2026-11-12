import type { ProjectStorage, ProjectSummary } from '@videoforge/media-engine';
import {
  createEmptyProject,
  parseProjectDocument,
  ProjectDocumentSchema,
  type MediaAsset,
  type ProjectDocument,
} from '@videoforge/project-schema';
import { createAppError, err, ok, toProjectId, type ProjectId, type Result } from '@videoforge/shared';
import {
  authorizeMediaPaths,
  checkFileExists,
  clearProjectRecovery,
  deleteProjectStorage,
  listProjects as ipcListProjects,
  loadProjectJson,
  loadRecoveryJson,
  saveAutosaveJson,
  saveProjectJson,
} from '../ipc/tauri-commands.js';

function createUniqueProjectId(): ProjectId {
  const token =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().replaceAll('-', '').slice(0, 12)
      : `${Date.now()}`;
  return toProjectId(`proj_${token}`);
}

/** Desktop ProjectStorage backed by atomic Rust JSON files inside local app data. */
export class TauriProjectStorage implements ProjectStorage {
  async listProjects(): Promise<Result<ProjectSummary[]>> {
    return ipcListProjects();
  }

  async createProject(name: string): Promise<Result<ProjectDocument>> {
    const trimmed = name.trim();
    if (trimmed.length === 0) {
      return err(
        createAppError('VALIDATION_ERROR', 'Project name must not be empty.', {
          userMessage: 'Please enter a valid project name.',
          recoverable: true,
        }),
      );
    }

    const project = createEmptyProject({
      id: createUniqueProjectId(),
      name: trimmed,
    });
    const saved = await saveProjectJson(project);
    if (!saved.ok) return saved;
    return ok(project);
  }

  async loadProject(projectId: ProjectId): Promise<Result<ProjectDocument>> {
    const raw = await loadProjectJson(projectId);
    if (!raw.ok) return raw;
    return this.parseAndReconcileAssets(raw.value);
  }

  async saveProject(project: ProjectDocument): Promise<Result<void>> {
    const validated = ProjectDocumentSchema.safeParse({
      ...project,
      updatedAtIso: new Date().toISOString(),
    });
    if (!validated.success) {
      return err(
        createAppError('VALIDATION_ERROR', 'Project document failed validation before save.', {
          userMessage: 'Project data is invalid and cannot be saved.',
          recoverable: true,
        }),
      );
    }

    const saved = await saveProjectJson(validated.data);
    if (!saved.ok) return saved;
    await clearProjectRecovery(validated.data.id);
    return ok(undefined);
  }

  async saveAutosave(project: ProjectDocument): Promise<Result<void>> {
    const validated = ProjectDocumentSchema.safeParse({
      ...project,
      updatedAtIso: new Date().toISOString(),
    });
    if (!validated.success) {
      return err(
        createAppError('VALIDATION_ERROR', 'Project document failed validation before autosave.', {
          userMessage: 'Could not autosave project due to invalid data.',
          recoverable: true,
        }),
      );
    }
    return saveAutosaveJson(validated.data);
  }

  async loadRecovery(projectId: ProjectId): Promise<Result<ProjectDocument | null>> {
    const raw = await loadRecoveryJson(projectId);
    if (!raw.ok) return raw;
    if (raw.value === null || raw.value === undefined) {
      return ok(null);
    }
    return this.parseAndReconcileAssets(raw.value);
  }

  async clearRecovery(projectId: ProjectId): Promise<Result<void>> {
    return clearProjectRecovery(projectId);
  }

  async renameProject(projectId: ProjectId, newName: string): Promise<Result<ProjectDocument>> {
    const trimmed = newName.trim();
    if (trimmed.length === 0) {
      return err(
        createAppError('VALIDATION_ERROR', 'New project name must not be empty.', {
          userMessage: 'Project name cannot be empty.',
          recoverable: true,
        }),
      );
    }

    const loaded = await this.loadProject(projectId);
    if (!loaded.ok) return loaded;

    const updated: ProjectDocument = {
      ...loaded.value,
      name: trimmed,
      updatedAtIso: new Date().toISOString(),
    };
    const saved = await saveProjectJson(updated);
    if (!saved.ok) return saved;
    return ok(updated);
  }

  async duplicateProject(projectId: ProjectId, newName: string): Promise<Result<ProjectDocument>> {
    const trimmed = newName.trim();
    if (trimmed.length === 0) {
      return err(
        createAppError('VALIDATION_ERROR', 'Duplicate project name must not be empty.', {
          userMessage: 'Please provide a name for the duplicated project.',
          recoverable: true,
        }),
      );
    }

    const loaded = await this.loadProject(projectId);
    if (!loaded.ok) return loaded;

    const nowIso = new Date().toISOString();
    const copy: ProjectDocument = {
      ...loaded.value,
      id: createUniqueProjectId(),
      name: trimmed,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    };
    const saved = await saveProjectJson(copy);
    if (!saved.ok) return saved;
    return ok(copy);
  }

  async deleteProject(projectId: ProjectId): Promise<Result<void>> {
    return deleteProjectStorage(projectId);
  }

  private async parseAndReconcileAssets(raw: unknown): Promise<Result<ProjectDocument>> {
    const parsed = parseProjectDocument(raw);
    if (!parsed.ok) return parsed;

    const existingSourcePaths: string[] = [];
    const reconciledAssets: MediaAsset[] = [];

    for (const asset of parsed.value.assets) {
      const sourceExistsRes = await checkFileExists(asset.originalPath);
      const sourceExists = sourceExistsRes.ok && sourceExistsRes.value;

      if (!sourceExists) {
        reconciledAssets.push({
          ...asset,
          status: 'missing',
          errorMessage: 'Original media file was moved or deleted from disk.',
        });
        continue;
      }

      existingSourcePaths.push(asset.originalPath);

      let thumbnailPath = asset.thumbnailPath;
      if (thumbnailPath) {
        const thumbExists = await checkFileExists(thumbnailPath);
        if (!thumbExists.ok || !thumbExists.value) {
          thumbnailPath = undefined;
        }
      }

      let proxy = asset.proxy;
      if (proxy) {
        const proxyExists = await checkFileExists(proxy.path);
        if (!proxyExists.ok || !proxyExists.value) {
          proxy = undefined;
        }
      }

      const {
        thumbnailPath: _oldThumb,
        proxy: _oldProxy,
        errorMessage: _oldErr,
        ...baseAsset
      } = asset;

      reconciledAssets.push({
        ...baseAsset,
        status: 'ready',
        ...(thumbnailPath !== undefined ? { thumbnailPath } : {}),
        ...(proxy !== undefined ? { proxy } : {}),
      });
    }

    if (existingSourcePaths.length > 0) {
      await authorizeMediaPaths(existingSourcePaths);
    }

    return ok({
      ...parsed.value,
      assets: reconciledAssets,
    });
  }
}
