<script setup lang="ts">
import { buildPlainTextDocument, formatSrtTimestamp } from '@videoforge/media-engine';
import type {
  AssetSubtitleSet,
  MediaAsset,
  SubtitleDisplayMode,
  SubtitleLanguage,
  SubtitleTargetLanguage,
  SubtitleTranslationProvider,
  WhisperModelSize,
} from '@videoforge/project-schema';
import type { AssetId } from '@videoforge/shared';
import { computed, ref, watch } from 'vue';
import { useEditorWorkspaceStore } from '../stores/editor-workspace.js';

const WHISPER_MODELS: ReadonlyArray<{ readonly value: WhisperModelSize; readonly label: string }> = [
  { value: 'small', label: 'Small · Fast & Accurate (Recommended)' },
  { value: 'medium', label: 'Medium · Higher Khmer Accuracy' },
  { value: 'large-v3-turbo', label: 'Large v3 Turbo · Fast High Accuracy' },
  { value: 'large-v3', label: 'Large v3 · Best Quality (Slower)' },
  { value: 'base', label: 'Base · Lightweight' },
  { value: 'tiny', label: 'Tiny · Fastest Draft' },
];

const store = useEditorWorkspaceStore();

const selectedAssetId = ref<AssetId | null>(null);
const sourceLanguage = ref<SubtitleLanguage>('auto');
const targetLanguage = ref<SubtitleTargetLanguage>('same');
const whisperModel = ref<WhisperModelSize>('small');
const translationProvider = ref<SubtitleTranslationProvider>('offline-nllb');
const geminiApiKey = ref('');
const viewMode = ref<SubtitleDisplayMode>('bilingual');
const copiedNotice = ref(false);
const localValidationError = ref<string | null>(null);

const audioCapableAssets = computed<MediaAsset[]>(() =>
  (store.activeProject?.assets ?? []).filter(
    (asset) => asset.status !== 'missing' && Boolean(asset.audio),
  ),
);

const targetAsset = computed<MediaAsset | null>(() => {
  if (!selectedAssetId.value) return audioCapableAssets.value[0] ?? null;
  return audioCapableAssets.value.find((asset) => asset.id === selectedAssetId.value) ?? null;
});

const currentSubtitles = computed<AssetSubtitleSet | null>(() => {
  if (!targetAsset.value) return null;
  return store.getAssetSubtitles(targetAsset.value.id);
});

const hasTranslations = computed<boolean>(() =>
  Boolean(currentSubtitles.value?.cues.some((cue) => Boolean(cue.translatedText?.trim()))),
);

const effectiveDisplayMode = computed<SubtitleDisplayMode>(() => {
  if (!hasTranslations.value && viewMode.value !== 'source') {
    return 'source';
  }
  return viewMode.value;
});

const progressPercent = computed(() => Math.round(store.subtitleProgress?.percent ?? 0));

const activeStageLabel = computed(() => {
  const stage = store.subtitleProgress?.stage;
  if (!stage) return 'Ready';
  return stage.charAt(0).toUpperCase() + stage.slice(1);
});

watch(
  () => store.isSubtitleDialogOpen,
  (isOpen) => {
    if (!isOpen) return;
    localValidationError.value = null;
    copiedNotice.value = false;
    selectedAssetId.value =
      store.subtitleTargetAssetId ?? audioCapableAssets.value[0]?.id ?? null;
    if (store.aiCapabilities === null) {
      void store.refreshAiCapabilities();
    }
  },
  { immediate: true },
);

watch(targetLanguage, (nextTarget) => {
  if (nextTarget !== 'same' && translationProvider.value === 'none') {
    translationProvider.value = store.aiCapabilities?.offlineTranslationAvailable
      ? 'offline-nllb'
      : 'none';
  }
});

