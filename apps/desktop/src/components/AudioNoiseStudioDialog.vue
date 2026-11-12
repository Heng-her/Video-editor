<script setup lang="ts">
import type { AudioDenoiseOptions, NoiseReductionEngine } from '@videoforge/media-engine';
import type { MediaAsset } from '@videoforge/project-schema';
import { formatMsTimecode, type AssetId } from '@videoforge/shared';
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { formatBytes } from '../services/media-asset-factory.js';
import { useEditorWorkspaceStore } from '../stores/editor-workspace.js';

interface EngineOptionMeta {
  readonly id: NoiseReductionEngine;
  readonly name: string;
  readonly tag: string;
  readonly description: string;
}

const ENGINE_OPTIONS: ReadonlyArray<EngineOptionMeta> = [
  {
    id: 'rnnoise',
    name: 'RNNoise AI',
    tag: 'Fast · Bundled',
    description: 'Low-latency recurrent neural speech denoiser built into FFmpeg.',
  },
  {
    id: 'deepfilternet',
    name: 'DeepFilterNet3 AI',
    tag: 'Deep Clean',
    description: 'ONNX neural enhancement for strong room echo, fan, and traffic noise.',
  },
  {
    id: 'ffmpeg-fft',
    name: 'FFmpeg FFT',
    tag: 'Classic',
    description: 'Adaptive spectral filter ideal for steady hum, buzz, or aircon hiss.',
  },
];

interface ExportFormatChoice {
  readonly ext: string;
  readonly label: string;
  readonly isVideo: boolean;
}

const EXPORT_FORMATS: ReadonlyArray<ExportFormatChoice> = [
  { ext: 'mp4', label: 'Clean Video (MP4 · Stream Copy)', isVideo: true },
  { ext: 'mov', label: 'Clean Video (MOV · Stream Copy)', isVideo: true },
  { ext: 'mkv', label: 'Clean Video (MKV · Stream Copy)', isVideo: true },
  { ext: 'webm', label: 'Clean Video (WebM)', isVideo: true },
  { ext: 'wav', label: 'Clean Audio (WAV Lossless)', isVideo: false },
  { ext: 'mp3', label: 'Clean Audio (MP3 192 kbps)', isVideo: false },
  { ext: 'flac', label: 'Clean Audio (FLAC Lossless)', isVideo: false },
  { ext: 'm4a', label: 'Clean Audio (M4A AAC)', isVideo: false },
  { ext: 'aac', label: 'Clean Audio (AAC)', isVideo: false },
  { ext: 'ogg', label: 'Clean Audio (OGG Vorbis)', isVideo: false },
];

const store = useEditorWorkspaceStore();

const selectedAssetId = ref<AssetId | null>(null);
const engine = ref<NoiseReductionEngine>('rnnoise');
const strengthPercent = ref(75);
const reduceWindNoise = ref(true);
const normalizeVolume = ref(false);
const gainDb = ref(0);
const preserveSampleRate = ref(true);
const exportExt = ref('mp4');
const abMode = ref<'original' | 'cleaned'>('cleaned');

const isPlayingAb = ref(false);
const currentAbSec = ref(0);
const durationAbSec = ref(0);

const originalAudioEl = ref<HTMLAudioElement | null>(null);
const cleanedAudioEl = ref<HTMLAudioElement | null>(null);

const audioCapableAssets = computed<MediaAsset[]>(() =>
  (store.activeProject?.assets ?? []).filter(
    (asset) => asset.status !== 'missing' && Boolean(asset.audio),
  ),
);

const targetAsset = computed<MediaAsset | null>(() => {
  if (!selectedAssetId.value) return audioCapableAssets.value[0] ?? null;
  return audioCapableAssets.value.find((asset) => asset.id === selectedAssetId.value) ?? null;
});

const availableFormats = computed<ReadonlyArray<ExportFormatChoice>>(() => {
  const isVideoAsset = Boolean(targetAsset.value && targetAsset.value.kind !== 'audio');
  return isVideoAsset ? EXPORT_FORMATS : EXPORT_FORMATS.filter((item) => !item.isVideo);
});

const cleanedPreview = computed(() => {
  if (!targetAsset.value) return null;
  return store.getCleanedPreview(targetAsset.value.id);
});

const originalAudioUrl = computed<string | null>(() => {
  if (!targetAsset.value) return null;
  return store.resolveAssetUrl(targetAsset.value.originalPath);
});

