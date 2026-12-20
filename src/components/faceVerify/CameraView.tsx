import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { t } from '../../i18n.js'
import { Icon } from '../ui'
import type { FacePose } from '../../types.js'

interface Props {
  videoRef: RefObject<HTMLVideoElement>
  stream: MediaStream | null
  pose: FacePose
  /** The selfies this check asks for, in order (one, or front / left / right). */
  poses: FacePose[]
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
/** Size of the middle area and the oval inside it, kept in sync on resize. */
function useOvalHole(wrapRef: RefObject<HTMLDivElement>, ovalRef: RefObject<HTMLDivElement>) {
  const [hole, setHole] = useState<{ w: number; h: number; cx: number; cy: number; rx: number; ry: number } | null>(null)
  useLayoutEffect(() => {
    const wrap = wrapRef.current
    const oval = ovalRef.current
    if (!wrap || !oval) return
    const measure = () => {
      const a = wrap.getBoundingClientRect()
      const b = oval.getBoundingClientRect()
      if (!a.width || !b.width) return
      setHole({ w: a.width, h: a.height, cx: b.left - a.left + b.width / 2, cy: b.top - a.top + b.height / 2, rx: b.width / 2, ry: b.height / 2 })
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(wrap)
    ro.observe(oval)
    return () => ro.disconnect()
  }, [wrapRef, ovalRef])
  return hole
}

export function CameraView({ videoRef, stream, pose, poses, done, pending, notice, isLast, onCapture, onRetake, onNext }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const ovalRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const video = videoRef.current
    if (!video || !stream) return
    video.srcObject = stream
    try {
      void video.play?.()?.catch?.(() => { /* autoPlay covers it */ })
    } catch { /* not implemented (jsdom) */ }
  }, [stream, videoRef])

  const mirror = { transform: 'scaleX(-1)' }
  const hole = useOvalHole(wrapRef, ovalRef)
  // Physical direction: in the mirrored preview, turning your head to your
  // left moves your face toward the screen's left edge (RTL doesn't change that).
  const side = pose === 'left' ? 'left' : pose === 'right' ? 'right' : null

  // Layout follows common selfie-KYC practice (Onfido / Persona / Veriff):
  // a column — header (progress + animated pose hint + one short line), the
  // oval in the free middle space, controls at the bottom — so text never sits
  // on the face or under Telegram's header (--tg-safe-top covers fullscreen
  // + content insets; env() alone does not).
  // Portalled: the onboarding step wrapper keeps a transform (fade-up), which
  // would pin a position:fixed child to the step instead of the viewport.
  return createPortal(
    <div ref={wrapRef} className="fixed inset-0 z-40 bg-black text-white overflow-hidden" data-testid="face-camera">
      <style>{FACE_KEYFRAMES}</style>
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

      {hole && (
        <svg className="absolute inset-0 w-full h-full pointer-events-none" aria-hidden="true" data-testid="face-dim">
          <path
            fill="rgba(0,0,0,0.66)"
            fillRule="evenodd"
            d={`M0 0H${hole.w}V${hole.h}H0Z M${hole.cx - hole.rx} ${hole.cy} a${hole.rx} ${hole.ry} 0 1 0 ${2 * hole.rx} 0 a${hole.rx} ${hole.ry} 0 1 0 ${-2 * hole.rx} 0Z`}
          />
        </svg>
      )}
      <div className="relative h-full flex flex-col">
        {/* Header */}
        <div
          className="relative z-10 flex-none flex flex-col items-center gap-3 px-4 pb-3 text-center"
          style={{ paddingTop: 'calc(max(var(--tg-safe-top, 0px), env(safe-area-inset-top, 0px)) + 12px)' }}
        >
          {/* Progress: only when there is more than one selfie to take. */}
          <div className={poses.length > 1 ? 'flex gap-2' : 'hidden'} dir="ltr">
            {poses.map((p) => {
              const active = p === pose
              const complete = !!done[p] && !active
              return (
                <span
                  key={p}
                  className={[
                    'h-1.5 w-10 rounded-full transition-colors',
                    active ? 'bg-white' : complete ? 'bg-primary' : 'bg-white/30',
                  ].join(' ')}
                  aria-current={active ? 'step' : undefined}
                  aria-label={poseLabel(p)}
                />
              )
            })}
          </div>
          <FacePoseHint pose={pose} />
          <p className="text-[17px] font-semibold leading-snug">{poseInstruction(pose)}</p>
          {notice && (
            <p role="alert" className="text-[13px] leading-relaxed bg-error text-white rounded-m3-md px-3 py-2 max-w-[340px]">
              {notice}
            </p>
          )}
        </div>

        {/* Oval: fills the free middle space (dim layer above, full screen). */}
        <div className="relative flex-1 min-h-0 flex items-center justify-center px-8 py-2">
          <div
            ref={ovalRef}
            aria-hidden="true"
            className="relative h-full max-h-[400px] max-w-[300px] aspect-[3/4] rounded-[50%] border-[3px] pointer-events-none transition-colors"
            style={{ borderColor: pending ? 'var(--pr)' : 'rgba(255,255,255,0.95)' }}
          />
          {side && !pending && (
            <div
              className={[
                'absolute z-10 top-1/2 -translate-y-1/2 flex',
                side === 'left' ? 'left-2 flex-row-reverse' : 'right-2',
              ].join(' ')}
              dir="ltr"
              data-face-anim
              style={{ animation: `face-chevron-${side} 1.2s ease-in-out infinite` }}
              data-testid={`face-arrow-${pose}`}
            >
              <Icon name={side === 'left' ? 'chevron-left' : 'chevron-right'} size={30} />
              <Icon name={side === 'left' ? 'chevron-left' : 'chevron-right'} size={30} className="opacity-50 -mx-3" />
            </div>
          )}
        </div>

        {/* Controls */}
        <div
          className="relative z-10 flex-none flex flex-col items-center gap-3 px-6 pt-3"
          style={{ paddingBottom: 'calc(max(var(--tg-safe-bottom, 0px), env(safe-area-inset-bottom, 0px)) + 16px)' }}
        >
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
      </div>
    </div>,
    document.body,
  )
}

