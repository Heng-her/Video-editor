import { z } from 'zod';

export const VideoExportFormatSchema = z.enum(['mp4', 'mov', 'webm']);
export type VideoExportFormat = z.infer<typeof VideoExportFormatSchema>;

export const AudioExportFormatSchema = z.enum(['mp3', 'wav', 'aac', 'flac', 'm4a']);
export type AudioExportFormat = z.infer<typeof AudioExportFormatSchema>;

export const ExportContainerFormatSchema = z.union([
  VideoExportFormatSchema,
  AudioExportFormatSchema,
]);
export type ExportContainerFormat = z.infer<typeof ExportContainerFormatSchema>;

export const VideoEncoderChoiceSchema = z.enum([
  'libx264',
  'libx265',
  'h264_nvenc',
  'hevc_nvenc',
  'h264_videotoolbox',
  'h264_vaapi',
  'libvpx_vp9',
]);
export type VideoEncoderChoice = z.infer<typeof VideoEncoderChoiceSchema>;

export const ResolutionPresetSchema = z.enum([
  'source',
  '720p',
  '1080p',
  '1440p',
  '2160p',
  'custom',
]);
export type ResolutionPreset = z.infer<typeof ResolutionPresetSchema>;

export const ExportSettingsSchema = z
  .object({
    format: ExportContainerFormatSchema.default('mp4'),
    videoEncoder: VideoEncoderChoiceSchema.default('libx264'),
    allowHardwareFallback: z.boolean().default(true),
    resolutionPreset: ResolutionPresetSchema.default('source'),
    customWidth: z.number().int().positive().refine((v) => v % 2 === 0, 'Width must be even').optional(),
    customHeight: z.number().int().positive().refine((v) => v % 2 === 0, 'Height must be even').optional(),
    preserveSourceFps: z.boolean().default(true),
    targetFps: z.number().finite().positive().max(240).optional(),
    crf: z.number().int().min(0).max(51).default(18),
    audioBitrateKbps: z.number().int().min(64).max(512).default(192),
  })
  .superRefine((settings, ctx) => {
    if (settings.resolutionPreset === 'custom') {
      if (!settings.customWidth) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['customWidth'],
          message: 'customWidth is required when resolutionPreset is "custom".',
        });
      }
      if (!settings.customHeight) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['customHeight'],
          message: 'customHeight is required when resolutionPreset is "custom".',
        });
      }
    }

    if (!settings.preserveSourceFps && !settings.targetFps) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['targetFps'],
        message: 'targetFps is required when preserveSourceFps is false.',
      });
    }
  });
export type ExportSettings = z.infer<typeof ExportSettingsSchema>;

/** Returns canonical default export settings (libx264, match source resolution & FPS). */
export function createDefaultExportSettings(): ExportSettings {
  return ExportSettingsSchema.parse({});
}

