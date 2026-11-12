import { z } from 'zod';
import { assetIdSchema, isoDatetimeSchema, nonNegativeIntMsSchema } from './schemas.js';

export const SubtitleLanguageSchema = z.enum(['auto', 'km', 'en']);
export type SubtitleLanguage = z.infer<typeof SubtitleLanguageSchema>;

export const SubtitleTargetLanguageSchema = z.enum(['same', 'km', 'en']);
export type SubtitleTargetLanguage = z.infer<typeof SubtitleTargetLanguageSchema>;

export const WhisperModelSizeSchema = z.enum([
  'tiny',
  'base',
  'small',
  'medium',
  'large-v3-turbo',
  'large-v3',
]);
export type WhisperModelSize = z.infer<typeof WhisperModelSizeSchema>;

export const SubtitleTranslationProviderSchema = z.enum(['none', 'offline-nllb', 'gemini']);
export type SubtitleTranslationProvider = z.infer<typeof SubtitleTranslationProviderSchema>;

export const SubtitleDisplayModeSchema = z.enum(['source', 'translated', 'bilingual']);
export type SubtitleDisplayMode = z.infer<typeof SubtitleDisplayModeSchema>;

export const SubtitleCueSchema = z
  .object({
    id: z.string().trim().min(1),
    startMs: nonNegativeIntMsSchema,
    endMs: nonNegativeIntMsSchema,
    text: z.string().trim().min(1),
    translatedText: z.string().trim().min(1).optional(),
  })
  .superRefine((cue, ctx) => {
    if (cue.endMs <= cue.startMs) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['endMs'],
        message: 'Subtitle cue endMs must be strictly greater than startMs.',
      });
    }
  });
export type SubtitleCue = z.infer<typeof SubtitleCueSchema>;

export const AssetSubtitleSetSchema = z.object({
  assetId: assetIdSchema,
  detectedLanguage: z.string().trim().min(1),
  sourceLanguage: SubtitleLanguageSchema,
  targetLanguage: SubtitleTargetLanguageSchema,
  modelUsed: z.string().trim().min(1),
  translationProvider: SubtitleTranslationProviderSchema,
  generatedAtIso: isoDatetimeSchema,
  cues: z.array(SubtitleCueSchema),
});
export type AssetSubtitleSet = z.infer<typeof AssetSubtitleSetSchema>;

