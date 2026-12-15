import { t } from '../i18n.js'

export type PhotoRejectCode = 'duplicate_photo' | 'photo_previously_removed'

/** The backend's 409 for a photo file that can't be used, or null for any other error. */
export function photoRejectCode(err: unknown): PhotoRejectCode | null {
  if (!(err instanceof Error) || (err as { status?: number }).status !== 409) return null
  try {
    const code = (JSON.parse(err.message) as { error?: unknown } | null)?.error
    return code === 'duplicate_photo' || code === 'photo_previously_removed' ? code : null
  } catch {
    return null
  }
}

export function photoRejectMessage(code: PhotoRejectCode): string {
  return code === 'duplicate_photo' ? t.photoGrid.duplicate : t.photoGrid.previouslyRemoved
}
