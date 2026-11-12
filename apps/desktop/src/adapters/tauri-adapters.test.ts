import { toJobId } from '@videoforge/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => ({
  invoke: vi.fn(),
  convertFileSrc: vi.fn((path: string) => `http://asset.localhost/${encodeURIComponent(path)}`),
  openDialog: vi.fn(),
  saveDialog: vi.fn(),
  channelInstances: [] as Array<{ onmessage?: (payload: unknown) => void }>,
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: mockState.invoke,
  convertFileSrc: mockState.convertFileSrc,
  Channel: class MockChannel<T> {
    onmessage?: (payload: T) => void;
    constructor() {
      mockState.channelInstances.push(this as { onmessage?: (payload: unknown) => void });
    }
  },
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: mockState.openDialog,
  save: mockState.saveDialog,
}));

import { TauriFileSystemProvider, TauriMediaProcessor } from '../index.js';

describe('TauriFileSystemProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.channelInstances.length = 0;
  });

  it('authorizes selected media paths via Rust and produces streaming asset URLs', async () => {
    mockState.openDialog.mockResolvedValueOnce(['D:\\Videos\\khmer.mp4']);
    mockState.invoke.mockResolvedValueOnce(['D:\\Videos\\khmer.mp4']);

    const fs = new TauriFileSystemProvider();
    const picked = await fs.pickMediaFiles({ multiple: true });

    expect(picked).toEqual({ ok: true, value: ['D:\\Videos\\khmer.mp4'] });
    expect(mockState.invoke).toHaveBeenCalledWith('authorize_media_paths', {
      paths: ['D:\\Videos\\khmer.mp4'],
    });
    expect(fs.toPreviewUrl('D:\\Videos\\khmer.mp4')).toContain('asset.localhost');
  });

  it('sanitizes suggested export filename in save dialog', async () => {
    mockState.saveDialog.mockResolvedValueOnce('D:\\Exports\\My_Cut.mp4');
    const fs = new TauriFileSystemProvider();
    const saved = await fs.pickExportSavePath({
      defaultFileName: 'My:Cut?',
      format: 'mp4',
    });

    expect(saved).toEqual({ ok: true, value: 'D:\\Exports\\My_Cut.mp4' });
    expect(mockState.saveDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultPath: 'My_Cut_.mp4',
      }),
    );
  });
});

describe('TauriMediaProcessor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.channelInstances.length = 0;
  });

  it('validates probeMedia DTOs and rejects malformed IPC payloads', async () => {
    const processor = new TauriMediaProcessor();

    mockState.invoke.mockResolvedValueOnce({
      path: 'D:\\Videos\\clip.mp4',
      fileSizeBytes: 5000,
      modifiedTimeMs: 1000,
      formatName: 'mp4',
      durationMs: 3000,
      previewCompatibility: 'native',
    });
    const valid = await processor.probeMedia('D:\\Videos\\clip.mp4');
    expect(valid.ok).toBe(true);

    mockState.invoke.mockResolvedValueOnce({
      path: '..\\outside.mp4',
      fileSizeBytes: 10,
      modifiedTimeMs: 10,
      formatName: 'mp4',
      durationMs: 10,
      previewCompatibility: 'native',
    });
    const unsafe = await processor.probeMedia('..\\outside.mp4');
    expect(unsafe.ok).toBe(false);
    if (!unsafe.ok) {
      expect(unsafe.error.code).toBe('PATH_SECURITY_ERROR');
    }
  });

  it('streams validated Channel progress events during generateProxy and blocks traversal requests', async () => {
    const processor = new TauriMediaProcessor();

    const invalid = await processor.generateProxy({
      jobId: toJobId('job_bad'),
      sourcePath: '../bad.mp4',
      outputPath: 'D:\\Cache\\proxy.mp4',
      maxHeight: 720,
    });
    expect(invalid.ok).toBe(false);
    expect(mockState.invoke).not.toHaveBeenCalled();

    const events: number[] = [];
    mockState.invoke.mockImplementationOnce(async (_cmd, args) => {
      const ch = args?.onEvent as { onmessage?: (payload: unknown) => void };
      ch.onmessage?.({
        jobId: 'job_proxy_1',
        stage: 'proxying',
        percent: 50,
        processedMs: 2500,
        totalMs: 5000,
      });
      ch.onmessage?.({ invalidPayload: true });
      return {
        outputPath: 'D:\\Cache\\proxy.mp4',
        width: 1280,
        height: 720,
        codec: 'h264',
      };
    });

    const result = await processor.generateProxy(
      {
        jobId: toJobId('job_proxy_1'),
        sourcePath: 'D:\\Videos\\raw.mov',
        outputPath: 'D:\\Cache\\proxy.mp4',
        maxHeight: 720,
      },
      (ev) => events.push(ev.percent),
    );

    expect(result.ok).toBe(true);
    expect(events).toEqual([50]);
  });
});

