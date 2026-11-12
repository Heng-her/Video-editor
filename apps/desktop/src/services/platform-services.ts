import type { PlatformServices } from '@videoforge/media-engine';
import { TauriAIProcessingService } from '../adapters/tauri-ai-service.js';
import { TauriFileSystemProvider } from '../adapters/tauri-filesystem.js';
import { TauriMediaProcessor } from '../adapters/tauri-media-processor.js';
import { TauriProjectStorage } from '../adapters/tauri-project-storage.js';
import { TauriRenderService } from '../adapters/tauri-render-service.js';

/** Builds the Desktop PlatformServices bundle backed by Tauri native adapters. */
export function createDesktopPlatformServices(): PlatformServices {
  return {
    fileSystem: new TauriFileSystemProvider(),
    mediaProcessor: new TauriMediaProcessor(),
    projectStorage: new TauriProjectStorage(),
    renderService: new TauriRenderService(),
    aiService: new TauriAIProcessingService(),
  };
}