async function handleGenerate(): Promise<void> {
  if (!targetAsset.value || store.isGeneratingSubtitles) return;
  localValidationError.value = null;

  if (
    targetLanguage.value !== 'same' &&
    translationProvider.value === 'gemini' &&
    !geminiApiKey.value.trim()
  ) {
    localValidationError.value =
      'Please enter a Gemini API key or switch to Offline NLLB-200 translation.';
    return;
  }

  const effectiveProvider: SubtitleTranslationProvider =
    targetLanguage.value === 'same' ? 'none' : translationProvider.value;

  const res = await store.generateSubtitlesForAsset({
    assetId: targetAsset.value.id,
    sourceLanguage: sourceLanguage.value,
    targetLanguage: targetLanguage.value,
    whisperModel: whisperModel.value,
    translationProvider: effectiveProvider,
    ...(effectiveProvider === 'gemini' && geminiApiKey.value.trim()
      ? { geminiApiKey: geminiApiKey.value.trim() }
      : {}),
  });

  if (res.ok) {
    const hasTr = res.value.cues.some((cue) => Boolean(cue.translatedText?.trim()));
    viewMode.value = hasTr ? 'bilingual' : 'source';
  }
}

async function handleCopyText(): Promise<void> {
  if (!currentSubtitles.value || currentSubtitles.value.cues.length === 0) return;
  const text = buildPlainTextDocument(currentSubtitles.value.cues, effectiveDisplayMode.value);
  try {
    await navigator.clipboard.writeText(text);
    copiedNotice.value = true;
    setTimeout(() => {
      copiedNotice.value = false;
    }, 2000);
  } catch {
    localValidationError.value = 'Could not access clipboard. Use Save .TXT instead.';
  }
}

async function handleExportFile(format: 'srt' | 'txt'): Promise<void> {
  if (!targetAsset.value) return;
  localValidationError.value = null;
  await store.exportSubtitleDocument({
    assetId: targetAsset.value.id,
    format,
    displayMode: effectiveDisplayMode.value,
  });
}

function handleBurnIntoVideo(): void {
  if (!targetAsset.value || targetAsset.value.kind === 'audio') return;
  const assetId = targetAsset.value.id;
  store.closeSubtitleDialog();
  store.openExportDialog({
    mode: 'video',
    assetId,
    burnSubtitles: true,
  });
}
</script>

