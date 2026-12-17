import { useEffect, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { t } from '../../i18n.js'
import { Icon } from '../ui'
import type { FacePose } from '../../types.js'
import { POSES } from './camera.js'

interface Props {
  videoRef: RefObject<HTMLVideoElement>
  stream: MediaStream | null
  pose: FacePose
  done: Partial<Record<FacePose, unknown>>
  /** Data URL of the shot awaiting retake/next; null while live. */
  pending: string | null
  notice: string | null
  isLast: boolean
  onCapture: () => void
  onRetake: () => void
  onNext: () => void
}

export const poseLabel = (pose: FacePose) =>
  pose === 'front' ? t.faceVerify.poseFront : pose === 'left' ? t.faceVerify.poseLeft : t.faceVerify.poseRight

export const poseInstruction = (pose: FacePose) =>
  pose === 'front' ? t.faceVerify.instructionFront : pose === 'left' ? t.faceVerify.instructionLeft : t.faceVerify.instructionRight

// Live front camera with an oval face guide. The preview (and the shot
// preview) is mirrored like a mirror; the captured frame itself is not.
export function CameraView({ videoRef, stream, pose, done, pending, notice, isLast, onCapture, onRetake, onNext }: Props) {
  useEffect(() => {
    const video = videoRef.current
    if (!video || !stream) return
    video.srcObject = stream
    try {
      void video.play?.()?.catch?.(() => { /* autoPlay covers it */ })
    } catch { /* not implemented (jsdom) */ }
  }, [stream, videoRef])

  const mirror = { transform: 'scaleX(-1)' }
  // Physical direction: in the mirrored preview, turning your head to your
  // left moves your face toward the screen's left edge (RTL doesn't change that).
  const arrow = pose === 'left' ? 'arrow-left' : pose === 'right' ? 'arrow-right' : null

  // Portalled: the onboarding step wrapper keeps a transform (fade-up), which
  // would pin a position:fixed child to the step instead of the viewport.
  return createPortal(
    <div className="fixed inset-0 z-40 flex flex-col bg-black text-white" data-testid="face-camera">
      <div className="relative flex-1 overflow-hidden">
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          className="absolute inset-0 w-full h-full object-cover"
          style={mirror}
        />
        {pending && (
          <img
            src={pending}
            alt=""
            className="absolute inset-0 w-full h-full object-cover"
            style={mirror}
            data-testid="face-shot-preview"
          />
        )}

        {/* Dimmed overlay with an oval cut-out: the oval's huge spread shadow
            darkens everything outside it. */}
        <div
          aria-hidden="true"
          className="absolute left-1/2 top-[48%] -translate-x-1/2 -translate-y-1/2 w-[68%] max-w-[300px] aspect-[3/4] rounded-[50%] border-[3px] pointer-events-none"
          style={{
            boxShadow: '0 0 0 200vmax rgba(0,0,0,0.55)',
            borderColor: pending ? 'var(--pr)' : 'rgba(255,255,255,0.9)',
          }}
        />

        {arrow && !pending && (
          <div
            className={[
              'absolute top-[48%] -translate-y-1/2 animate-pulse',
              pose === 'left' ? 'left-3' : 'right-3',
            ].join(' ')}
            data-testid={`face-arrow-${pose}`}
          >
            <div className="w-12 h-12 rounded-full bg-white/20 flex items-center justify-center">
              <Icon name={arrow} size={28} />
            </div>
          </div>
        )}

        <div className="absolute inset-x-0 top-0 px-4 pt-[max(16px,env(safe-area-inset-top))] flex flex-col items-center gap-3 text-center">
          <div className="flex gap-2">
            {POSES.map((p, i) => {
              const active = p === pose
              const complete = !!done[p] && !active
              return (
                <span
                  key={p}
                  className={[
                    'inline-flex items-center gap-1 h-8 px-3 rounded-full text-[13px] font-medium',
                    active ? 'bg-primary text-white' : complete ? 'bg-white/25 text-white' : 'bg-black/40 text-white/70',
                  ].join(' ')}
                  aria-current={active ? 'step' : undefined}
                >
                  {complete ? <Icon name="check" size={14} /> : <span>{i + 1}</span>}
                  {poseLabel(p)}
                </span>
              )
            })}
          </div>
          <p className="text-[15px] font-medium [text-shadow:0_1px_3px_rgba(0,0,0,0.6)]">{poseInstruction(pose)}</p>
          {notice && (
            <p role="alert" className="text-[13px] leading-relaxed bg-error text-white rounded-m3-md px-3 py-2 max-w-[340px]">
              {notice}
            </p>
          )}
        </div>
      </div>

      <div className="flex-none flex flex-col items-center gap-2 px-6 pt-4 pb-[max(20px,env(safe-area-inset-bottom))]">
        {pending ? (
          <div className="flex w-full max-w-[360px] gap-3">
            <button
              type="button"
              onClick={onRetake}
              className="flex-1 h-12 rounded-full bg-white/15 text-white text-[15px] font-medium inline-flex items-center justify-center gap-2"
            >
              <Icon name="rotate-ccw" size={18} />
              {t.faceVerify.retake}
            </button>
            <button
              type="button"
              onClick={onNext}
              className="flex-1 h-12 rounded-full bg-primary text-white text-[15px] font-medium inline-flex items-center justify-center gap-2"
            >
              {isLast ? t.faceVerify.send : t.faceVerify.next}
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={onCapture}
            disabled={!stream}
            aria-label={t.faceVerify.capture}
            className="w-[72px] h-[72px] rounded-full border-4 border-white flex items-center justify-center disabled:opacity-40 active:scale-95 transition-transform"
          >
            <span className="w-[56px] h-[56px] rounded-full bg-white" />
          </button>
        )}
        <p className="text-[12px] text-white/70 inline-flex items-center gap-1">
          <Icon name="lock" size={12} />
          {t.faceVerify.cameraReminder}
        </p>
      </div>
    </div>,
    document.body,
  )
}