const cleanedAudioUrl = computed<string | null>(() => {
  if (!targetAsset.value || !cleanedPreview.value) return null;
  const baseUrl = store.resolveAssetUrl(cleanedPreview.value.outputPath);
  const version = store.cleanedPreviewVersionByAsset[targetAsset.value.id] ?? 1;
  return `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}v=${version}`;
});

const denoiseOptions = computed<AudioDenoiseOptions>(() => ({
  engine: engine.value,
  strengthPercent: strengthPercent.value,
  reduceWindNoise: reduceWindNoise.value,
  normalizeVolume: normalizeVolume.value,
  gainDb: gainDb.value,
  preserveSampleRate: preserveSampleRate.value,
}));

const progressPercent = computed(() => Math.round(store.audioDenoiseProgress?.percent ?? 0));

const activeStageLabel = computed(() => {
  const stage = store.audioDenoiseProgress?.stage;
  if (!stage) return 'Ready';
  return stage.charAt(0).toUpperCase() + stage.slice(1);
});

function isEngineAvailable(id: NoiseReductionEngine): boolean {
  if (id === 'rnnoise') {
    return store.isFfmpegReady && store.isRnnoiseReady;
  }
  if (id === 'deepfilternet') {
    return store.isFfmpegReady && store.isDeepFilterNetReady;
  }
  return store.isFfmpegReady;
}

function stopAbPlayback(): void {
  isPlayingAb.value = false;
  originalAudioEl.value?.pause();
  cleanedAudioEl.value?.pause();
}

function syncAudioMutes(): void {
  const playClean = abMode.value === 'cleaned' && Boolean(cleanedAudioUrl.value);
  if (originalAudioEl.value) {
    originalAudioEl.value.muted = playClean;
  }
  if (cleanedAudioEl.value) {
    cleanedAudioEl.value.muted = !playClean;
  }
}

function setAbMode(nextMode: 'original' | 'cleaned'): void {
  abMode.value = nextMode;
  syncAudioMutes();
}

async function toggleAbPlayback(): Promise<void> {
  const orig = originalAudioEl.value;
  const clean = cleanedAudioEl.value;
  if (!orig || !clean) return;

  if (isPlayingAb.value) {
    stopAbPlayback();
    return;
  }

  try {
    clean.currentTime = orig.currentTime;
  } catch {
    // Some browsers throw before metadata loads; harmless during startup.
  }

  syncAudioMutes();
  isPlayingAb.value = true;
  await Promise.all([
    orig.play().catch(() => undefined),
    clean.play().catch(() => undefined),
  ]);
}

function seekAbPosition(event: Event): void {
  const target = event.target as HTMLInputElement;
  const sec = Number(target.value);
  if (!Number.isFinite(sec)) return;
  currentAbSec.value = sec;
  try {
    if (originalAudioEl.value) originalAudioEl.value.currentTime = sec;
    if (cleanedAudioEl.value) cleanedAudioEl.value.currentTime = sec;
  } catch {
    // Ignore seek before metadata ready.
  }
}

function handleAbTimeUpdate(): void {
  const orig = originalAudioEl.value;
  if (!orig) return;
  currentAbSec.value = orig.currentTime || 0;
  if (Number.isFinite(orig.duration) && orig.duration > 0) {
    durationAbSec.value = orig.duration;
  }
}

function handleAbEnded(): void {
  stopAbPlayback();
}

async function handleGeneratePreview(): Promise<void> {
  if (!targetAsset.value) return;
  stopAbPlayback();
  const res = await store.generateCleanedAudioPreview({
    assetId: targetAsset.value.id,
    options: denoiseOptions.value,
  });
  if (res.ok) {
    abMode.value = 'cleaned';
    await nextTick();
    syncAudioMutes();
  }
}

async function handleSaveCleanCopy(): Promise<void> {
  if (!targetAsset.value) return;
  stopAbPlayback();
  const formatMeta =
    availableFormats.value.find((item) => item.ext === exportExt.value) ??
    availableFormats.value[0];
  if (!formatMeta) return;

  const picked = await store.pickDenoisedDestination({
    assetId: targetAsset.value.id,
    extension: formatMeta.ext,
    filterLabel: formatMeta.label,
  });
  if (!picked.ok || !picked.value) {
    return;
  }

  await store.exportCleanMediaCopy({
    assetId: targetAsset.value.id,
    outputPath: picked.value,
    options: denoiseOptions.value,
  });
}

