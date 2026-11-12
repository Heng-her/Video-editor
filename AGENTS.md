# AGENTS.md

# VideoForge AI — Engineering Guidelines

## 1. Project Overview

VideoForge AI is a cross-platform video editing and AI-assisted media processing application.

The application supports:

- Web Application
- Desktop Application (Windows, macOS, Linux)
- Video Editing and Timeline Management
- Audio Extraction and Conversion
- AI Audio Noise Reduction
- Khmer and English Text Overlay
- Automatic Subtitle Generation
- AI-Assisted Video Editing
- High-Quality Video Rendering and Export

### Core Objectives

1. Build a reliable and maintainable video editing platform.
2. Share editing logic between Web and Desktop.
3. Prioritize local processing for Desktop.
4. Support cloud-based processing for Web.
5. Preserve original media quality whenever possible.
6. Provide correct Khmer Unicode typography and rendering.
7. Keep the application modular and extensible.

---

## 2. Technology Stack

Use the following technologies unless an existing project decision requires otherwise.

### Frontend

- Vue 3
- TypeScript
- Vite
- Composition API
- `<script setup lang="ts">`
- Tailwind CSS v4
- Pinia
- Vue Router

### Desktop

- Tauri 2
- Rust
- Native filesystem access
- Native process management
- FFmpeg integration

### Video and Audio Processing

- FFmpeg
- FFprobe
- WaveSurfer.js
- WebCodecs API (where supported and useful)
- HTML5 Video for browser preview

### Backend

- Hono
- TypeScript
- Node.js runtime for processing-related services
- PostgreSQL
- Redis
- BullMQ
- Cloudflare R2

### AI Services

- Python
- Whisper for speech recognition and subtitle generation
- DeepFilterNet for AI noise reduction
- RNNoise for lightweight noise suppression
- OpenCV / PySceneDetect for scene detection

### Infrastructure

- pnpm workspace
- Docker
- Git
- Cloudflare R2
- VPS or container-based processing workers

Important: Do not assume Cloudflare Workers can directly run unrestricted FFmpeg workloads. Heavy video rendering must run in a suitable native or containerized processing environment.

---

## 3. Architecture Principles

Use a Monorepo architecture.

Recommended structure:

```text
videoforge-ai/
├── apps/
│   ├── web/
│   ├── desktop/
│   ├── api/
│   ├── render-worker/
│   └── ai-service/
│
├── packages/
│   ├── editor-core/
│   ├── editor-ui/
│   ├── project-schema/
│   ├── media-engine/
│   ├── render-core/
│   ├── shared/
│   └── config/
│
├── infrastructure/
│   ├── docker/
│   ├── database/
│   └── deployment/
│
├── docs/
│
├── pnpm-workspace.yaml
├── package.json
└── AGENTS.md
```

### Architecture Rules

- `apps/web` contains the Web application.
- `apps/desktop` contains the Tauri Desktop application.
- `apps/api` manages authentication, projects, media metadata, and cloud jobs.
- `apps/render-worker` handles cloud video rendering.
- `apps/ai-service` handles AI processing.
- `packages/editor-core` contains shared timeline and editing logic.
- `packages/project-schema` defines project data structures.
- `packages/render-core` contains shared render configuration and planning.
- `packages/media-engine` defines media processing interfaces.
- `packages/editor-ui` contains reusable editor components.

Do not duplicate business logic between Web and Desktop.

Keep platform-specific functionality behind well-defined interfaces.

---

## 4. Development Rules

### 4.1 TypeScript

- Use strict TypeScript.
- Avoid `any`.
- Define reusable interfaces and types.
- Avoid unnecessary type assertions.
- Validate external data at runtime.
- Keep types close to their domain.

### 4.2 Vue Development

- Use Composition API.
- Use `<script setup lang="ts">`.
- Extract reusable logic into composables.
- Keep components focused and small.
- Separate UI, business logic, and media processing.
- Use Pinia for shared application state.
- Avoid deeply nested component logic.

### 4.3 Code Quality

- Follow existing project conventions.
- Prefer simple solutions.
- Avoid over-engineering.
- Reuse existing components and utilities.
- Do not introduce duplicate implementations.
- Remove unused imports and dead code.
- Handle errors explicitly.
- Do not silently swallow exceptions.
- Keep functions focused on one responsibility.

### 4.4 Dependencies

Before installing a new dependency:

1. Check whether an existing dependency provides the functionality.
2. Check whether a native browser or platform API is sufficient.
3. Evaluate package maintenance and compatibility.
4. Consider bundle size and licensing.
5. Explain why the dependency is necessary.

