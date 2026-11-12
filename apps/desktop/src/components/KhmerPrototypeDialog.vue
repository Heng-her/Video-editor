<script setup lang="ts">
import { toJobId } from '@videoforge/shared';
import { computed, ref } from 'vue';
import {
  KHMER_TYPOGRAPHY_FIXTURES,
  type KhmerTextAlignment,
  type KhmerTypographyFixture,
} from '../fixtures/khmer-typography-fixtures.js';
import {
  exportKhmerPrototypeClip,
  renderKhmerPrototypeFrame,
  type KhmerPrototypePayload,
  type KhmerPrototypeResult,
} from '../ipc/tauri-commands.js';
import { formatBytes, joinCacheFilePath } from '../services/media-asset-factory.js';
import { useEditorWorkspaceStore } from '../stores/editor-workspace.js';

const store = useEditorWorkspaceStore();

const firstFixture = KHMER_TYPOGRAPHY_FIXTURES[0]!;
const activeFixtureId = ref<string>(firstFixture.id);
const text = ref(firstFixture.text);
const fontSize = ref(firstFixture.fontSize);
const bold = ref(firstFixture.bold);
const textColorHex = ref(firstFixture.textColorHex);
const boxBackground = ref(firstFixture.boxBackground);
const alignment = ref<KhmerTextAlignment>(firstFixture.alignment);
const marginV = ref(firstFixture.marginV);
const fadeInMs = ref(firstFixture.fadeInMs);
const fadeOutMs = ref(firstFixture.fadeOutMs);

const isRenderingFrame = ref(false);
const isExportingClip = ref(false);
const clipProgressPercent = ref(0);
const renderedMode = ref<'frame' | 'clip'>('frame');
const lastResult = ref<KhmerPrototypeResult | null>(null);
const localError = ref<string | null>(null);

const alignmentContainerClass = computed(() => {
  if (alignment.value === 'top') return 'items-start pt-4';
  if (alignment.value === 'center') return 'items-center';
  return 'items-end pb-4';
});

const browserScaledFontPx = computed(() => Math.max(12, Math.round(fontSize.value * 0.42)));

const resultPreviewUrl = computed(() => {
  if (!lastResult.value) return null;
  return store.resolveAssetUrl(lastResult.value.outputPath);
});

function applyFixture(fixture: KhmerTypographyFixture): void {
  activeFixtureId.value = fixture.id;
  text.value = fixture.text;
  fontSize.value = fixture.fontSize;
  bold.value = fixture.bold;
  textColorHex.value = fixture.textColorHex;
  boxBackground.value = fixture.boxBackground;
  alignment.value = fixture.alignment;
  marginV.value = fixture.marginV;
  fadeInMs.value = fixture.fadeInMs;
  fadeOutMs.value = fixture.fadeOutMs;
}

function buildPayload(outputFileName: string, extra?: { durationMs?: number; captureAtMs?: number }): KhmerPrototypePayload | null {
  if (!store.cacheDirs) {
    localError.value = 'Cache directory is not initialized yet.';
    return null;
  }
  const prototypesDir = joinCacheFilePath(store.cacheDirs.rootDir, 'prototypes');
  return {
    text: text.value,
    fontSize: fontSize.value,
    bold: bold.value,
    textColorHex: textColorHex.value,
    boxBackground: boxBackground.value,
    alignment: alignment.value,
    marginV: marginV.value,
    fadeInMs: fadeInMs.value,
    fadeOutMs: fadeOutMs.value,
    width: 1280,
    height: 720,
    outputPath: joinCacheFilePath(prototypesDir, outputFileName),
    ...(extra?.durationMs !== undefined ? { durationMs: extra.durationMs } : {}),
    ...(extra?.captureAtMs !== undefined ? { captureAtMs: extra.captureAtMs } : {}),
  };
}

async function handleRenderFrame(): Promise<void> {
  if (isRenderingFrame.value || isExportingClip.value) return;
  localError.value = null;
  const payload = buildPayload(`khmer_frame_${Date.now()}.png`, {
    durationMs: 2000,
    captureAtMs: 1000,
  });
  if (!payload) return;

  isRenderingFrame.value = true;
  try {
    const res = await renderKhmerPrototypeFrame(payload);
    if (!res.ok) {
      localError.value = `${res.error.userMessage} (${res.error.message})`;
      return;
    }
    renderedMode.value = 'frame';
    lastResult.value = res.value;
  } finally {
    isRenderingFrame.value = false;
  }
}