watch(
  () => store.isAudioStudioOpen,
  (isOpen) => {
    if (!isOpen) {
      stopAbPlayback();
      return;
    }
    selectedAssetId.value =
      store.audioStudioAssetId ?? audioCapableAssets.value[0]?.id ?? null;

    if (!isEngineAvailable(engine.value)) {
      if (isEngineAvailable('rnnoise')) engine.value = 'rnnoise';
      else if (isEngineAvailable('ffmpeg-fft')) engine.value = 'ffmpeg-fft';
      else if (isEngineAvailable('deepfilternet')) engine.value = 'deepfilternet';
    }
  },
);

watch(
  targetAsset,
  (asset) => {
    stopAbPlayback();
    currentAbSec.value = 0;
    durationAbSec.value = asset ? asset.durationMs / 1000 : 0;
    const isVideoAsset = Boolean(asset && asset.kind !== 'audio');
    if (isVideoAsset) {
      if (!availableFormats.value.some((f) => f.ext === exportExt.value)) {
        exportExt.value = 'mp4';
      }
    } else if (!availableFormats.value.some((f) => f.ext === exportExt.value)) {
      exportExt.value = 'wav';
    }
  },
  { immediate: true },
);

watch(abMode, syncAudioMutes);

onBeforeUnmount(() => {
  stopAbPlayback();
});
</script>

