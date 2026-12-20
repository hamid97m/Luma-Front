import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { api } from '../../api.js'
import { t } from '../../i18n.js'
import { haptic, needsInPageBack } from '../../telegram.js'
import { Button, Icon, type IconName } from '../ui'
import type { FaceCheckCode, FacePose } from '../../types.js'
import { CameraView, poseLabel } from './CameraView.js'
import {
  CameraError,
  type CameraFailure,
  captureFrame,
  faceSubmitError,
  openFrontCamera,
  posesFor,
  restartPose,
  stopStream,
  stripDataUrl,
} from './camera.js'

export type FaceCheckOutcome = 'passed' | 'review' | 'captured' | 'photo_required' | 'inReview' | 'notRequired'

interface Props {
  /** `gate`: the blocking full-screen check. `signup`: an onboarding step
   *  (welcome copy, laid out inside the step's content area). `verify`: the
   *  voluntary check for the verified badge (gate layout, its own copy). */
  mode: 'gate' | 'signup' | 'verify'
  /** The latest attempt was rejected by an admin — show a note on the intro. */
  rejectedBefore?: boolean
  /** Server answered: 200 status, or a 409 (already in review / not required). */
  onOutcome: (outcome: FaceCheckOutcome) => void
  /** `verify` only: the check is optional, so its non-camera screens can be left. */
  onClose?: () => void
  // Funnel hooks (signup telemetry).
  onCameraError?: (reason: CameraFailure) => void
  onSubmit?: () => void
  onRejected?: (code: FaceCheckCode) => void
}

type Phase =
  | { kind: 'intro' }
  | { kind: 'camera' }
  | { kind: 'cameraError'; reason: CameraFailure }
  | { kind: 'submitting' }
  | { kind: 'submitFailed'; message: string }

type Shots = Partial<Record<FacePose, string>>