async function handleExportClip(): Promise<void> {
  if (isRenderingFrame.value || isExportingClip.value) return;
  localError.value = null;
  const payload = buildPayload(`khmer_clip_${Date.now()}.mp4`, {
    durationMs: 4000,
  });
  if (!payload) return;

  isExportingClip.value = true;
  clipProgressPercent.value = 0;
  try {
    const jobId = toJobId(`khmer_proto_${Date.now()}`);
    const res = await exportKhmerPrototypeClip(jobId, payload, (ev) => {
      clipProgressPercent.value = Math.round(ev.percent);
    });
    if (!res.ok) {
      localError.value = `${res.error.userMessage} (${res.error.message})`;
      return;
    }
    renderedMode.value = 'clip';
    lastResult.value = res.value;
  } finally {
    isExportingClip.value = false;
  }
}
</script>

<template>
  <div
    v-if="store.isKhmerLabOpen"
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
    @click.self="store.openKhmerLab(false)"
  >
    <div class="flex max-h-[92vh] w-full max-w-5xl flex-col rounded-xl border border-zinc-700 bg-zinc-900 shadow-2xl">
      <div class="flex items-center justify-between border-b border-zinc-800 px-5 py-3.5">
        <div>
          <h2 class="text-sm font-semibold text-zinc-100">
            Khmer Typography Prototype — Browser vs FFmpeg libass
          </h2>
          <p class="text-xs text-zinc-400">
            Verify Noto Sans Khmer combining marks, subscripts, mixed English text, and line spacing before building the Title Editor.
          </p>
        </div>
        <button
          type="button"
          class="rounded-md px-2.5 py-1 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
          @click="store.openKhmerLab(false)"
        >
          Close
        </button>
      </div>

      <div class="space-y-4 overflow-y-auto p-5 text-xs">
        <div class="flex flex-wrap items-center gap-2">
          <span class="font-medium text-zinc-400">Test Fixtures:</span>
          <button
            v-for="fixture in KHMER_TYPOGRAPHY_FIXTURES"
            :key="fixture.id"
            type="button"
            class="rounded-md border px-2.5 py-1 transition"
            :class="
              activeFixtureId === fixture.id
                ? 'border-sky-500 bg-sky-950/60 text-sky-200'
                : 'border-zinc-700 bg-zinc-800 text-zinc-300 hover:border-zinc-600'
            "
            :title="fixture.description"
            @click="applyFixture(fixture)"
          >
            {{ fixture.label }}
          </button>
        </div>

        <div class="grid gap-4 lg:grid-cols-3">
          <div class="space-y-3 lg:col-span-1">
            <label class="block space-y-1">
              <span class="text-[11px] font-medium text-zinc-300">Khmer / Mixed Text (UTF-8)</span>
              <textarea
                v-model="text"
                rows="4"
                class="w-full rounded-md border border-zinc-700 bg-zinc-950 p-2.5 text-sm leading-relaxed text-zinc-100 focus:border-sky-500 focus:outline-none"
              />
            </label>

            <div class="grid grid-cols-2 gap-2.5">
              <label class="block space-y-1">
                <span class="text-[11px] text-zinc-400">Font Size ({{ fontSize }}px @ 720p)</span>
                <input v-model.number="fontSize" type="range" min="24" max="76" class="w-full" />
              </label>

              <label class="block space-y-1">
                <span class="text-[11px] text-zinc-400">Alignment</span>
                <select
                  v-model="alignment"
                  class="w-full rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-zinc-100"
                >
                  <option value="bottom">Bottom Center</option>
                  <option value="center">Middle Center</option>
                  <option value="top">Top Center</option>
                </select>
              </label>
            </div>

            <div class="flex flex-wrap items-center gap-3 pt-1">
              <label class="inline-flex items-center gap-1.5 text-zinc-300">
                <input v-model="bold" type="checkbox" class="rounded border-zinc-700 bg-zinc-950" />
                <span>Bold</span>
              </label>

              <label class="inline-flex items-center gap-1.5 text-zinc-300">
                <input v-model="boxBackground" type="checkbox" class="rounded border-zinc-700 bg-zinc-950" />
                <span>Subtitle Box</span>
              </label>

              <label class="inline-flex items-center gap-1.5 text-zinc-300">
                <span>Color:</span>
                <select
                  v-model="textColorHex"
                  class="rounded border border-zinc-700 bg-zinc-950 px-1.5 py-0.5 text-zinc-100"
                >
                  <option value="#FFFFFF">White</option>
                  <option value="#FACC15">Khmer Gold</option>
                  <option value="#E0F2FE">Sky Ice</option>
                </select>
              </label>
            </div>

            <div class="flex flex-wrap gap-2 pt-2">
              <button
                type="button"
                class="rounded-md bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                :disabled="!store.isKhmerTypographyReady || isRenderingFrame || isExportingClip"
                @click="handleRenderFrame()"
              >
                {{ isRenderingFrame ? 'Rendering PNG...' : 'Render PNG Frame (libass)' }}
              </button>

              <button
                type="button"
                class="rounded-md border border-indigo-500 bg-indigo-950/60 px-3 py-1.5 font-medium text-indigo-200 hover:bg-indigo-900/60 disabled:opacity-50"
                :disabled="!store.isKhmerTypographyReady || isRenderingFrame || isExportingClip"
                @click="handleExportClip()"
              >
                {{ isExportingClip ? `Exporting MP4 (${clipProgressPercent}%)` : 'Export 4s MP4 Clip' }}
              </button>
            </div>

            <p v-if="localError" class="rounded border border-rose-700/70 bg-rose-950/50 p-2 text-[11px] text-rose-200">
              {{ localError }}
            </p>
          </div>

          <div class="grid gap-3 md:grid-cols-2 lg:col-span-2">
            <div class="space-y-1.5">
              <div class="flex items-center justify-between">
                <span class="font-semibold text-zinc-200">1. Browser Preview (CSS Noto Sans Khmer)</span>
                <span class="text-[10px] text-zinc-500">WebView2 HarfBuzz</span>
              </div>
              <div
                class="flex aspect-video w-full justify-center overflow-hidden rounded-lg border border-zinc-700 bg-[#111827] px-4"
                :class="alignmentContainerClass"
              >
                <p
                  class="whitespace-pre-line text-center"
                  :style="{
                    fontSize: `${browserScaledFontPx}px`,
                    fontWeight: bold ? 700 : 400,
                    color: textColorHex,
                    lineHeight: '1.6',
                    backgroundColor: boxBackground ? 'rgba(9, 9, 11, 0.72)' : 'transparent',
                    padding: boxBackground ? '6px 12px' : '0px',
                    borderRadius: boxBackground ? '4px' : '0px',
                    textShadow: boxBackground ? 'none' : '0 2px 4px rgba(0, 0, 0, 0.85)',
                  }"
                >
                  {{ text }}
                </p>
              </div>
            </div>

            <div class="space-y-1.5">
              <div class="flex items-center justify-between">
                <span class="font-semibold text-zinc-200">2. FFmpeg libass Render (True Export)</span>
                <span v-if="lastResult" class="text-[10px] text-emerald-400">
                  {{ lastResult.width }}×{{ lastResult.height }} · {{ formatBytes(lastResult.fileSizeBytes) }}
                </span>
              </div>

              <div class="flex aspect-video w-full items-center justify-center overflow-hidden rounded-lg border border-zinc-700 bg-[#111827]">
                <video
                  v-if="resultPreviewUrl && renderedMode === 'clip'"
                  :key="resultPreviewUrl"
                  :src="resultPreviewUrl"
                  controls
                  autoplay
                  loop
                  class="h-full w-full object-contain"
                />
                <img
                  v-else-if="resultPreviewUrl && renderedMode === 'frame'"
                  :key="resultPreviewUrl"
                  :src="resultPreviewUrl"
                  alt="FFmpeg libass Khmer verification frame"
                  class="h-full w-full object-contain"
                />
                <div v-else class="px-6 text-center text-zinc-400">
                  Click <strong class="text-sky-300">Render PNG Frame (libass)</strong> or
                  <strong class="text-indigo-300">Export 4s MP4 Clip</strong> to verify FFmpeg shaping side-by-side.
                </div>
              </div>
            </div>

            <div v-if="lastResult" class="rounded-lg border border-zinc-800 bg-zinc-950 p-3 md:col-span-2">
              <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
                <span>Fonts Dir: <code class="text-zinc-300">{{ lastResult.fontDirUsed }}</code></span>
                <span>Output: <code class="text-zinc-300">{{ lastResult.outputPath }}</code></span>
              </div>
              <details class="mt-2">
                <summary class="cursor-pointer text-[11px] font-medium text-sky-400 hover:text-sky-300">
                  Inspect Generated ASS Script (UTF-8)
                </summary>
                <pre class="mt-1.5 max-h-40 overflow-auto rounded bg-zinc-900 p-2 font-mono text-[10px] text-zinc-300">{{ lastResult.assScript }}</pre>
              </details>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