Do not install packages without a clear technical reason.

---

## 5. Video Editing Engine

FFmpeg is the primary media processing engine.

### Required Capabilities

- Import media
- Read media metadata
- Extract thumbnails
- Generate preview proxies
- Cut and trim
- Split and merge
- Crop and resize
- Change playback speed
- Audio extraction
- Audio conversion
- Video encoding
- Subtitle rendering
- Text overlays
- Export progress
- Cancel rendering

### FFmpeg Rules

- Use FFprobe to inspect source media.
- Preserve source frame rate unless the user changes it.
- Preserve aspect ratio unless cropping is requested.
- Avoid unnecessary re-encoding.
- Prefer efficient processing pipelines.
- Support CPU encoding as a fallback.
- Detect hardware encoding availability.
- Never assume GPU acceleration is available.
- Report FFmpeg errors in a user-friendly format.
- Capture processing progress from FFmpeg.
- Support cancellation and cleanup of temporary files.

### Rendering Strategy

Use a non-destructive editing architecture.

Original media files must never be modified during editing.

Store editing operations as project metadata and apply them during rendering.

Do not render the entire video after every timeline interaction.

Use lightweight preview generation where appropriate.

---

## 6. Timeline Architecture

The timeline must support:

- Multiple video tracks
- Multiple audio tracks
- Text and subtitle tracks
- Clip positioning
- Clip trimming
- Clip splitting
- Clip movement
- Track visibility
- Track locking
- Audio volume
- Clip duration
- Transitions
- Undo and redo

### Timeline Rules

- Use a consistent time unit.
- Prefer integer timestamps in milliseconds or frame-based time where precision is required.
- Avoid floating-point accumulation errors.
- Separate timeline state from rendering state.
- Support undo and redo.
- Validate clip positions and durations.
- Keep the timeline responsive with large projects.

Use a versioned project schema.

---

## 7. Khmer Typography and Subtitle Support

Khmer text rendering is a core requirement.

### Font Support

Primary recommended font:

- Noto Sans Khmer

Additional fonts may be supported later.

### Requirements

- Correct Khmer Unicode rendering.
- Correct combining marks.
- Correct text shaping.
- Khmer and English mixed text.
- Font size and weight.
- Text alignment.
- Text positioning.
- Text color.
- Text background.
- Outline and shadow.
- Fade in and fade out.
- Subtitle styling.

### Rendering Rules

- Never assume default system fonts support Khmer correctly.
- Verify font availability before rendering.
- Bundle fonts only when their licenses permit redistribution.
- Use correct font paths for the rendering environment.
- Test Khmer text using real Khmer sentences.
- Verify subtitle rendering in the final exported video.
- Ensure the font shaping engine works correctly with the chosen rendering pipeline.

Use FFmpeg subtitle rendering with a properly configured libass environment where appropriate.

Test text rendering on Windows, macOS, and Linux.

---

## 8. Audio Processing

Required features:

- Extract audio from video.
- Convert audio formats.
- Remove background noise.
- Reduce wind noise.
- Normalize volume.
- Adjust gain.
- Generate audio waveforms.
- Support MP3, WAV, AAC, FLAC, M4A, and OGG.

### Noise Reduction

Use the following processing options:

- DeepFilterNet for AI-based denoising.
- RNNoise for lightweight noise suppression.
- FFmpeg filters for traditional audio processing.

Rules:

- Preserve original audio.
- Process a copy of the source audio.
- Avoid clipping.
- Preserve sample rate where appropriate.
- Allow users to compare original and processed audio.
- Provide processing progress.
- Allow cancellation.

---

## 9. AI Processing

AI services must be independent from the main editor.

### Initial AI Features

- Speech-to-text
- Automatic subtitles
- Silence detection
- Noise reduction
- Scene detection
- Video highlight detection

### AI Service Rules

- Keep AI models separate from frontend code.
- Do not load large AI models into browser memory unnecessarily.
- Support local processing when practical.
- Provide cloud processing as an optional capability.
- Handle missing models and unavailable hardware.
- Report processing progress.
- Allow cancellation where possible.
- Never block the main editor interface during AI processing.

AI processing must not modify original source files.

---

## 10. Export System

Support the following export formats:

### Video

- MP4
- MOV
- WebM

### Audio

- MP3
- WAV
- AAC
- FLAC
- M4A

### Video Resolutions

- 720p
- 1080p
- 1440p
- 2160p (4K)
- Custom resolution

### Export Settings

- Video codec
- Audio codec
- Resolution
- Frame rate
- Bitrate or CRF quality
- Audio bitrate
- Output file name
- Output location

