import { convertFileSrc } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';
import type { FileStats, FileSystemProvider } from '@videoforge/media-engine';
import type { ExportContainerFormat } from '@videoforge/project-schema';
import { createAppError, err, ok, sanitizeFileName, type Result } from '@videoforge/shared';
import { authorizeMediaPaths, checkFileExists, getFileStats, saveSubtitleTextFile } from '../ipc/tauri-commands.js';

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

async function openNativeSaveDialog(options: {
  readonly defaultFileName: string;
  readonly fallbackStem: string;
  readonly extension: string;
  readonly filterLabel: string;
  readonly userErrorMessage: string;
}): Promise<Result<string | null>> {
  try {
    const safeName = sanitizeFileName(options.defaultFileName, options.fallbackStem);
    const extLower = `.${options.extension.toLowerCase()}`;
    const suggested = safeName.toLowerCase().endsWith(extLower)
      ? safeName
      : `${safeName}.${options.extension}`;

    const selected = await save({
      defaultPath: suggested,
      filters: [
        {
          name: options.filterLabel,
          extensions: [options.extension],
        },
      ],
    });

    return ok(selected);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return err(
      createAppError('PERMISSION_DENIED', message, {
        userMessage: options.userErrorMessage,
        recoverable: true,
      }),
    );
  }
}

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
    return openNativeSaveDialog({
      defaultFileName: options.defaultFileName,
      fallbackStem: 'export',
      extension: options.format,
      filterLabel: options.format.toUpperCase(),
      userErrorMessage: 'Failed to open export destination dialog.',
    });
  }

  async pickTextSavePath(options: {
    readonly defaultFileName: string;
    readonly extension: 'srt' | 'txt';
    readonly filterLabel: string;
  }): Promise<Result<string | null>> {
    return openNativeSaveDialog({
      defaultFileName: options.defaultFileName,
      fallbackStem: 'subtitles',
      extension: options.extension,
      filterLabel: options.filterLabel,
      userErrorMessage: 'Failed to open subtitle save dialog.',
    });
  }

  async pickDenoisedSavePath(options: {
    readonly defaultFileName: string;
    readonly extension: string;
    readonly filterLabel: string;
  }): Promise<Result<string | null>> {
    return openNativeSaveDialog({
      defaultFileName: options.defaultFileName,
      fallbackStem: 'cleaned_media',
      extension: options.extension,
      filterLabel: options.filterLabel,
      userErrorMessage: 'Failed to open clean media save dialog.',
    });
  }

  async writeTextFile(outputPath: string, content: string): Promise<Result<string>> {
    return saveSubtitleTextFile(outputPath, content);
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

