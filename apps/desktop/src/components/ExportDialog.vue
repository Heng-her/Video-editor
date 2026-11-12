<script setup lang="ts">
import { evaluateExportResolution, isAudioExportFormat } from '@videoforge/media-engine';
import {
  AudioExportFormatSchema,
  VideoExportFormatSchema,
  createDefaultExportSettings,
  type AudioExportFormat,
  type ExportContainerFormat,
  type MediaAsset,
  type ResolutionPreset,
  type SubtitleDisplayMode,
  type VideoEncoderChoice,
  type VideoExportFormat,
} from '@videoforge/project-schema';
import { formatMsTimecode, type AssetId } from '@videoforge/shared';
import { computed, ref, watch } from 'vue';
import { formatBytes } from '../services/media-asset-factory.js';
import { useEditorWorkspaceStore } from '../stores/editor-workspace.js';

const AUDIO_FORMAT_LABELS: Readonly<Record<AudioExportFormat, { label: string; note: string; lossless: boolean }>> = {
  mp3: { label: 'MP3', note: 'Universal MPEG Audio', lossless: false },
  wav: { label: 'WAV', note: 'Uncompressed PCM 16-bit', lossless: true },
  aac: { label: 'AAC', note: 'ADTS Raw AAC Stream', lossless: false },
  flac: { label: 'FLAC', note: 'Lossless Compressed Audio', lossless: true },
  m4a: { label: 'M4A', note: 'MPEG-4 Audio Container', lossless: false },
};

const VIDEO_FORMAT_LABELS: Readonly<Record<VideoExportFormat, { label: string; note: string }>> = {
  mp4: { label: 'MP4', note: 'H.264 / H.265 · Wide Compatibility' },
  mov: { label: 'MOV', note: 'QuickTime Container' },
  webm: { label: 'WebM', note: 'VP9 Video + Opus Audio' },
};

const AUDIO_BITRATE_OPTIONS = [128, 192, 256, 320] as const;

const store = useEditorWorkspaceStore();

const defaults = createDefaultExportSettings();
const mode = ref<'video' | 'audio'>('video');
const selectedAssetId = ref<AssetId | null>(null);
const videoFormat = ref<VideoExportFormat>('mp4');
const audioFormat = ref<AudioExportFormat>('mp3');
const videoEncoder = ref<VideoEncoderChoice>(defaults.videoEncoder);
const allowHardwareFallback = ref(defaults.allowHardwareFallback);
const resolutionPreset = ref<ResolutionPreset>(defaults.resolutionPreset);
const customWidth = ref(1920);
const customHeight = ref(1080);
const preserveSourceFps = ref(defaults.preserveSourceFps);
const targetFps = ref(30);
const crf = ref(defaults.crf);
const audioBitrateKbps = ref<number>(defaults.audioBitrateKbps);
const burnSubtitles = ref(false);
const burnSubtitleMode = ref<SubtitleDisplayMode>('source');
const outputPath = ref('');
const localValidationError = ref<string | null>(null);

const readyAssets = computed<MediaAsset[]>(() =>
  (store.activeProject?.assets ?? []).filter((asset) => asset.status !== 'missing'),
);

const targetAsset = computed<MediaAsset | null>(() => {
  if (!selectedAssetId.value) return readyAssets.value[0] ?? null;
  return readyAssets.value.find((asset) => asset.id === selectedAssetId.value) ?? null;
});

const targetAssetSubtitles = computed(() =>
  targetAsset.value ? store.getAssetSubtitles(targetAsset.value.id) : null,
);

const hasTranslatedCues = computed<boolean>(() =>
  Boolean(targetAssetSubtitles.value?.cues.some((cue) => Boolean(cue.translatedText?.trim()))),
);

const canExportVideo = computed(() => Boolean(targetAsset.value && targetAsset.value.kind !== 'audio'));
const canExtractAudio = computed(() => Boolean(targetAsset.value?.audio));

const activeFormat = computed<ExportContainerFormat>(() =>
  mode.value === 'audio' ? audioFormat.value : videoFormat.value,
);

const isLosslessAudio = computed(
  () => mode.value === 'audio' && AUDIO_FORMAT_LABELS[audioFormat.value].lossless,
);