### Quality Rules

- Default to high-quality H.264 encoding.
- Support H.265 where available.
- Use appropriate CRF or bitrate settings.
- Preserve original aspect ratio.
- Preserve original frame rate by default.
- Avoid unnecessary upscaling.
- Warn users when export resolution exceeds source resolution.
- Support hardware acceleration when available.
- Provide CPU fallback.

### Export Experience

The export interface must display:

- Progress percentage
- Current processing stage
- Estimated remaining time when available
- Output resolution
- Output format
- Output file size when available
- Cancel button
- Error details

Never claim that an export succeeded before the output file has been verified.

---

## 11. Web and Desktop Separation

The Web and Desktop applications share editing logic but have different processing capabilities.

### Web

- Browser-based editor.
- Browser media preview.
- Cloud media uploads.
- Cloud rendering jobs.
- Cloud AI processing.
- Download exported files.

### Desktop

- Local file access.
- Local FFmpeg processing.
- Local export.
- Optional local AI processing.
- Offline project editing.
- Optional cloud synchronization.

### Platform Abstraction

Create interfaces for:

- FileSystemProvider
- MediaProcessor
- RenderService
- ProjectStorage
- AIProcessingService

Provide different implementations for Web and Desktop.

Do not put Tauri APIs directly inside shared editor components.

Do not assume browser and desktop environments have identical filesystem or processing capabilities.

---

## 12. Database and Project Storage

Use PostgreSQL for cloud application data.

Recommended tables:

- users
- projects
- media_assets
- timeline_tracks
- timeline_clips
- render_jobs
- render_settings
- export_history
- ai_tasks

### Storage Rules

- Store media files in object storage.
- Store media metadata in PostgreSQL.
- Store project timeline data as versioned JSON.
- Use Cloudflare R2 for cloud media storage.
- Use local storage for Desktop project assets.
- Never store large video binaries directly in PostgreSQL.

### Project Management

Support:

- Create project
- Open project
- Save project
- Duplicate project
- Rename project
- Delete project
- Auto-save
- Project recovery

---

## 13. Security Rules

Security must be considered from the beginning.

### Desktop Security

- Restrict Tauri filesystem permissions.
- Use explicit filesystem access scopes.
- Validate file paths.
- Avoid unsafe shell command construction.
- Never execute user-provided shell commands.
- Use safe process argument APIs.
- Validate imported files.
- Restrict access to native APIs.

### Backend Security

- Validate all API inputs.
- Authenticate protected endpoints.
- Authorize project ownership.
- Enforce upload size limits.
- Validate MIME types and actual file formats.
- Prevent path traversal.
- Prevent unauthorized file access.
- Use signed URLs for private object storage.
- Rate-limit expensive AI and render endpoints.
- Never expose API secrets in frontend code.
- Clean up temporary files securely.

### Media Processing Security

Treat uploaded media and metadata as untrusted input.

- Avoid arbitrary FFmpeg command execution.
- Use controlled FFmpeg arguments.
- Isolate cloud rendering processes.
- Set resource limits.
- Validate output paths.
- Keep processing workers isolated from sensitive services.

---

## 14. Performance Rules

Video editing can consume significant CPU, GPU, RAM, and disk resources.

Always consider:

- Large video files.
- High-resolution media.
- Timeline performance.
- Preview responsiveness.
- Memory usage.
- Background processing.
- Rendering performance.

### Performance Requirements

- Do not load entire videos into JavaScript memory.
- Use streaming and chunked file operations where possible.
- Generate thumbnails asynchronously.
- Use preview proxies for large media.
- Avoid unnecessary timeline re-renders.
- Virtualize large media lists.
- Keep expensive work outside the UI thread.
- Clean up temporary files.
- Release media resources when no longer needed.

---

## 15. UI and UX Guidelines

Design a professional desktop-class video editor.

### Design Direction

- Modern professional editing interface.
- Clean and minimal layout.
- Dark theme as the primary editor workspace.
- Clear visual hierarchy.
- Responsive Web interface.
- Consistent spacing and typography.
- Accessible controls.
- Keyboard shortcuts.

### Main Layout

1. Top toolbar
2. Media library panel
3. Video preview panel
4. Properties inspector
5. Multi-track timeline
6. Bottom status and processing information

### UX Requirements

- Clear drag-and-drop behavior.
- Visible processing progress.
- Undo and redo.
- Keyboard shortcuts.
- Helpful empty states.
- Error messages with recovery actions.
- Confirmation before destructive operations.
- Autosave and recovery.
- Responsive controls for different screen sizes.

Do not overload the interface with unnecessary buttons.

