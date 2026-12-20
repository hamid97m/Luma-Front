import type { FaceCheckCode, FacePose } from '../../types.js'

export const POSES: FacePose[] = ['front', 'left', 'right']
const FRONT_ONLY: FacePose[] = ['front']

/** The selfies a check asks for: only the blocking check an admin required
 *  keeps the head turns; signup and the voluntary check take one front selfie
 *  (the server decides the same way — backend faceVerify/decide.ts posesFor). */
export const posesFor = (mode: 'gate' | 'signup' | 'verify'): FacePose[] => (mode === 'gate' ? POSES : FRONT_ONLY)

/** Longest side of a captured selfie, and its JPEG quality (~100 KB). */
export const CAPTURE_MAX_SIDE = 960
export const CAPTURE_QUALITY = 0.85

export type CameraFailure = 'unsupported' | 'denied' | 'failed'

export class CameraError extends Error {
  constructor(readonly reason: CameraFailure) {
    super(`camera_${reason}`)
  }
}

/** Opens the front camera. Rejects with a CameraError: `unsupported` when the
 *  WebView has no getUserMedia (old Telegram), `denied` when the user or OS
 *  refused permission, `failed` for anything else (camera busy, …). */
export async function openFrontCamera(): Promise<MediaStream> {
  const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined
  if (!md || typeof md.getUserMedia !== 'function') throw new CameraError('unsupported')
  try {
    return await md.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 960 } },
      audio: false,
    })
  } catch (err) {
    const name = (err as { name?: string } | null)?.name
    if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
      throw new CameraError('denied')
    }
    throw new CameraError('failed')
  }
}

export function stopStream(stream: MediaStream | null): void {
  stream?.getTracks().forEach((track) => track.stop())
}

/** Draws the current (un-mirrored) video frame, longest side ≤ 960 px, as a
 *  JPEG data URL. Null when the video has no frame yet. */
export function captureFrame(video: HTMLVideoElement): string | null {
  const vw = video.videoWidth
  const vh = video.videoHeight
  if (!vw || !vh) return null
  const scale = Math.min(1, CAPTURE_MAX_SIDE / Math.max(vw, vh))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(vw * scale)
  canvas.height = Math.round(vh * scale)
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
  const url = canvas.toDataURL('image/jpeg', CAPTURE_QUALITY)
  return url.startsWith('data:image/') ? url : null
}

/** `data:image/jpeg;base64,XXXX` → `XXXX` (the API wants bare base64). */
export function stripDataUrl(url: string): string {
  const i = url.indexOf(',')
  return i >= 0 ? url.slice(i + 1) : url
}

const CHECK_CODES: ReadonlySet<string> = new Set<FaceCheckCode>([
  'no_face', 'multiple_faces', 'face_too_small', 'not_frontal', 'not_turned', 'same_side',
])

export type SubmitFailure =
  | { kind: 'check'; code: FaceCheckCode; pose: FacePose | null }
  | { kind: 'inReview' }
  | { kind: 'notRequired' }
  | { kind: 'rateLimited' }
  | { kind: 'other' }

/** Reads a failed POST /face-verification (request() throws Error(bodyText) + status). */
export function faceSubmitError(err: unknown): SubmitFailure {
  const status = (err as { status?: number } | null)?.status
  let body: { error?: string; code?: string; pose?: string } = {}
  try {
    body = JSON.parse(err instanceof Error ? err.message : '') ?? {}
  } catch { /* not JSON */ }
  if (status === 429) return { kind: 'rateLimited' }
  if (status === 409 && body.error === 'already_in_review') return { kind: 'inReview' }
  if (status === 409 && body.error === 'not_required') return { kind: 'notRequired' }
  if (status === 422 && body.error === 'face_check_failed' && body.code && CHECK_CODES.has(body.code)) {
    const pose = POSES.includes(body.pose as FacePose) ? (body.pose as FacePose) : null
    return { kind: 'check', code: body.code as FaceCheckCode, pose }
  }
  return { kind: 'other' }
}

/** Which step to restart at after a failed check. */
export function restartPose(code: FaceCheckCode, pose: FacePose | null): FacePose {
  if (code === 'not_frontal') return 'front'
  if (code === 'same_side') return 'left'
  return pose ?? 'front'
}