// Intro → live selfies in an oval guide → submit: one front selfie for signup
// and the voluntary check, front / left / right for the blocking check
// (posesFor). Shared by the FaceVerify screen and the onboarding step.
export function FaceCheckFlow({ mode, rejectedBefore = false, onOutcome, onClose, onCameraError, onSubmit, onRejected }: Props) {
  const [phase, setPhase] = useState<Phase>({ kind: 'intro' })
  const [poseIdx, setPoseIdx] = useState(0)
  const [shots, setShots] = useState<Shots>({})
  const [pending, setPending] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [stream, setStream] = useState<MediaStream | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const mounted = useRef(true)

  const releaseCamera = useCallback(() => {
    stopStream(streamRef.current)
    streamRef.current = null
    setStream(null)
  }, [])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      stopStream(streamRef.current)
      streamRef.current = null
    }
  }, [])

  const startCamera = useCallback(async () => {
    setPhase({ kind: 'camera' })
    if (streamRef.current) { setStream(streamRef.current); return }
    try {
      const s = await openFrontCamera()
      if (!mounted.current) { stopStream(s); return }
      streamRef.current = s
      setStream(s)
    } catch (err) {
      if (!mounted.current) return
      const reason = err instanceof CameraError ? err.reason : 'failed'
      onCameraError?.(reason)
      setPhase({ kind: 'cameraError', reason })
    }
  }, [onCameraError])

  const poses = posesFor(mode)
  const pose = poses[poseIdx]
  const isLast = poseIdx === poses.length - 1

  function onCapture() {
    const video = videoRef.current
    if (!video) return
    const shot = captureFrame(video)
    if (!shot) return
    haptic.impact('medium')
    setNotice(null)
    setPending(shot)
  }

  function onRetake() {
    haptic.selection()
    setPending(null)
  }

  function onNext() {
    if (!pending) return
    const next = { ...shots, [pose]: pending }
    setShots(next)
    setPending(null)
    if (isLast) void submit(next)
    else setPoseIdx(poseIdx + 1)
  }

  async function submit(all: Shots) {
    const front = all.front
    if (!front || poses.some((p) => !all[p])) return
    setPhase({ kind: 'submitting' })
    onSubmit?.()
    try {
      const res = await api.faceVerification.submit({
        front: stripDataUrl(front),
        ...(all.left && poses.includes('left') ? { left: stripDataUrl(all.left) } : {}),
        ...(all.right && poses.includes('right') ? { right: stripDataUrl(all.right) } : {}),
      })
      if (!mounted.current) return
      haptic.notification('success')
      releaseCamera()
      onOutcome(res.status)
    } catch (err) {
      if (!mounted.current) return
      const failure = faceSubmitError(err)
      switch (failure.kind) {
        case 'check': {
          haptic.notification('error')
          onRejected?.(failure.code)
          const from = Math.max(0, poses.indexOf(restartPose(failure.code, failure.pose)))
          // Keep the shots before the failing pose; retake from there on.
          const kept: Shots = {}
          poses.slice(0, from).forEach((p) => { if (all[p]) kept[p] = all[p] })
          setShots(kept)
          setPoseIdx(from)
          setNotice(t.faceVerify.errors[failure.code])
          void startCamera()
          return
        }
        case 'inReview':
        case 'notRequired':
          releaseCamera()
          onOutcome(failure.kind)
          return
        case 'rateLimited':
          setPhase({ kind: 'submitFailed', message: t.faceVerify.tooMany })
          return
        default:
          setPhase({ kind: 'submitFailed', message: t.faceVerify.submitError })
      }
    }
  }

  if (phase.kind === 'camera') {
    return (
      <CameraView
        videoRef={videoRef}
        stream={stream}
        pose={pose}
        poses={poses}
        done={shots}
        pending={pending}
        notice={notice}
        isLast={isLast}
        onCapture={onCapture}
        onRetake={onRetake}
        onNext={onNext}
      />
    )
  }

  if (phase.kind === 'submitting') {
    return (
      <FaceMessage icon="shield" title={t.faceVerify.submitting}>
        <div className="w-8 h-8 rounded-full border-[3px] border-primary border-t-transparent animate-spin" role="status" />
      </FaceMessage>
    )
  }

  // Telegram draws its own back button; on the plain web the optional check
  // needs a visible way out.
  const closeButton = onClose && needsInPageBack() && (
    <button
      type="button"
      onClick={onClose}
      aria-label={t.aria.close}
      className="absolute top-3 start-3 z-10 w-10 h-10 rounded-full bg-surface text-txt2 flex items-center justify-center"
    >
      <Icon name="x" size={20} />
    </button>
  )

  if (phase.kind === 'submitFailed') {
    return (
      <div className="relative h-full">
        {closeButton}
        <FaceMessage icon="alert-triangle" title={phase.message}>
          <Button icon="refresh" onClick={() => void submit(shots)}>{t.faceVerify.retry}</Button>
        </FaceMessage>
      </div>
    )
  }

  if (phase.kind === 'cameraError') {
    const { reason } = phase
    const title = reason === 'unsupported' ? t.faceVerify.unsupportedTitle
      : reason === 'denied' ? t.faceVerify.deniedTitle : t.faceVerify.cameraErrorTitle
    const body = reason === 'unsupported' ? t.faceVerify.unsupportedBody
      : reason === 'denied' ? t.faceVerify.deniedBody : t.faceVerify.cameraErrorBody
    return (
      <div className="relative h-full">
        {closeButton}
        <FaceMessage icon={reason === 'unsupported' ? 'refresh' : 'camera'} title={title} body={body}>
          {/* Old Telegram has no camera API at all — retrying can't help, only an update. */}
          {reason !== 'unsupported' && (
            <Button icon="refresh" onClick={() => void startCamera()}>{t.faceVerify.retry}</Button>
          )}
        </FaceMessage>
      </div>
    )
  }

  const signup = mode === 'signup'
  const verify = mode === 'verify'
  const details = (
    <>
      {rejectedBefore && !verify && (
        <p role="alert" className="w-full text-[13px] leading-relaxed rounded-m3-md bg-error-container text-error px-4 py-3">
          {t.faceVerify.rejectedNote}
        </p>
      )}
      <p className="text-[14px] text-txt2 leading-relaxed">{signup ? t.faceVerify.signupBody : verify ? t.verified.flowBody : t.faceVerify.introBody}</p>
      {poses.length > 1 && (
        <div className="flex gap-2" aria-hidden="true">
          {poses.map((p, i) => (
            <span key={p} className="inline-flex items-center gap-1 h-8 px-3 rounded-full bg-surface text-txt2 text-[13px] font-medium">
              <span className="text-primary">{i + 1}</span>
              {poseLabel(p)}
            </span>
          ))}
        </div>
      )}
      <div className="w-full flex gap-3 items-start text-start rounded-m3-lg bg-surface px-4 py-3">
        <Icon name="lock" size={20} className="text-primary flex-none mt-0.5" />
        <p className="text-[13px] text-txt2 leading-relaxed">{t.faceVerify.privacy}</p>
      </div>
      <p className="text-[12px] text-txt3">{t.faceVerify.tips}</p>
    </>
  )
  const footer = (
    <>
      <Button block size="lg" icon="camera" onClick={() => void startCamera()}>
        {t.faceVerify.start}
      </Button>
      {!verify && (
        <p className="inline-flex items-center gap-1.5 text-[12px] text-txt3 leading-relaxed">
          <Icon name="shield" size={14} className="text-primary flex-none" />
          {t.faceVerify.everyoneChecked}
        </p>
      )}
    </>
  )

  if (signup) {
    // Inside the onboarding step body: same heading style as the other steps.
    return (
      <div className="flex flex-col gap-5">
        <h2 className="text-[28px] font-medium leading-tight text-txt">{t.faceVerify.signupTitle}</h2>
        <div className="flex flex-col items-start gap-4">{details}</div>
        <div className="flex flex-col items-center gap-3 pt-2 pb-6">{footer}</div>
      </div>
    )
  }

  return (
    <div className="relative flex flex-col h-full overflow-y-auto bg-bg text-txt">
      {closeButton}
      <div className="flex-1 flex flex-col items-center justify-center gap-4 px-6 py-8 text-center max-w-[420px] mx-auto w-full">
        <div className="w-[72px] h-[72px] rounded-m3-lg bg-primary-container flex items-center justify-center">
          <Icon name="camera" size={32} className="text-primary" />
        </div>
        <h1 className="text-[24px] font-medium">{verify ? t.verified.flowTitle : t.faceVerify.introTitle}</h1>
        {details}
      </div>
      <div className="flex-none flex flex-col items-center gap-3 px-6 pb-[max(20px,env(safe-area-inset-bottom),var(--native-safe-bottom))] max-w-[420px] mx-auto w-full">
        {footer}
      </div>
    </div>
  )
}

/** Icon + title (+ body, + action) — the flow's non-camera states and the waiting screen. */
export function FaceMessage({ icon, title, body, children }: { icon: IconName; title: string; body?: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center h-full min-h-[320px] gap-4 px-8 text-center bg-bg text-txt">
      <div className="w-[72px] h-[72px] rounded-m3-lg bg-primary-container flex items-center justify-center">
        <Icon name={icon} size={32} className="text-primary" />
      </div>
      <h1 className="text-[22px] font-medium">{title}</h1>
      {body && <p className="text-[14px] text-txt2 leading-relaxed">{body}</p>}
      {children && <div className="mt-2">{children}</div>}
    </div>
  )
}