---

## 16. Testing Requirements

Test important functionality before marking a task complete.

### Frontend

- Component tests.
- Timeline state tests.
- Editing operation tests.
- Project serialization tests.
- UI interaction tests.

### Backend

- API tests.
- Authentication tests.
- Authorization tests.
- Upload validation tests.
- Render job lifecycle tests.

### Media Engine

- FFprobe metadata tests.
- Video conversion tests.
- Audio extraction tests.
- Audio denoising tests.
- Khmer subtitle rendering tests.
- Export quality tests.
- Cancellation tests.

### Cross-platform

Test on:

- Windows
- macOS
- Linux
- Major supported browsers

Do not claim cross-platform compatibility without testing the relevant platform.

---

## 17. Development Workflow

Before implementing any task, follow this workflow.

### Step 1 — Understand

- Inspect the existing project.
- Read package.json and workspace configuration.
- Read relevant documentation.
- Understand existing architecture.
- Identify existing reusable components.
- Identify related dependencies.

### Step 2 — Analyze

Classify the implementation:

- REUSE: Existing implementation is sufficient.
- EXTEND: Existing implementation needs additional capabilities.
- REFACTOR: Existing architecture needs improvement.
- CREATE: A new implementation is necessary.

Do not create duplicate implementations.

### Step 3 — Plan

Before making changes:

- Explain the intended approach.
- Identify affected files.
- Identify dependencies.
- Consider edge cases.
- Consider security and performance.
- Identify tests required.

For ambiguous requirements, stop and ask for clarification.

### Step 4 — Implement

- Follow the existing conventions.
- Keep changes focused.
- Avoid unrelated refactoring.
- Prefer small, maintainable changes.
- Preserve existing functionality.
- Handle errors and loading states.

### Step 5 — Verify

Run relevant:

- Type checking
- Linting
- Unit tests
- Integration tests
- Build checks

Do not assume commands exist. Inspect package.json and project scripts first.

### Step 6 — Report

After implementation, provide:

1. Summary of changes.
2. Files created or modified.
3. Dependencies added or removed.
4. Tests executed.
5. Test results.
6. Known limitations.
7. Recommended next steps.

---

## 18. Scope Control

- Do not implement the entire product in one task.
- Work phase by phase.
- Keep changes to 1–3 files when practical.
- Larger changes are allowed when architecturally justified.
- Do not over-engineer.
- Do not introduce unnecessary abstractions.
- Do not modify unrelated files.
- Do not generate large amounts of boilerplate without need.
- Do not replace working architecture without justification.

If requirements are unclear, stop instead of guessing.

Do not claim a feature is complete when it is only a UI mockup.

---

## 19. Development Phases

Follow this implementation order.

### Phase 1 — Foundation

- Monorepo setup.
- Vue 3 application.
- Tauri 2 integration.
- Rust integration.
- FFmpeg installation and detection.
- Import media.
- Video preview.
- Basic project management.

### Phase 2 — Video Editor

- Timeline.
- Multiple tracks.
- Cut and trim.
- Split and merge.
- Crop and resize.
- Playback speed.
- Undo and redo.
- Project serialization.

### Phase 3 — Audio Studio

- Audio extraction.
- Audio conversion.
- Audio waveform.
- Volume controls.
- Noise reduction.
- Original and processed audio comparison.

### Phase 4 — Khmer Typography

- Khmer font integration.
- Text overlay.
- Title editor.
- Subtitle styling.
- Text animation.
- Correct Khmer rendering during export.

### Phase 5 — AI Assistant

- Whisper integration.
- Automatic subtitles.
- Silence detection.
- Scene detection.
- Highlight generation.
- AI audio enhancement.

### Phase 6 — Web Platform

- Web editor.
- Authentication.
- Cloud projects.
- Cloud media storage.
- Background render queue.
- Cloud AI processing.
- Export downloads.

### Phase 7 — Optimization and Release

- Hardware acceleration.
- Memory optimization.
- Cross-platform testing.
- Export quality testing.
- Security audit.
- Application packaging.
- Release automation.

---

## 20. Final Engineering Principles

Always prioritize these principles:

1. Correctness over speed.
2. Maintainability over unnecessary complexity.
3. Reusability over duplicated code.
4. User experience over technical decoration.
5. Original media preservation.
6. Reliable rendering and export.
7. Correct Khmer text rendering.
8. Secure file processing.
9. Efficient resource management.
10. Incremental development.

**The ultimate goal is to build a reliable, professional, cross-platform video editing application with powerful AI assistance, not simply a collection of FFmpeg commands wrapped in a UI.**