const resolutionEvaluation = computed(() => {
  if (mode.value !== 'video' || !targetAsset.value?.video) {
    return null;
  }
  const evenCustomW = customWidth.value % 2 === 0 ? customWidth.value : customWidth.value + 1;
  const evenCustomH = customHeight.value % 2 === 0 ? customHeight.value : customHeight.value + 1;
  return evaluateExportResolution({
    settings: {
      format: videoFormat.value,
      videoEncoder: videoFormat.value === 'webm' ? 'libvpx_vp9' : videoEncoder.value,
      allowHardwareFallback: allowHardwareFallback.value,
      resolutionPreset: resolutionPreset.value,
      ...(resolutionPreset.value === 'custom'
        ? { customWidth: Math.max(2, evenCustomW), customHeight: Math.max(2, evenCustomH) }
        : {}),
      preserveSourceFps: preserveSourceFps.value,
      ...(preserveSourceFps.value ? {} : { targetFps: Math.max(1, targetFps.value) }),
      crf: crf.value,
      audioBitrateKbps: audioBitrateKbps.value,
    },
    sourceWidth: targetAsset.value.video.width,
    sourceHeight: targetAsset.value.video.height,
  });
});

const availableEncoderChoices = computed<VideoEncoderChoice[]>(() => {
  if (videoFormat.value === 'webm') {
    return ['libvpx_vp9'];
  }
  const detected = new Set(store.capabilities?.availableVideoEncoders ?? ['libx264']);
  const candidates: VideoEncoderChoice[] = [
    'libx264',
    'libx265',
    'h264_nvenc',
    'hevc_nvenc',
    'h264_videotoolbox',
  ];
  return candidates.filter((choice) => choice === 'libx264' || detected.has(choice));
});

const progressPercent = computed(() => Math.round(store.exportProgress?.percent ?? 0));

const activeStageLabel = computed(() => {
  const stage = store.exportProgress?.stage;
  if (!stage) return 'Ready';
  return stage.charAt(0).toUpperCase() + stage.slice(1);
});

const formattedEta = computed(() => {
  const eta = store.exportProgress?.etaSeconds;
  if (eta === undefined || !Number.isFinite(eta) || eta < 0) return null;
  if (eta < 1) return '< 1s remaining';
  if (eta < 60) return `${Math.ceil(eta)}s remaining`;
  const mins = Math.floor(eta / 60);
  const secs = Math.ceil(eta % 60);
  return `${mins}m ${secs}s remaining`;
});

function replaceExtension(filePath: string, nextExt: ExportContainerFormat): string {
  const trimmed = filePath.trim();
  if (!trimmed) return '';
  const normalized = trimmed.replaceAll('\\', '/');
  const lastSlash = normalized.lastIndexOf('/');
  const lastDot = normalized.lastIndexOf('.');
  if (lastDot > lastSlash + 1) {
    return `${trimmed.slice(0, lastDot)}.${nextExt}`;
  }
  return `${trimmed}.${nextExt}`;
}

watch(
  () => store.isExportDialogOpen,
  (isOpen) => {
    if (!isOpen) return;
    localValidationError.value = null;
    selectedAssetId.value = store.exportTargetAssetId ?? readyAssets.value[0]?.id ?? null;
    mode.value = store.exportDialogMode;
    outputPath.value = '';
    const subs = selectedAssetId.value ? store.getAssetSubtitles(selectedAssetId.value) : null;
    const hasCues = Boolean(subs && subs.cues.length > 0);
    burnSubtitles.value = store.exportPreferBurnSubtitles && hasCues;
    burnSubtitleMode.value = subs?.cues.some((c) => Boolean(c.translatedText?.trim()))
      ? 'bilingual'
      : 'source';
    if (targetAsset.value?.video) {
      customWidth.value = targetAsset.value.video.width;
      customHeight.value = targetAsset.value.video.height;
      targetFps.value = Math.round(targetAsset.value.video.fps) || 30;
    }
  },
  { immediate: true },
);

