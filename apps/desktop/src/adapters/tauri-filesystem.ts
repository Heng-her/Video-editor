import { convertFileSrc } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';
import type { FileStats, FileSystemProvider } from '@videoforge/media-engine';
import type { ExportContainerFormat } from '@videoforge/project-schema';
import { createAppError, err, ok, sanitizeFileName, type Result } from '@videoforge/shared';
import { authorizeMediaPaths, checkFileExists, getFileStats } from '../ipc/tauri-commands.js';

const IMPORT_MEDIA_EXTENSIONS = [
  'mp4',
  'mov',
  'mkv',
  'webm',
  'avi',
  'm4v',
  'mp3',
  'wav',
  'aac',
  'flac',
  'm4a',
  'ogg',
  'png',
  'jpg',
  'jpeg',
  'webp',
];

/** Desktop FileSystemProvider backed by Tauri native dialogs and scoped asset URLs. */
export class TauriFileSystemProvider implements FileSystemProvider {
  async pickMediaFiles(options?: { readonly multiple?: boolean }): Promise<Result<string[]>> {
    try {
      const selection = await open({
        multiple: options?.multiple ?? true,
        directory: false,
        filters: [
          {
            name: 'Media Files',
            extensions: IMPORT_MEDIA_EXTENSIONS,
          },
        ],
      });

      if (selection === null) {
        return ok([]);
      }

      const selectedPaths = Array.isArray(selection) ? selection : [selection];
      if (selectedPaths.length === 0) {
        return ok([]);
      }

      return await authorizeMediaPaths(selectedPaths);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return err(
        createAppError('PERMISSION_DENIED', message, {
          userMessage: 'Failed to open native media file picker.',
          recoverable: true,
        }),
      );
    }
  }

  async pickExportSavePath(options: {
    readonly defaultFileName: string;
    readonly format: ExportContainerFormat;
  }): Promise<Result<string | null>> {
    try {
      const safeName = sanitizeFileName(options.defaultFileName, 'export');
      const suggested = safeName.toLowerCase().endsWith(`.${options.format}`)
        ? safeName
        : `${safeName}.${options.format}`;

      const selected = await save({
        defaultPath: suggested,
        filters: [
          {
            name: options.format.toUpperCase(),
            extensions: [options.format],
          },
        ],
      });

      return ok(selected);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return err(
        createAppError('PERMISSION_DENIED', message, {
          userMessage: 'Failed to open export destination dialog.',
          recoverable: true,
        }),
      );
    }
  }

  async exists(path: string): Promise<Result<boolean>> {
    return checkFileExists(path);
  }

  async getFileStats(path: string): Promise<Result<FileStats>> {
    return getFileStats(path);
  }

  toPreviewUrl(localPath: string): string {
    return convertFileSrc(localPath);
  }
}

