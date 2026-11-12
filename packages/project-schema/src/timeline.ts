import { rangesOverlapMs } from '@videoforge/shared';
import { z } from 'zod';
import {
  assetIdSchema,
  clipIdSchema,
  nonNegativeIntMsSchema,
  positiveIntMsSchema,
  trackIdSchema,
} from './schemas.js';

export const TrackKindSchema = z.enum(['video', 'audio', 'text']);
export type TrackKind = z.infer<typeof TrackKindSchema>;

export const ClipKindSchema = z.enum(['video', 'audio', 'image', 'text']);
export type ClipKind = z.infer<typeof ClipKindSchema>;

export const ClipCropSchema = z.object({
  x: z.number().int().nonnegative(),
  y: z.number().int().nonnegative(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});
export type ClipCrop = z.infer<typeof ClipCropSchema>;

const ALLOWED_CLIPS_BY_TRACK: Readonly<Record<TrackKind, ReadonlySet<ClipKind>>> = {
  video: new Set(['video', 'image']),
  audio: new Set(['audio']),
  text: new Set(['text']),
};

export const TimelineClipSchema = z
  .object({
    id: clipIdSchema,
    trackId: trackIdSchema,
    assetId: assetIdSchema.optional(),
    kind: ClipKindSchema,
    name: z.string().trim().min(1),
    timelineStartMs: nonNegativeIntMsSchema,
    durationMs: positiveIntMsSchema,
    sourceInMs: nonNegativeIntMsSchema,
    sourceOutMs: nonNegativeIntMsSchema,
    speed: z.number().finite().positive().max(16).default(1),
    volume: z.number().finite().min(0).max(4).default(1),
    muted: z.boolean().default(false),
    crop: ClipCropSchema.optional(),
    textContent: z.string().optional(),
  })
  .superRefine((clip, ctx) => {
    if (clip.kind !== 'text' && !clip.assetId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['assetId'],
        message: `Clip of kind "${clip.kind}" must reference an assetId.`,
      });
    }

    if (clip.kind === 'video' || clip.kind === 'audio') {
      if (clip.sourceOutMs <= clip.sourceInMs) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['sourceOutMs'],
          message: 'sourceOutMs must be strictly greater than sourceInMs for time-based media clips.',
        });
      }
    } else if (clip.sourceOutMs < clip.sourceInMs) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['sourceOutMs'],
        message: 'sourceOutMs must be greater than or equal to sourceInMs.',
      });
    }
  });
export type TimelineClip = z.infer<typeof TimelineClipSchema>;

export const TimelineTrackSchema = z
  .object({
    id: trackIdSchema,
    kind: TrackKindSchema,
    name: z.string().trim().min(1),
    order: z.number().int().nonnegative(),
    visible: z.boolean().default(true),
    locked: z.boolean().default(false),
    muted: z.boolean().default(false),
    volume: z.number().finite().min(0).max(4).default(1),
    clips: z.array(TimelineClipSchema),
  })
  .superRefine((track, ctx) => {
    const allowedKinds = ALLOWED_CLIPS_BY_TRACK[track.kind];
    const sorted = track.clips
      .map((clip, index) => ({ clip, index }))
      .sort((a, b) => a.clip.timelineStartMs - b.clip.timelineStartMs);

    for (let i = 0; i < sorted.length; i++) {
      const current = sorted[i];
      if (!current) continue;

      if (current.clip.trackId !== track.id) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['clips', current.index, 'trackId'],
          message: `Clip trackId "${current.clip.trackId}" does not match parent track "${track.id}".`,
        });
      }

      if (!allowedKinds.has(current.clip.kind)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['clips', current.index, 'kind'],
          message: `Clip kind "${current.clip.kind}" is not compatible with "${track.kind}" track.`,
        });
      }

      const next = sorted[i + 1];
      if (next) {
        const currentEnd = current.clip.timelineStartMs + current.clip.durationMs;
        const nextEnd = next.clip.timelineStartMs + next.clip.durationMs;
        if (rangesOverlapMs(current.clip.timelineStartMs, currentEnd, next.clip.timelineStartMs, nextEnd)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['clips', next.index, 'timelineStartMs'],
            message: `Clip "${next.clip.id}" overlaps clip "${current.clip.id}" on track "${track.id}".`,
          });
        }
      }
    }
  });
export type TimelineTrack = z.infer<typeof TimelineTrackSchema>;

export const TimelineSchema = z
  .object({
    frameRateNum: z.number().int().positive(),
    frameRateDen: z.number().int().positive(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    tracks: z.array(TimelineTrackSchema),
  })
  .superRefine((timeline, ctx) => {
    const seenTrackIds = new Set<string>();
    const seenClipIds = new Set<string>();

    timeline.tracks.forEach((track, trackIndex) => {
      if (seenTrackIds.has(track.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['tracks', trackIndex, 'id'],
          message: `Duplicate track ID "${track.id}".`,
        });
      }
      seenTrackIds.add(track.id);

      track.clips.forEach((clip, clipIndex) => {
        if (seenClipIds.has(clip.id)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['tracks', trackIndex, 'clips', clipIndex, 'id'],
            message: `Duplicate clip ID "${clip.id}".`,
          });
        }
        seenClipIds.add(clip.id);
      });
    });
  });
export type Timeline = z.infer<typeof TimelineSchema>;

