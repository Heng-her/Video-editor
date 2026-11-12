import { createEmptyProject } from '@videoforge/project-schema';
import { toJobId, toProjectId } from '@videoforge/shared';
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

import {
  TauriAIProcessingService,
  TauriFileSystemProvider,
  TauriMediaProcessor,
  TauriRenderService,
} from '../index.js';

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

describe('TauriRenderService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.channelInstances.length = 0;
  });

  it('validates export request, streams progress events, verifies output, and blocks unsafe paths', async () => {
    const render = new TauriRenderService();
    const project = createEmptyProject({
      id: toProjectId('proj_render_1'),
      name: 'Render Test',
    });

    const invalid = await render.startExport(
      {
        jobId: toJobId('job_bad_out'),
        project,
        outputPath: '../outside.mp3',
      },
      () => {},
    );
    expect(invalid.ok).toBe(false);
    expect(mockState.invoke).not.toHaveBeenCalled();

    const stages: string[] = [];
    mockState.invoke.mockImplementationOnce(async (_cmd, args) => {
      const ch = args?.onEvent as { onmessage?: (payload: unknown) => void };
      ch.onmessage?.({
        jobId: 'job_exp_1',
        stage: 'rendering',
        percent: 75,
        processedMs: 3000,
        totalMs: 4000,
      });
      ch.onmessage?.({
        jobId: 'job_exp_1',
        stage: 'verifying',
        percent: 99,
        processedMs: 4000,
        totalMs: 4000,
      });
      return {
        outputPath: 'D:\\Exports\\audio.mp3',
        fileSizeBytes: 64000,
        durationMs: 4000,
        encoderUsed: 'libmp3lame',
        usedHardwareFallback: false,
        verified: true,
      };
    });

    const okRes = await render.startExport(
      {
        jobId: toJobId('job_exp_1'),
        project,
        outputPath: 'D:\\Exports\\audio.mp3',
      },
      (ev) => stages.push(ev.stage),
    );
    expect(okRes.ok).toBe(true);
    expect(stages).toEqual(['rendering', 'verifying']);

    const unsafeVerify = await render.verifyExportOutput('..\\escape.mp4');
    expect(unsafeVerify.ok).toBe(false);
    if (!unsafeVerify.ok) {
      expect(unsafeVerify.error.code).toBe('PATH_SECURITY_ERROR');
    }
  });
});

