declare const BRAND_SYMBOL: unique symbol;

/** Nominal brand utility to prevent accidentally mixing distinct domain IDs. */
export type Brand<T, B extends string> = T & { readonly [BRAND_SYMBOL]: B };

export type ProjectId = Brand<string, 'ProjectId'>;
export type AssetId = Brand<string, 'AssetId'>;
export type TrackId = Brand<string, 'TrackId'>;
export type ClipId = Brand<string, 'ClipId'>;
export type JobId = Brand<string, 'JobId'>;

function createIdCaster<T extends Brand<string, string>>(label: string): (value: string) => T {
  return (value: string): T => {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      throw new RangeError(`${label} must be a non-empty string.`);
    }
    return trimmed as T;
  };
}

/** Validates and brands a ProjectId string. */
export const toProjectId = createIdCaster<ProjectId>('ProjectId');

/** Validates and brands an AssetId string. */
export const toAssetId = createIdCaster<AssetId>('AssetId');

/** Validates and brands a TrackId string. */
export const toTrackId = createIdCaster<TrackId>('TrackId');

/** Validates and brands a ClipId string. */
export const toClipId = createIdCaster<ClipId>('ClipId');

/** Validates and brands a JobId string. */
export const toJobId = createIdCaster<JobId>('JobId');

