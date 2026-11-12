import type { PlatformServices } from '@videoforge/media-engine';
import type { ProjectDocument } from '@videoforge/project-schema';
import { createAppError, err, type Result } from '@videoforge/shared';

/**
 * Minimal Web integration boundary placeholder for Phase 1.
 * Web editing UI, uploads, and cloud rendering belong to Phase 6.
 */
export interface WebBoundaryDescriptor {
  readonly target: 'web';
  readonly servicesReady: boolean;
}

export function getWebIntegrationPlaceholder(
  _services?: Partial<PlatformServices>,
): Result<ProjectDocument> {
  return err(
    createAppError('UNSUPPORTED_FORMAT', 'Web editor is not implemented in Phase 1.', {
      userMessage: 'Web editor support is scheduled for a future phase.',
      recoverable: false,
    }),
  );
}