<template>
  <div
    v-if="store.isAudioStudioOpen"
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
    role="dialog"
    aria-modal="true"
    aria-label="Audio Noise Reduction Studio"
  >
    <div class="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900 shadow-2xl">
      <div class="flex items-center justify-between border-b border-zinc-800 px-5 py-3.5">
        <div>
          <h2 class="text-sm font-semibold text-zinc-100">
            Audio Noise Reduction Studio (លុបសំឡេងរំខាន)
          </h2>
          <p class="mt-0.5 text-xs text-zinc-400">
            Clean background hiss, fan, wind, or traffic noise without altering original media. Compare A/B live before exporting.
          </p>
        </div>
        <button
          type="button"
          class="rounded-md px-2 py-1 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          @click="store.closeAudioStudio()"
        >
          Close
        </button>
      </div>

      <div class="grid flex-1 gap-4 overflow-y-auto p-5 md:grid-cols-12">
        <!-- Left column: Source, Engine, and DSP controls -->
        <div class="space-y-4 md:col-span-6">
          <div>
            <label class="block text-[11px] font-medium text-zinc-400">Target Video or Audio Clip</label>
            <select
              v-model="selectedAssetId"
              class="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-teal-500 focus:outline-none"
              :disabled="store.isCleaningAudio"
            >
              <option v-if="audioCapableAssets.length === 0" :value="null">
                No audio-capable clip imported
              </option>
              <option v-for="asset in audioCapableAssets" :key="asset.id" :value="asset.id">
                {{ asset.name }} ({{ asset.audio?.sampleRate ?? 48000 }}Hz · {{ asset.audio?.channels ?? 2 }}ch)
              </option>
            </select>
          </div>

          <div>
            <p class="text-[11px] font-medium text-zinc-400">Noise Reduction Engine</p>
            <div class="mt-1.5 space-y-1.5">
              <button
                v-for="item in ENGINE_OPTIONS"
                :key="item.id"
                type="button"
                class="flex w-full items-start justify-between rounded-lg border px-3 py-2 text-left transition disabled:cursor-not-allowed disabled:opacity-45"
                :class="
                  engine === item.id
                    ? 'border-teal-500 bg-teal-950/35 text-teal-100'
                    : 'border-zinc-800 bg-zinc-950/70 text-zinc-300 hover:border-zinc-700'
                "
                :disabled="store.isCleaningAudio || !isEngineAvailable(item.id)"
                @click="engine = item.id"
              >
                <div class="pr-2">
                  <div class="flex items-center gap-2 text-xs font-semibold">
                    <span>{{ item.name }}</span>
                    <span class="rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 text-[10px] font-normal text-zinc-300">
                      {{ item.tag }}
                    </span>
                  </div>
                  <p class="mt-0.5 text-[11px] text-zinc-400">{{ item.description }}</p>
                </div>
                <span
                  class="mt-0.5 shrink-0 text-[10px] font-medium"
                  :class="isEngineAvailable(item.id) ? 'text-emerald-400' : 'text-rose-400'"
                >
                  {{ isEngineAvailable(item.id) ? 'Ready' : 'Unavailable' }}
                </span>
              </button>
            </div>
          </div>

          <div class="rounded-lg border border-zinc-800 bg-zinc-950/70 p-3 space-y-3">
            <div>
              <div class="flex items-center justify-between text-xs">
                <span class="font-medium text-zinc-200">Suppression Strength</span>
                <span class="font-mono text-teal-300">{{ strengthPercent }}%</span>
              </div>
              <input
                v-model.number="strengthPercent"
                type="range"
                min="0"
                max="100"
                step="1"
                class="mt-1 w-full accent-teal-500"
                :disabled="store.isCleaningAudio"
              />
            </div>

            <div>
              <div class="flex items-center justify-between text-xs">
                <span class="font-medium text-zinc-200">Output Gain (Safe Limiter Active)</span>
                <span class="font-mono text-zinc-200">{{ gainDb >= 0 ? `+${gainDb.toFixed(1)}` : gainDb.toFixed(1) }} dB</span>
              </div>
              <input
                v-model.number="gainDb"
                type="range"
                min="-12"
                max="12"
                step="0.5"
                class="mt-1 w-full accent-teal-500"
                :disabled="store.isCleaningAudio"
              />
            </div>

            <div class="grid gap-1.5 pt-1 text-xs text-zinc-300">
              <label class="flex items-center gap-2 cursor-pointer">
                <input
                  v-model="reduceWindNoise"
                  type="checkbox"
                  class="rounded border-zinc-700 bg-zinc-900 accent-teal-500"
                  :disabled="store.isCleaningAudio"
                />
                <span>Reduce wind &amp; low-frequency rumble (85Hz High-Pass)</span>
              </label>

              <label class="flex items-center gap-2 cursor-pointer">
                <input
                  v-model="normalizeVolume"
                  type="checkbox"
                  class="rounded border-zinc-700 bg-zinc-900 accent-teal-500"
                  :disabled="store.isCleaningAudio"
                />
                <span>Normalize loudness (-16 LUFS + anti-clipping)</span>
              </label>

              <label class="flex items-center gap-2 cursor-pointer">
                <input
                  v-model="preserveSampleRate"
                  type="checkbox"
                  class="rounded border-zinc-700 bg-zinc-900 accent-teal-500"
                  :disabled="store.isCleaningAudio"
                />
                <span>Preserve original sample rate where supported</span>
              </label>
            </div>
          </div>

          <button
            type="button"
            class="w-full rounded-md bg-teal-600 px-3 py-2 text-xs font-semibold text-white transition hover:bg-teal-500 disabled:opacity-40"
            :disabled="!targetAsset || store.isCleaningAudio || !isEngineAvailable(engine)"
            @click="handleGeneratePreview"
          >
            {{ store.isCleaningAudio ? `${activeStageLabel} (${progressPercent}%)...` : 'Preview Clean Audio (A/B Compare)' }}
          </button>
        </div>

        <!-- Right column: Live A/B player + Progress + Non-destructive Clean Export -->
        <div class="flex flex-col justify-between gap-4 md:col-span-6">
          <div class="space-y-3 rounded-lg border border-zinc-800 bg-zinc-950/70 p-4">
            <div class="flex items-center justify-between">
              <h3 class="text-xs font-semibold uppercase tracking-wider text-zinc-300">
                Original vs Clean A/B Comparison
              </h3>
              <div class="flex rounded-md border border-zinc-800 bg-zinc-900 p-0.5 text-[11px]">
                <button
                  type="button"
                  class="rounded px-2.5 py-1 font-medium transition"
                  :class="abMode === 'original' ? 'bg-amber-600 text-white' : 'text-zinc-400 hover:text-zinc-200'"
                  :disabled="!targetAsset"
                  @click="setAbMode('original')"
                >
                  Original (A)
                </button>
                <button
                  type="button"
                  class="rounded px-2.5 py-1 font-medium transition disabled:opacity-40"
                  :class="abMode === 'cleaned' && cleanedAudioUrl ? 'bg-teal-600 text-white' : 'text-zinc-400 hover:text-zinc-200'"
                  :disabled="!cleanedAudioUrl"
                  @click="setAbMode('cleaned')"
                >
                  Cleaned (B)
                </button>
              </div>
            </div>

            <div v-if="targetAsset" class="space-y-2.5">
              <div class="flex items-center gap-3">
                <button
                  type="button"
                  class="rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:border-teal-500 disabled:opacity-40"
                  :disabled="!cleanedAudioUrl"
                  @click="toggleAbPlayback"
                >
                  {{ isPlayingAb ? 'Pause A/B' : 'Play A/B' }}
                </button>
                <input
                  type="range"
                  min="0"
                  :max="Math.max(1, durationAbSec)"
                  step="0.05"
                  :value="currentAbSec"
                  class="flex-1 accent-teal-500"
                  :disabled="!cleanedAudioUrl"
                  @input="seekAbPosition"
                />
                <span class="font-mono text-[11px] text-zinc-400">
                  {{ formatMsTimecode(Math.round(currentAbSec * 1000)).slice(0, 8) }}
                </span>
              </div>

              <div v-if="cleanedPreview" class="flex flex-wrap gap-2 text-[11px] text-zinc-400">
                <span class="rounded border border-teal-800/70 bg-teal-950/40 px-2 py-0.5 text-teal-200">
                  Engine: {{ cleanedPreview.engineUsed }}
                </span>
                <span class="rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5">
                  {{ cleanedPreview.sampleRate }} Hz · {{ cleanedPreview.channels }} ch
                </span>
                <span class="rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5">
                  Active Ear: {{ abMode === 'cleaned' ? 'Cleaned (B)' : 'Original (A)' }}
                </span>
              </div>
              <p v-else class="text-xs text-zinc-500">
                Click <strong class="text-zinc-300">Preview Clean Audio</strong> on the left to generate a temporary denoised copy and flip live between Original (A) and Cleaned (B).
              </p>

              <!-- Hidden synced dual audio elements for glitch-free instant A/B mute switching -->
              <audio
                ref="originalAudioEl"
                :src="originalAudioUrl ?? undefined"
                preload="metadata"
                class="hidden"
                @timeupdate="handleAbTimeUpdate"
                @ended="handleAbEnded"
              />
              <audio
                ref="cleanedAudioEl"
                :src="cleanedAudioUrl ?? undefined"
                preload="metadata"
                class="hidden"
              />
            </div>
            <p v-else class="text-xs text-zinc-500">
              Import a video or audio clip first to test noise reduction.
            </p>
          </div>

          <div
            v-if="store.audioDenoiseProgress && (store.isCleaningAudio || store.audioDenoiseProgress.stage === 'denoising')"
            class="rounded-lg border border-zinc-800 bg-zinc-950/90 p-3"
          >
            <div class="flex items-center justify-between text-xs text-zinc-200">
              <span>{{ store.audioDenoiseProgress.message ?? activeStageLabel }}</span>
              <span>{{ progressPercent }}%</span>
            </div>
            <div class="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
              <div
                class="h-full bg-teal-500 transition-all"
                :style="{ width: `${progressPercent}%` }"
              />
            </div>
            <button
              v-if="store.isCleaningAudio"
              type="button"
              class="mt-2 text-xs font-medium text-rose-400 hover:text-rose-300"
              @click="store.cancelActiveAudioDenoiseJob()"
            >
              Cancel Processing
            </button>
          </div>

          <div
            v-if="store.audioDenoiseError"
            class="rounded-lg border border-rose-800/70 bg-rose-950/50 p-3 text-xs text-rose-200"
          >
            <p class="font-semibold">{{ store.audioDenoiseError.userMessage }}</p>
            <p class="mt-0.5 text-[11px] text-rose-300/80">{{ store.audioDenoiseError.message }}</p>
          </div>

          <!-- Save Clean Export Copy section -->
          <div class="space-y-2.5 rounded-lg border border-zinc-800 bg-zinc-950/70 p-4">
            <div>
              <h3 class="text-xs font-semibold uppercase tracking-wider text-zinc-300">
                Save Noise-Reduced Copy
              </h3>
              <p class="mt-0.5 text-[11px] text-zinc-500">
                Writes a brand-new verified clean file; your original recording stays completely untouched.
              </p>
            </div>

            <div class="flex items-center gap-2">
              <select
                v-model="exportExt"
                class="flex-1 rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
                :disabled="store.isCleaningAudio || !targetAsset"
              >
                <option v-for="fmt in availableFormats" :key="fmt.ext" :value="fmt.ext">
                  {{ fmt.label }}
                </option>
              </select>

              <button
                type="button"
                class="shrink-0 rounded-md bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-40"
                :disabled="!targetAsset || store.isCleaningAudio || !isEngineAvailable(engine)"
                @click="handleSaveCleanCopy"
              >
                Save Clean Copy...
              </button>
            </div>

            <div
              v-if="store.audioDenoiseExportResult"
              class="rounded border border-emerald-800/70 bg-emerald-950/40 p-2.5 text-[11px] text-emerald-200"
            >
              <p class="font-semibold">Clean File Verified &amp; Saved</p>
              <p class="mt-0.5 truncate font-mono" :title="store.audioDenoiseExportResult.outputPath">
                {{ store.audioDenoiseExportResult.outputPath }}
              </p>
              <p class="mt-0.5 text-emerald-300/80">
                Size: {{ formatBytes(store.audioDenoiseExportResult.fileSizeBytes) }} · Encoder: {{ store.audioDenoiseExportResult.encoderUsed }}
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