const FACE_KEYFRAMES = `
@keyframes face-turn-left { 0%,15% { transform: translateX(0) } 50%,80% { transform: translateX(-9px) } 100% { transform: translateX(0) } }
@keyframes face-turn-right { 0%,15% { transform: translateX(0) } 50%,80% { transform: translateX(9px) } 100% { transform: translateX(0) } }
@keyframes face-breathe { 0%,100% { transform: scale(1) } 50% { transform: scale(1.08) } }
@keyframes face-chevron-left { 0%,100% { transform: translate(0,-50%); opacity: .55 } 50% { transform: translate(-6px,-50%); opacity: 1 } }
@keyframes face-chevron-right { 0%,100% { transform: translate(0,-50%); opacity: .55 } 50% { transform: translate(6px,-50%); opacity: 1 } }
@media (prefers-reduced-motion: reduce) { [data-face-anim] { animation: none !important } }
`

/** Small animated head showing the pose to make: facing forward, or the
 *  features sliding toward the side to turn (screen direction, mirrored view). */
function FacePoseHint({ pose }: { pose: FacePose }) {
  const anim = pose === 'left' ? 'face-turn-left 2s ease-in-out infinite'
    : pose === 'right' ? 'face-turn-right 2s ease-in-out infinite' : undefined
  return (
    <svg
      width="80"
      height="92"
      viewBox="0 0 56 64"
      aria-hidden="true"
      data-testid={`face-hint-${pose}`}
      data-face-anim
      style={{ animation: pose === 'front' ? 'face-breathe 2s ease-in-out infinite' : undefined, transformOrigin: 'center' }}
    >
      <defs>
        <clipPath id="face-hint-clip"><ellipse cx="28" cy="34" rx="19" ry="24" /></clipPath>
      </defs>
      <ellipse cx="28" cy="34" rx="19" ry="24" fill="rgba(255,255,255,0.14)" stroke="white" strokeWidth="2" />
      <path d="M10 26 C 12 8, 44 8, 46 26 C 40 18, 16 18, 10 26 Z" fill="rgba(255,255,255,0.55)" />
      <g clipPath="url(#face-hint-clip)">
        <g data-face-anim style={{ animation: anim }}>
          <circle cx="21" cy="32" r="2.2" fill="white" />
          <circle cx="35" cy="32" r="2.2" fill="white" />
          <path d="M28 34 L26 41 L29 41" fill="none" stroke="white" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M22.5 47 Q28 51 33.5 47" fill="none" stroke="white" strokeWidth="1.8" strokeLinecap="round" />
        </g>
      </g>
    </svg>
  )
}