watch(selectedAssetId, () => {
  localValidationError.value = null;
  if (targetAsset.value?.kind === 'audio' && mode.value === 'video') {
    mode.value = 'audio';
  } else if (targetAsset.value && !targetAsset.value.audio && mode.value === 'audio') {
    mode.value = 'video';
  }
  const subs = targetAsset.value ? store.getAssetSubtitles(targetAsset.value.id) : null;
  if (!subs || subs.cues.length === 0) {
    burnSubtitles.value = false;
  } else {
    burnSubtitleMode.value = subs.cues.some((c) => Boolean(c.translatedText?.trim()))
      ? 'bilingual'
      : 'source';
  }
  outputPath.value = '';
});

watch(activeFormat, (nextFormat) => {
  if (outputPath.value) {
    outputPath.value = replaceExtension(outputPath.value, nextFormat);
  }
});

function setMode(nextMode: 'video' | 'audio'): void {
  if (store.isExporting) return;
  localValidationError.value = null;
  mode.value = nextMode;
}

async function handleBrowseOutput(): Promise<void> {
  if (!targetAsset.value || store.isExporting) return;
  localValidationError.value = null;
  const picked = await store.pickExportDestination(
    targetAsset.value.id,
    activeFormat.value,
    mode.value,
  );
  if (!picked.ok) {
    localValidationError.value = picked.error.userMessage;
    return;
  }
  if (picked.value) {
    outputPath.value = picked.value;
  }
}

async function handleStartExport(): Promise<void> {
  if (!targetAsset.value || store.isExporting) return;
  localValidationError.value = null;

  if (mode.value === 'audio' && !canExtractAudio.value) {
    localValidationError.value = 'The selected media file has no audio stream to convert.';
    return;
  }
  if (mode.value === 'video' && !canExportVideo.value) {
    localValidationError.value = 'Audio-only files cannot be exported as a video container.';
    return;
  }

  let destination = outputPath.value.trim();
  if (!destination) {
    const picked = await store.pickExportDestination(
      targetAsset.value.id,
      activeFormat.value,
      mode.value,
    );
    if (!picked.ok) {
      localValidationError.value = picked.error.userMessage;
      return;
    }
    if (!picked.value) {
      return;
    }
    destination = picked.value;
    outputPath.value = destination;
  }

  const normalizedCustomW =
    customWidth.value % 2 === 0 ? customWidth.value : customWidth.value + 1;
  const normalizedCustomH =
    customHeight.value % 2 === 0 ? customHeight.value : customHeight.value + 1;

  const isAudio = isAudioExportFormat(activeFormat.value);
  const subsForExport =
    !isAudio && burnSubtitles.value && targetAssetSubtitles.value?.cues.length
      ? {
          subtitleCues: targetAssetSubtitles.value.cues,
          subtitleDisplayMode: burnSubtitleMode.value,
        }
      : {};

  await store.exportMediaAsset({
    assetId: targetAsset.value.id,
    outputPath: destination,
    ...subsForExport,
    settings: {
      format: activeFormat.value,
      videoEncoder:
        !isAudio && videoFormat.value === 'webm' ? 'libvpx_vp9' : videoEncoder.value,
      allowHardwareFallback: allowHardwareFallback.value,
      resolutionPreset: resolutionPreset.value,
      ...(resolutionPreset.value === 'custom'
        ? {
            customWidth: Math.max(2, normalizedCustomW),
            customHeight: Math.max(2, normalizedCustomH),
          }
        : {}),
      preserveSourceFps: preserveSourceFps.value,
      ...(preserveSourceFps.value ? {} : { targetFps: Math.max(1, targetFps.value) }),
      crf: crf.value,
      audioBitrateKbps: audioBitrateKbps.value,
    },
  });
}
</script>