<template>
  <div
    v-if="store.isSubtitleDialogOpen"
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
    @click.self="!store.isGeneratingSubtitles && store.closeSubtitleDialog()"
  >
    <div class="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-zinc-700 bg-zinc-900 shadow-2xl">
      <div class="flex items-center justify-between border-b border-zinc-800 px-5 py-3.5">
        <div>
          <h2 class="text-sm font-semibold text-zinc-100">
            Video / Audio to Text &amp; Auto-Subtitles (Khmer · English)
          </h2>
          <p class="text-xs text-zinc-400">
            Extract speech automatically with local Whisper · Optional Khmer ↔ English translation
          </p>
        </div>
        <button
          type="button"
          class="rounded px-2 py-1 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-40"
          :disabled="store.isGeneratingSubtitles"
          @click="store.closeSubtitleDialog()"
        >
          Close
        </button>
      </div>

      <div class="flex-1 space-y-4 overflow-y-auto p-5 text-xs">
        <!-- AI Engine Status -->
        <div
          v-if="store.aiCapabilities"
          class="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-[11px]"
          :class="
            store.isAiSubtitleReady
              ? 'border-sky-800/60 bg-sky-950/30 text-sky-200'
              : 'border-amber-700/70 bg-amber-950/40 text-amber-200'
          "
        >
          <span v-if="store.isAiSubtitleReady">
            AI Ready · Python {{ store.aiCapabilities.pythonVersion }} · Faster-Whisper
            <template v-if="store.aiCapabilities.offlineTranslationAvailable"> · Offline NLLB-200</template>
            · Compute: {{ store.aiCapabilities.cudaAvailable ? 'CUDA GPU' : 'CPU int8' }}
          </span>
          <span v-else>
            AI Engine Unavailable: {{ store.aiCapabilities.issues.join(' ') || 'Check Python environment.' }}
          </span>
        </div>

        <div
          v-if="audioCapableAssets.length === 0"
          class="rounded-lg border border-zinc-800 bg-zinc-950/60 p-6 text-center text-zinc-400"
        >
          Import a video or audio clip with an audio track first to extract speech subtitles.
        </div>

        <template v-else>
          <!-- Source Selection & Options -->
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div class="sm:col-span-2">
              <label class="block text-[11px] font-medium uppercase tracking-wide text-zinc-400">
                Source Video or Audio Clip
              </label>
              <select
                v-model="selectedAssetId"
                :disabled="store.isGeneratingSubtitles"
                class="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 focus:border-sky-500 focus:outline-none disabled:opacity-60"
              >
                <option v-for="asset in audioCapableAssets" :key="asset.id" :value="asset.id">
                  {{ asset.name }} ({{ asset.kind }}
                  <template v-if="asset.durationMs > 0">
                    · {{ formatSrtTimestamp(asset.durationMs).slice(0, 8) }}
                  </template>
                  )
                </option>
              </select>
            </div>

            <div>
              <label class="block text-[11px] font-medium text-zinc-400">Spoken Language</label>
              <select
                v-model="sourceLanguage"
                :disabled="store.isGeneratingSubtitles"
                class="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-2 text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
              >
                <option value="auto">Auto Detect (Khmer / English / Other)</option>
                <option value="km">Khmer (ភាសាខ្មែរ)</option>
                <option value="en">English</option>
              </select>
            </div>

            <div>
              <label class="block text-[11px] font-medium text-zinc-400">Output / Subtitle Target</label>
              <select
                v-model="targetLanguage"
                :disabled="store.isGeneratingSubtitles"
                class="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-2 text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
              >
                <option value="same">Same as Spoken Language</option>
                <option value="km">Khmer (ភាសាខ្មែរ)</option>
                <option value="en">English</option>
              </select>
            </div>

            <div>
              <label class="block text-[11px] font-medium text-zinc-400">Speech Recognition Model</label>
              <select
                v-model="whisperModel"
                :disabled="store.isGeneratingSubtitles"
                class="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-2 text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
              >
                <option v-for="item in WHISPER_MODELS" :key="item.value" :value="item.value">
                  {{ item.label }}
                </option>
              </select>
              <p class="mt-1 text-[10px] text-zinc-500">
                First run downloads selected model weights into your local AI cache automatically.
              </p>
            </div>

            <div>
              <label class="block text-[11px] font-medium text-zinc-400">Translation Engine</label>
              <select
                v-model="translationProvider"
                :disabled="store.isGeneratingSubtitles || targetLanguage === 'same'"
                class="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-2 text-xs text-zinc-100 focus:border-sky-500 focus:outline-none disabled:opacity-50"
              >
                <option value="offline-nllb">Offline NLLB-200 (Free · Khmer ↔ English)</option>
                <option value="gemini">Gemini API (Optional Key · High Quality)</option>
                <option value="none">None / Whisper English Only</option>
              </select>
            </div>

            <div
              v-if="targetLanguage !== 'same' && translationProvider === 'gemini'"
              class="sm:col-span-2"
            >
              <label class="flex items-center justify-between text-[11px] font-medium text-zinc-400">
                <span>Gemini API Key</span>
                <span class="text-[10px] text-zinc-500">Session-only · Never stored in project files</span>
              </label>
              <input
                v-model="geminiApiKey"
                type="password"
                autocomplete="off"
                placeholder="Paste your Google Gemini API key..."
                :disabled="store.isGeneratingSubtitles"
                class="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1.5 font-mono text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
              />
            </div>
          </div>

          <!-- Progress Bar -->
          <div
            v-if="store.subtitleProgress || store.isGeneratingSubtitles"
            class="space-y-2 rounded-lg border border-zinc-800 bg-zinc-950 p-3.5"
          >
            <div class="flex items-center justify-between text-xs">
              <span class="font-medium text-zinc-200">
                Stage: {{ activeStageLabel }}
                <span v-if="store.subtitleProgress?.message" class="ml-1.5 font-normal text-zinc-400">
                  — {{ store.subtitleProgress.message }}
                </span>
              </span>
              <span class="font-mono font-semibold text-sky-300">{{ progressPercent }}%</span>
            </div>
            <div class="h-2 w-full overflow-hidden rounded-full bg-zinc-800">
              <div
                class="h-full bg-sky-500 transition-all"
                :style="{ width: `${progressPercent}%` }"
              />
            </div>
          </div>

          <!-- Warnings & Error -->
          <div
            v-if="store.lastSubtitleWarnings.length > 0"
            class="rounded-lg border border-amber-700/60 bg-amber-950/30 p-3 text-[11px] text-amber-200"
          >
            <p v-for="(warn, idx) in store.lastSubtitleWarnings" :key="idx">
              {{ warn }}
            </p>
          </div>

          <div
            v-if="localValidationError || store.subtitleError"
            class="rounded-lg border border-rose-700/70 bg-rose-950/50 p-3 text-rose-200"
          >
            <p class="font-semibold text-rose-300">
              {{ localValidationError ?? store.subtitleError?.userMessage ?? 'Subtitle generation failed.' }}
            </p>
            <p
              v-if="store.subtitleError?.message"
              class="mt-1 break-all font-mono text-[11px] text-rose-300/80"
            >
              {{ store.subtitleError.message }}
            </p>
          </div>

          <!-- Generated Timed Subtitle Cues -->
          <div
            v-if="currentSubtitles"
            class="space-y-3 rounded-lg border border-zinc-800 bg-zinc-950/70 p-4"
          >
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 class="text-xs font-semibold text-zinc-100">
                  Generated Subtitles ({{ currentSubtitles.cues.length }} cues)
                </h3>
                <p class="text-[11px] text-zinc-400">
                  Detected: {{ currentSubtitles.detectedLanguage.toUpperCase() }} ·
                  Model: {{ currentSubtitles.modelUsed }}
                  <template v-if="currentSubtitles.translationProvider !== 'none'">
                    · Translation: {{ currentSubtitles.translationProvider }}
                  </template>
                </p>
              </div>

              <div class="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  class="rounded border px-2 py-1 text-[11px] font-medium"
                  :class="
                    effectiveDisplayMode === 'source'
                      ? 'border-sky-500 bg-sky-950/60 text-sky-200'
                      : 'border-zinc-700 bg-zinc-900 text-zinc-400'
                  "
                  @click="viewMode = 'source'"
                >
                  Source
                </button>
                <button
                  v-if="hasTranslations"
                  type="button"
                  class="rounded border px-2 py-1 text-[11px] font-medium"
                  :class="
                    effectiveDisplayMode === 'translated'
                      ? 'border-sky-500 bg-sky-950/60 text-sky-200'
                      : 'border-zinc-700 bg-zinc-900 text-zinc-400'
                  "
                  @click="viewMode = 'translated'"
                >
                  Translated
                </button>
                <button
                  v-if="hasTranslations"
                  type="button"
                  class="rounded border px-2 py-1 text-[11px] font-medium"
                  :class="
                    effectiveDisplayMode === 'bilingual'
                      ? 'border-sky-500 bg-sky-950/60 text-sky-200'
                      : 'border-zinc-700 bg-zinc-900 text-zinc-400'
                  "
                  @click="viewMode = 'bilingual'"
                >
                  Bilingual
                </button>
              </div>
            </div>

            <div class="flex flex-wrap items-center gap-2 border-y border-zinc-800/80 py-2">
              <button
                type="button"
                class="rounded border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-[11px] font-medium text-zinc-200 hover:border-zinc-500"
                @click="handleCopyText"
              >
                {{ copiedNotice ? 'Copied Text!' : 'Copy Full Text' }}
              </button>
              <button
                type="button"
                class="rounded border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-[11px] font-medium text-zinc-200 hover:border-sky-500"
                @click="handleExportFile('srt')"
              >
                Save .SRT
              </button>
              <button
                type="button"
                class="rounded border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-[11px] font-medium text-zinc-200 hover:border-sky-500"
                @click="handleExportFile('txt')"
              >
                Save .TXT
              </button>
              <button
                v-if="targetAsset && targetAsset.kind !== 'audio'"
                type="button"
                class="ml-auto rounded bg-indigo-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-indigo-500"
                @click="handleBurnIntoVideo"
              >
                Burn Subtitles into Export Video
              </button>
            </div>

            <div
              v-if="currentSubtitles.cues.length === 0"
              class="rounded border border-zinc-800 p-4 text-center text-zinc-400"
            >
              No spoken dialogue was detected in this file.
            </div>

            <div v-else class="max-h-64 space-y-2 overflow-y-auto pr-1">
              <div
                v-for="cue in currentSubtitles.cues"
                :key="cue.id"
                class="rounded-md border border-zinc-800 bg-zinc-900/80 p-2.5"
              >
                <div class="mb-1 flex items-center justify-between text-[10px] font-mono text-zinc-400">
                  <span>{{ formatSrtTimestamp(cue.startMs) }} → {{ formatSrtTimestamp(cue.endMs) }}</span>
                  <span>{{ cue.id }}</span>
                </div>
                <textarea
                  v-if="effectiveDisplayMode === 'source' || effectiveDisplayMode === 'bilingual'"
                  :value="cue.text"
                  rows="2"
                  class="w-full resize-none rounded border border-zinc-700/80 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
                  @change="
                    targetAsset &&
                      store.updateSubtitleCueText({
                        assetId: targetAsset.id,
                        cueId: cue.id,
                        field: 'text',
                        value: ($event.target as HTMLTextAreaElement).value,
                      })
                  "
                />
                <textarea
                  v-if="hasTranslations && (effectiveDisplayMode === 'translated' || effectiveDisplayMode === 'bilingual')"
                  :value="cue.translatedText ?? ''"
                  rows="2"
                  placeholder="Translated subtitle line..."
                  class="mt-1.5 w-full resize-none rounded border border-sky-800/70 bg-zinc-950 px-2.5 py-1.5 text-xs text-sky-100 focus:border-sky-500 focus:outline-none"
                  @change="
                    targetAsset &&
                      store.updateSubtitleCueText({
                        assetId: targetAsset.id,
                        cueId: cue.id,
                        field: 'translatedText',
                        value: ($event.target as HTMLTextAreaElement).value,
                      })
                  "
                />
              </div>
            </div>
          </div>
        </template>
      </div>

      <div class="flex items-center justify-end gap-2 border-t border-zinc-800 bg-zinc-900/90 px-5 py-3">
        <button
          v-if="store.isGeneratingSubtitles"
          type="button"
          class="rounded-md border border-rose-600 bg-rose-950/60 px-4 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-900"
          @click="store.cancelActiveSubtitleJob()"
        >
          Cancel Extraction
        </button>
        <button
          v-else
          type="button"
          class="rounded-md border border-zinc-700 px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800"
          @click="store.closeSubtitleDialog()"
        >
          Close
        </button>

        <button
          v-if="audioCapableAssets.length > 0 && !store.isGeneratingSubtitles"
          type="button"
          class="rounded-md bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white transition hover:bg-sky-500 disabled:opacity-50"
          :disabled="!targetAsset || !store.isAiSubtitleReady"
          @click="handleGenerate"
        >
          {{ currentSubtitles ? 'Re-Generate Subtitles' : 'Generate Subtitles' }}
        </button>
      </div>
    </div>
  </div>
</template>