describe('TauriAIProcessingService & text save helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.channelInstances.length = 0;
  });

  it('rejects traversal paths, validates requests, streams Whisper progress, and saves .srt safely', async () => {
    const ai = new TauriAIProcessingService();

    const unsafe = await ai.generateSubtitles(
      {
        jobId: toJobId('job_sub_bad'),
        sourcePath: '..\\secret.mp4',
        sourceLanguage: 'auto',
        targetLanguage: 'en',
        whisperModel: 'small',
        translationProvider: 'offline-nllb',
      },
      () => {},
    );
    expect(unsafe.ok).toBe(false);
    if (!unsafe.ok) {
      expect(unsafe.error.code).toBe('PATH_SECURITY_ERROR');
    }

    const stages: string[] = [];
    mockState.invoke.mockImplementationOnce(async (_cmd, args) => {
      const ch = args?.onEvent as { onmessage?: (payload: unknown) => void };
      ch.onmessage?.({
        jobId: 'job_sub_1',
        stage: 'transcribing',
        percent: 60,
        processedMs: 2000,
        totalMs: 4000,
      });
      ch.onmessage?.({
        jobId: 'job_sub_1',
        stage: 'translating',
        percent: 88,
        processedMs: 4000,
        totalMs: 4000,
      });
      return {
        detectedLanguage: 'km',
        sourceLanguage: 'auto',
        targetLanguage: 'en',
        modelUsed: 'small',
        translationProvider: 'offline-nllb',
        cues: [
          {
            id: 'cue_1',
            startMs: 0,
            endMs: 1800,
            text: 'សួស្តីកម្ពុជា',
            translatedText: 'Hello Cambodia',
          },
        ],
        fullText: 'សួស្តីកម្ពុជា',
        translatedFullText: 'Hello Cambodia',
        warnings: [],
      };
    });

    const subRes = await ai.generateSubtitles(
      {
        jobId: toJobId('job_sub_1'),
        sourcePath: 'D:\\Videos\\khmer_clip.mp4',
        sourceLanguage: 'auto',
        targetLanguage: 'en',
        whisperModel: 'small',
        translationProvider: 'offline-nllb',
      },
      (ev) => stages.push(ev.stage),
    );
    expect(subRes.ok).toBe(true);
    expect(stages).toEqual(['transcribing', 'translating']);

    mockState.saveDialog.mockResolvedValueOnce('D:\\Exports\\khmer.srt');
    mockState.invoke.mockResolvedValueOnce('D:\\Exports\\khmer.srt');
    const fs = new TauriFileSystemProvider();
    const pickedPath = await fs.pickTextSavePath({
      defaultFileName: 'khmer:sub?',
      extension: 'srt',
      filterLabel: 'SubRip Subtitles (SRT)',
    });
    expect(pickedPath).toEqual({ ok: true, value: 'D:\\Exports\\khmer.srt' });

    const written = await fs.writeTextFile('D:\\Exports\\khmer.srt', '1\n00:00:00,000 --> 00:00:01,800\nសួស្តីកម្ពុជា\n');
    expect(written).toEqual({ ok: true, value: 'D:\\Exports\\khmer.srt' });
    expect(mockState.invoke).toHaveBeenCalledWith('save_subtitle_text_file', {
      outputPath: 'D:\\Exports\\khmer.srt',
      content: '1\n00:00:00,000 --> 00:00:01,800\nសួស្តីកម្ពុជា\n',
    });
  });

  it('validates noise reduction preview and clean export payloads via TauriMediaProcessor', async () => {
    const processor = new TauriMediaProcessor();

    // Reject out-of-range strength / traversal before IPC invoke
    const invalidPreview = await processor.denoiseAudioPreview({
      jobId: toJobId('job_dn_bad'),
      sourcePath: '..\\bad.mp4',
      outputPath: 'C:\\Cache\\audio-clean\\out.wav',
      options: {
        engine: 'rnnoise',
        strengthPercent: 150,
        reduceWindNoise: true,
        normalizeVolume: false,
        gainDb: 0,
        preserveSampleRate: true,
      },
    });
    expect(invalidPreview.ok).toBe(false);
    expect(mockState.invoke).not.toHaveBeenCalled();

    const stages: string[] = [];
    mockState.invoke.mockImplementationOnce(async (_cmd, args) => {
      const ch = args?.onEvent as { onmessage?: (payload: unknown) => void };
      ch.onmessage?.({
        jobId: 'job_dn_prev_1',
        stage: 'denoising',
        percent: 55,
        processedMs: 2200,
        totalMs: 4000,
      });
      return {
        outputPath: 'C:\\Cache\\audio-clean\\a1.clean.wav',
        engineUsed: 'rnnoise',
        sampleRate: 48000,
        channels: 2,
        durationMs: 4000,
        warnings: [],
      };
    });

    const previewRes = await processor.denoiseAudioPreview(
      {
        jobId: toJobId('job_dn_prev_1'),
        sourcePath: 'D:\\Videos\\noisy.mp4',
        outputPath: 'C:\\Cache\\audio-clean\\a1.clean.wav',
        options: {
          engine: 'rnnoise',
          strengthPercent: 80,
          reduceWindNoise: true,
          normalizeVolume: true,
          gainDb: 2,
          preserveSampleRate: true,
        },
      },
      (ev) => stages.push(ev.stage),
    );
    expect(previewRes.ok).toBe(true);
    expect(stages).toEqual(['denoising']);
    expect(mockState.invoke).toHaveBeenCalledWith(
      'preview_noise_reduction',
      expect.objectContaining({
        request: expect.objectContaining({
          options: expect.objectContaining({ engine: 'rnnoise', strengthPercent: 80 }),
        }),
      }),
    );

    mockState.invoke.mockResolvedValueOnce({
      outputPath: 'D:\\Exports\\noisy_clean.mp4',
      fileSizeBytes: 123_456,
      durationMs: 4000,
      encoderUsed: 'copy+aac',
      usedHardwareFallback: false,
      verified: true,
    });

    const exportRes = await processor.exportDenoisedMedia({
      jobId: toJobId('job_dn_exp_1'),
      sourcePath: 'D:\\Videos\\noisy.mp4',
      outputPath: 'D:\\Exports\\noisy_clean.mp4',
      options: {
        engine: 'deepfilternet',
        strengthPercent: 75,
        reduceWindNoise: true,
        normalizeVolume: false,
        gainDb: 0,
        preserveSampleRate: true,
      },
    });
    expect(exportRes.ok).toBe(true);
    expect(mockState.invoke).toHaveBeenCalledWith(
      'export_noise_reduced_media',
      expect.objectContaining({
        request: expect.objectContaining({
          outputPath: 'D:\\Exports\\noisy_clean.mp4',
          options: expect.objectContaining({ engine: 'deepfilternet' }),
        }),
      }),
    );
  });
});