<template>
  <div
    v-if="store.isExportDialogOpen"
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
    @click.self="!store.isExporting && store.closeExportDialog()"
  >
    <div class="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-zinc-700 bg-zinc-900 shadow-2xl">
      <div class="flex items-center justify-between border-b border-zinc-800 px-5 py-3.5">
        <div>
          <h2 class="text-sm font-semibold text-zinc-100">Export &amp; Convert Media</h2>
          <p class="text-xs text-zinc-400">
            Non-destructive local FFmpeg export · Original source files are never modified
          </p>
        </div>
        <button
          type="button"
          class="rounded px-2 py-1 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-40"
          :disabled="store.isExporting"
          @click="store.closeExportDialog()"
        >
          Close
        </button>
      </div>

      <div class="flex-1 space-y-4 overflow-y-auto p-5 text-xs">
        <div
          v-if="readyAssets.length === 0"
          class="rounded-lg border border-zinc-800 bg-zinc-950/60 p-6 text-center text-zinc-400"
        >
          Import a video or audio clip into the Media Library first before exporting or converting.
        </div>

        <template v-else>
          <!-- Source Selection -->
          <div class="space-y-1.5">
            <label class="block text-[11px] font-medium uppercase tracking-wide text-zinc-400">
              Source Media Clip
            </label>
            <select
              v-model="selectedAssetId"
              :disabled="store.isExporting"
              class="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 focus:border-indigo-500 focus:outline-none disabled:opacity-60"
            >
              <option v-for="asset in readyAssets" :key="asset.id" :value="asset.id">
                {{ asset.name }} ({{ asset.kind }}
                <template v-if="asset.video"> · {{ asset.video.width }}×{{ asset.video.height }}</template>
                <template v-if="asset.audio"> · {{ asset.audio.sampleRate }} Hz {{ asset.audio.channels }}ch</template>
                <template v-if="asset.durationMs > 0"> · {{ formatMsTimecode(asset.durationMs).slice(0, 8) }}</template>
                )
              </option>
            </select>
          </div>

          <!-- Mode Tabs -->
          <div class="grid grid-cols-2 gap-2 rounded-lg border border-zinc-800 bg-zinc-950 p-1">
            <button
              type="button"
              class="rounded-md px-3 py-2 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40"
              :class="
                mode === 'audio'
                  ? 'bg-emerald-600 text-white shadow'
                  : 'text-zinc-300 hover:bg-zinc-900'
              "
              :disabled="!canExtractAudio || store.isExporting"
              @click="setMode('audio')"
            >
              Convert / Extract Audio
            </button>
            <button
              type="button"
              class="rounded-md px-3 py-2 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40"
              :class="
                mode === 'video'
                  ? 'bg-indigo-600 text-white shadow'
                  : 'text-zinc-300 hover:bg-zinc-900'
              "
              :disabled="!canExportVideo || store.isExporting"
              @click="setMode('video')"
            >
              Export Video
            </button>
          </div>

          <div
            v-if="targetAsset && !canExtractAudio && mode === 'video'"
            class="rounded-md border border-amber-700/50 bg-amber-950/30 px-3 py-2 text-[11px] text-amber-200"
          >
            Note: "{{ targetAsset.name }}" has no audio track, so audio extraction is unavailable for this clip.
          </div>

          <!-- Audio Conversion Settings -->
          <div v-if="mode === 'audio'" class="space-y-3 rounded-lg border border-zinc-800 bg-zinc-950/50 p-4">
            <div>
              <span class="block text-[11px] font-medium uppercase tracking-wide text-zinc-400">
                Output Audio Format
              </span>
              <div class="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-5">
                <button
                  v-for="fmt in AudioExportFormatSchema.options"
                  :key="fmt"
                  type="button"
                  :disabled="store.isExporting"
                  class="rounded-lg border p-2 text-left transition"
                  :class="
                    audioFormat === fmt
                      ? 'border-emerald-500 bg-emerald-950/50 text-emerald-100'
                      : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700'
                  "
                  @click="audioFormat = fmt"
                >
                  <div class="text-xs font-semibold">{{ AUDIO_FORMAT_LABELS[fmt].label }}</div>
                  <div class="mt-0.5 text-[10px] text-zinc-400">{{ AUDIO_FORMAT_LABELS[fmt].note }}</div>
                </button>
              </div>
            </div>

            <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div v-if="!isLosslessAudio">
                <label class="block text-[11px] font-medium text-zinc-400">Audio Bitrate</label>
                <select
                  v-model.number="audioBitrateKbps"
                  :disabled="store.isExporting"
                  class="mt-1 w-full rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100"
                >
                  <option v-for="kbps in AUDIO_BITRATE_OPTIONS" :key="kbps" :value="kbps">
                    {{ kbps }} kbps
                  </option>
                </select>
              </div>
              <div v-else class="rounded border border-zinc-800 bg-zinc-900/70 px-3 py-2 text-[11px] text-zinc-300">
                Lossless mode: preserves original audio fidelity and sample rate.
              </div>

              <div
                v-if="targetAsset?.audio"
                class="rounded border border-zinc-800 bg-zinc-900/70 px-3 py-2 text-[11px] text-zinc-400"
              >
                Source Audio:
                <span class="font-medium text-zinc-200">
                  {{ targetAsset.audio.codec }} · {{ targetAsset.audio.sampleRate }} Hz ·
                  {{ targetAsset.audio.channels }}ch
                </span>
              </div>
            </div>
          </div>

          <!-- Video Export Settings -->
          <div v-else class="space-y-3 rounded-lg border border-zinc-800 bg-zinc-950/50 p-4">
            <div>
              <span class="block text-[11px] font-medium uppercase tracking-wide text-zinc-400">
                Video Container
              </span>
              <div class="mt-2 grid grid-cols-3 gap-2">
                <button
                  v-for="fmt in VideoExportFormatSchema.options"
                  :key="fmt"
                  type="button"
                  :disabled="store.isExporting"
                  class="rounded-lg border p-2 text-left transition"
                  :class="
                    videoFormat === fmt
                      ? 'border-indigo-500 bg-indigo-950/50 text-indigo-100'
                      : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700'
                  "
                  @click="videoFormat = fmt"
                >
                  <div class="text-xs font-semibold">{{ VIDEO_FORMAT_LABELS[fmt].label }}</div>
                  <div class="mt-0.5 text-[10px] text-zinc-400">{{ VIDEO_FORMAT_LABELS[fmt].note }}</div>
                </button>
              </div>
            </div>

            <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label class="block text-[11px] font-medium text-zinc-400">Resolution</label>
                <select
                  v-model="resolutionPreset"
                  :disabled="store.isExporting"
                  class="mt-1 w-full rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100"
                >
                  <option value="source">Match Source (Recommended)</option>
                  <option value="720p">720p HD</option>
                  <option value="1080p">1080p Full HD</option>
                  <option value="1440p">1440p QHD</option>
                  <option value="2160p">2160p 4K UHD</option>
                  <option value="custom">Custom (Even Pixels)</option>
                </select>
              </div>

              <div>
                <label class="block text-[11px] font-medium text-zinc-400">Video Encoder</label>
                <select
                  v-model="videoEncoder"
                  :disabled="store.isExporting || videoFormat === 'webm'"
                  class="mt-1 w-full rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 disabled:opacity-60"
                >
                  <option v-for="enc in availableEncoderChoices" :key="enc" :value="enc">
                    {{ enc }}
                  </option>
                </select>
              </div>
            </div>

            <div v-if="resolutionPreset === 'custom'" class="grid grid-cols-2 gap-3">
              <div>
                <label class="block text-[11px] text-zinc-400">Width (px)</label>
                <input
                  v-model.number="customWidth"
                  type="number"
                  min="2"
                  step="2"
                  :disabled="store.isExporting"
                  class="mt-1 w-full rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100"
                />
              </div>
              <div>
                <label class="block text-[11px] text-zinc-400">Height (px)</label>
                <input
                  v-model.number="customHeight"
                  type="number"
                  min="2"
                  step="2"
                  :disabled="store.isExporting"
                  class="mt-1 w-full rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100"
                />
              </div>
            </div>

            <div
              v-if="resolutionEvaluation?.isUpscaled"
              class="rounded border border-amber-700/60 bg-amber-950/40 px-3 py-2 text-[11px] text-amber-200"
            >
              Warning: {{ resolutionEvaluation.warning }}
            </div>

            <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label class="flex items-center justify-between text-[11px] font-medium text-zinc-400">
                  <span>Quality (CRF {{ crf }})</span>
                  <span class="text-[10px] text-zinc-500">Lower = Higher Quality</span>
                </label>
                <input
                  v-model.number="crf"
                  type="range"
                  min="12"
                  max="32"
                  :disabled="store.isExporting"
                  class="mt-1.5 w-full accent-indigo-500"
                />
              </div>

              <div class="space-y-1.5">
                <label class="flex items-center gap-2 text-[11px] text-zinc-300">
                  <input
                    v-model="preserveSourceFps"
                    type="checkbox"
                    :disabled="store.isExporting"
                    class="rounded border-zinc-600 bg-zinc-900"
                  />
                  Preserve source frame rate
                </label>
                <input
                  v-if="!preserveSourceFps"
                  v-model.number="targetFps"
                  type="number"
                  min="1"
                  max="240"
                  :disabled="store.isExporting"
                  class="w-full rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-100"
                />
                <label class="flex items-center gap-2 text-[11px] text-zinc-300">
                  <input
                    v-model="allowHardwareFallback"
                    type="checkbox"
                    :disabled="store.isExporting"
                    class="rounded border-zinc-600 bg-zinc-900"
                  />
                  Allow CPU fallback (libx264)
                </label>
              </div>
            </div>

            <!-- Burn-in Subtitles Option -->
            <div class="rounded-md border border-zinc-800 bg-zinc-900/70 p-3">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <label class="flex items-center gap-2 text-xs font-medium text-zinc-200">
                  <input
                    v-model="burnSubtitles"
                    type="checkbox"
                    :disabled="store.isExporting || !targetAssetSubtitles || targetAssetSubtitles.cues.length === 0"
                    class="rounded border-zinc-600 bg-zinc-900"
                  />
                  Burn Subtitles into Video (Noto Sans Khmer + libass)
                </label>
                <span v-if="targetAssetSubtitles?.cues.length" class="text-[11px] text-sky-300">
                  {{ targetAssetSubtitles.cues.length }} cue(s) ready
                </span>
                <button
                  v-else-if="targetAsset?.audio"
                  type="button"
                  class="text-[11px] font-medium text-sky-400 hover:underline"
                  @click="
                    store.closeExportDialog();
                    targetAsset && store.openSubtitleDialog(targetAsset.id);
                  "
                >
                  Generate subtitles first →
                </button>
              </div>

              <div
                v-if="burnSubtitles && targetAssetSubtitles?.cues.length"
                class="mt-2 flex flex-wrap items-center gap-2 pl-5 text-[11px]"
              >
                <span class="text-zinc-400">Subtitle Language Mode:</span>
                <select
                  v-model="burnSubtitleMode"
                  :disabled="store.isExporting"
                  class="rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-xs text-zinc-100"
                >
                  <option value="source">
                    Source ({{ targetAssetSubtitles.detectedLanguage.toUpperCase() }})
                  </option>
                  <option v-if="hasTranslatedCues" value="translated">Translated Only</option>
                  <option v-if="hasTranslatedCues" value="bilingual">
                    Bilingual (Source + Translated)
                  </option>
                </select>
              </div>
            </div>
          </div>

          <!-- Output Location -->
          <div class="space-y-1.5">
            <label class="block text-[11px] font-medium uppercase tracking-wide text-zinc-400">
              Output Location (.{{ activeFormat }})
            </label>
            <div class="flex gap-2">
              <input
                v-model="outputPath"
                type="text"
                readonly
                placeholder="Click Browse or Convert to choose destination file..."
                class="min-w-0 flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1.5 font-mono text-[11px] text-zinc-300"
              />
              <button
                type="button"
                :disabled="store.isExporting"
                class="rounded-md border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-zinc-500 hover:bg-zinc-700 disabled:opacity-50"
                @click="handleBrowseOutput"
              >
                Browse...
              </button>
            </div>
          </div>

          <!-- Progress & Diagnostics -->
          <div
            v-if="store.exportProgress"
            class="space-y-2 rounded-lg border border-zinc-800 bg-zinc-950 p-3.5"
          >
            <div class="flex items-center justify-between text-xs">
              <span class="font-medium text-zinc-200">
                Stage: {{ activeStageLabel }}
                <span v-if="store.exportProgress.message" class="ml-1.5 font-normal text-zinc-400">
                  — {{ store.exportProgress.message }}
                </span>
              </span>
              <span class="font-mono font-semibold text-indigo-300">{{ progressPercent }}%</span>
            </div>

            <div class="h-2 w-full overflow-hidden rounded-full bg-zinc-800">
              <div
                class="h-full transition-all"
                :class="mode === 'audio' ? 'bg-emerald-500' : 'bg-indigo-500'"
                :style="{ width: `${progressPercent}%` }"
              />
            </div>

            <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
              <span>
                Format: {{ activeFormat.toUpperCase() }}
                <template v-if="mode === 'video' && resolutionEvaluation">
                  · {{ resolutionEvaluation.targetWidth }}×{{ resolutionEvaluation.targetHeight }}
                </template>
              </span>
              <span class="flex items-center gap-3 font-mono">
                <span v-if="store.exportProgress.speed">
                  {{ store.exportProgress.speed.toFixed(2) }}x
                </span>
                <span v-if="formattedEta">{{ formattedEta }}</span>
                <span v-if="store.exportProgress.outputBytes">
                  {{ formatBytes(store.exportProgress.outputBytes) }}
                </span>
              </span>
            </div>
          </div>

          <!-- Verification Result Banner -->
          <div
            v-if="store.lastExportResult"
            class="space-y-1.5 rounded-lg border border-emerald-700/60 bg-emerald-950/40 p-3.5 text-emerald-100"
          >
            <div class="flex items-center justify-between">
              <span class="text-xs font-semibold text-emerald-300">
                ✓ Output Verified via FFprobe
              </span>
              <span class="font-mono text-[11px] text-emerald-200">
                {{ formatBytes(store.lastExportResult.fileSizeBytes) }} ·
                {{ formatMsTimecode(store.lastExportResult.durationMs).slice(0, 8) }} ·
                {{ store.lastExportResult.encoderUsed }}
              </span>
            </div>
            <p class="break-all font-mono text-[11px] text-emerald-200/90">
              {{ store.lastExportResult.outputPath }}
            </p>
            <p v-if="store.lastExportResult.usedHardwareFallback" class="text-[11px] text-amber-300">
              CPU libx264 fallback was used automatically because hardware acceleration was unavailable.
            </p>
          </div>

          <!-- Error Banner -->
          <div
            v-if="localValidationError || store.exportError"
            class="rounded-lg border border-rose-700/70 bg-rose-950/50 p-3 text-rose-200"
          >
            <p class="font-semibold text-rose-300">
              {{
                localValidationError ??
                  store.exportError?.userMessage ??
                  'Export failed while running FFmpeg.'
              }}
            </p>
            <p
              v-if="store.exportError?.message"
              class="mt-1 break-all font-mono text-[11px] text-rose-300/80"
            >
              {{ store.exportError.message }}
            </p>
          </div>
        </template>
      </div>

      <div class="flex items-center justify-end gap-2 border-t border-zinc-800 bg-zinc-900/90 px-5 py-3">
        <button
          v-if="store.isExporting"
          type="button"
          class="rounded-md border border-rose-600 bg-rose-950/60 px-4 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-900"
          @click="store.cancelActiveExport()"
        >
          Cancel Export
        </button>
        <button
          v-else
          type="button"
          class="rounded-md border border-zinc-700 px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800"
          @click="store.closeExportDialog()"
        >
          Close
        </button>

        <button
          v-if="readyAssets.length > 0 && !store.isExporting"
          type="button"
          class="rounded-md px-4 py-1.5 text-xs font-semibold text-white transition disabled:opacity-50"
          :class="
            mode === 'audio'
              ? 'bg-emerald-600 hover:bg-emerald-500'
              : 'bg-indigo-600 hover:bg-indigo-500'
          "
          :disabled="(mode === 'audio' && !canExtractAudio) || (mode === 'video' && !canExportVideo)"
          @click="handleStartExport"
        >
          {{
            mode === 'audio'
              ? `Convert to ${audioFormat.toUpperCase()}`
              : `Export ${videoFormat.toUpperCase()}`
          }}
        </button>
      </div>
    </div>
  </div>
</template>
