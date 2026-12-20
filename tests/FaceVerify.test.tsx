import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'

vi.mock('../src/api.ts', () => ({
  onAccountPaused: () => () => {},
  api: {
    faceVerification: { status: vi.fn(), submit: vi.fn() },
  },
}))
vi.mock('../src/telegram.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/telegram.js')>()),
  haptic: { impact: vi.fn(), notification: vi.fn(), selection: vi.fn() },
}))

import { FaceVerify } from '../src/screens/FaceVerify.js'
import { FaceCheckFlow } from '../src/components/faceVerify/FaceCheckFlow.js'
import { api } from '../src/api.js'
import { haptic } from '../src/telegram.js'
import { t } from '../src/i18n.js'

const stop = vi.fn()
const STREAM = { getTracks: () => [{ stop }] } as unknown as MediaStream
let shotNo = 0
const reload = vi.fn()
const originalLocation = window.location

function setGetUserMedia(impl: (() => Promise<MediaStream>) | undefined) {
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: impl ? { getUserMedia: vi.fn(impl) } : undefined,
  })
}

function httpError(status: number, body: unknown) {
  return Object.assign(new Error(JSON.stringify(body)), { status })
}

const status = (state: 'none' | 'review' | 'rejected') =>
  vi.mocked(api.faceVerification.status).mockResolvedValue({ required: true, state, verifiedAt: null })

async function startCamera() {
  fireEvent.click(await screen.findByRole('button', { name: t.faceVerify.start }))
  await screen.findByTestId('face-camera')
  await waitFor(() => expect(screen.getByRole('button', { name: t.faceVerify.capture })).not.toBeDisabled())
}

function captureAndNext(label: string = t.faceVerify.next) {
  fireEvent.click(screen.getByRole('button', { name: t.faceVerify.capture }))
  fireEvent.click(screen.getByRole('button', { name: label }))
}

async function takeAll() {
  captureAndNext(); captureAndNext(); captureAndNext(t.faceVerify.send)
}

const activeChip = () => document.querySelector('[aria-current="step"]')?.getAttribute('aria-label') ?? ''

describe('FaceVerify screen', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    shotNo = 0
    setGetUserMedia(() => Promise.resolve(STREAM))
    Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', { configurable: true, get: () => 1280 })
    Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', { configurable: true, get: () => 960 })
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ({ drawImage: vi.fn() })) as never
    HTMLCanvasElement.prototype.toDataURL = vi.fn(() => `data:image/jpeg;base64,SHOT${++shotNo}`) as never
    Object.defineProperty(window, 'location', { configurable: true, value: { ...originalLocation, reload } })
  })
  afterEach(() => {
    setGetUserMedia(undefined)
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation })
  })

  it('status review → waiting screen, no camera', async () => {
    status('review')
    render(<FaceVerify />)
    expect(await screen.findByText(t.faceVerify.reviewTitle)).toBeInTheDocument()
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled()
  })

  it('waiting screen asks again and reloads once the check is over (or the new photo was refused)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      status('review')
      render(<FaceVerify />)
      expect(await screen.findByText(t.faceVerify.reviewTitle)).toBeInTheDocument()
      await vi.advanceTimersByTimeAsync(5000)
      expect(reload).not.toHaveBeenCalled()
      vi.mocked(api.faceVerification.status).mockResolvedValue({ required: true, state: 'review', verifiedAt: null, photoMismatch: true })
      await vi.advanceTimersByTimeAsync(5000)
      expect(reload).toHaveBeenCalledTimes(1)
      vi.mocked(api.faceVerification.status).mockResolvedValue({ required: false, state: 'none', verifiedAt: 'x' })
      await vi.advanceTimersByTimeAsync(5000)
      expect(reload).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('status rejected → intro with the "not accepted" note, privacy copy and the trust line', async () => {
    status('rejected')
    render(<FaceVerify />)
    expect(await screen.findByText(t.faceVerify.rejectedNote)).toBeInTheDocument()
    expect(screen.getByText(t.faceVerify.privacy)).toBeInTheDocument()
    expect(screen.getByText(t.faceVerify.everyoneChecked)).toBeInTheDocument()
  })

  it('takes front/left/right with the front camera and submits ≤960px JPEGs as bare base64', async () => {
    status('none')
    vi.mocked(api.faceVerification.submit).mockResolvedValue({ status: 'passed' })
    render(<FaceVerify />)
    await startCamera()

    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledWith(
      expect.objectContaining({ video: expect.objectContaining({ facingMode: 'user' }) }),
    )
    expect(activeChip()).toContain(t.faceVerify.poseFront)
    expect(screen.getByText(t.faceVerify.instructionFront)).toBeInTheDocument()

    // Capture → preview with retake / next; retake goes back to live.
    fireEvent.click(screen.getByRole('button', { name: t.faceVerify.capture }))
    expect(haptic.impact).toHaveBeenCalled()
    expect(screen.getByTestId('face-shot-preview')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: t.faceVerify.retake }))
    expect(screen.queryByTestId('face-shot-preview')).not.toBeInTheDocument()

    captureAndNext() // front = SHOT2
    expect(activeChip()).toContain(t.faceVerify.poseLeft)
    expect(screen.getByTestId('face-arrow-left')).toBeInTheDocument()
    captureAndNext() // left = SHOT3
    expect(activeChip()).toContain(t.faceVerify.poseRight)
    expect(screen.getByTestId('face-arrow-right')).toBeInTheDocument()
    captureAndNext(t.faceVerify.send) // right = SHOT4

    await waitFor(() => expect(api.faceVerification.submit).toHaveBeenCalledWith({
      front: 'SHOT2', left: 'SHOT3', right: 'SHOT4',
    }))
    await waitFor(() => expect(reload).toHaveBeenCalled())
    expect(stop).toHaveBeenCalled()
    expect(vi.mocked(HTMLCanvasElement.prototype.toDataURL).mock.calls[0]).toEqual(['image/jpeg', 0.85])
    const canvas = vi.mocked(HTMLCanvasElement.prototype.toDataURL).mock.contexts[0] as HTMLCanvasElement
    expect([canvas.width, canvas.height]).toEqual([960, 720])
  })

  it.each(['signup', 'verify'] as const)('%s takes one front selfie: no head turns, no progress, only `front` is sent', async (mode) => {
    vi.mocked(api.faceVerification.submit)
      .mockRejectedValueOnce(httpError(422, { error: 'face_check_failed', code: 'no_face', pose: 'front' }))
      .mockResolvedValueOnce({ status: 'captured' })
    const onOutcome = vi.fn()
    render(<FaceCheckFlow mode={mode} onOutcome={onOutcome} />)
    // The intro doesn't list the three poses.
    expect(screen.queryByText(t.faceVerify.poseLeft)).not.toBeInTheDocument()
    await startCamera()
    expect(screen.getByText(t.faceVerify.instructionFront)).toBeInTheDocument()
    expect(activeChip()).toContain(t.faceVerify.poseFront)

    // The first shot is already the last one.
    captureAndNext(t.faceVerify.send)
    await waitFor(() => expect(api.faceVerification.submit).toHaveBeenCalledWith({ front: 'SHOT1' }))
    // A refused shot is retaken on the same (only) step.
    expect(await screen.findByText(t.faceVerify.errors.no_face)).toBeInTheDocument()
    expect(screen.queryByTestId('face-arrow-left')).not.toBeInTheDocument()
    captureAndNext(t.faceVerify.send)
    await waitFor(() => expect(api.faceVerification.submit).toHaveBeenLastCalledWith({ front: 'SHOT2' }))
    await waitFor(() => expect(onOutcome).toHaveBeenCalledWith('captured'))
  })

  it('review result → waiting screen and camera stopped', async () => {
    status('none')
    vi.mocked(api.faceVerification.submit).mockResolvedValue({ status: 'review' })
    render(<FaceVerify />)
    await startCamera()
    await takeAll()
    expect(await screen.findByText(t.faceVerify.reviewTitle)).toBeInTheDocument()
    expect(stop).toHaveBeenCalled()
    expect(reload).not.toHaveBeenCalled()
  })

  it('422 not_turned on the right shot → message, retake only the right pose', async () => {
    status('none')
    vi.mocked(api.faceVerification.submit)
      .mockRejectedValueOnce(httpError(422, { error: 'face_check_failed', code: 'not_turned', pose: 'right' }))
      .mockResolvedValueOnce({ status: 'review' })
    render(<FaceVerify />)
    await startCamera()
    await takeAll()

    expect(await screen.findByText(t.faceVerify.errors.not_turned)).toBeInTheDocument()
    expect(activeChip()).toContain(t.faceVerify.poseRight)
    captureAndNext(t.faceVerify.send) // SHOT4
    await waitFor(() => expect(api.faceVerification.submit).toHaveBeenLastCalledWith({
      front: 'SHOT1', left: 'SHOT2', right: 'SHOT4',
    }))
  })

  it('422 same_side → restarts at the side steps; not_frontal → restarts at front', async () => {
    status('none')
    vi.mocked(api.faceVerification.submit)
      .mockRejectedValueOnce(httpError(422, { error: 'face_check_failed', code: 'same_side' }))
      .mockRejectedValueOnce(httpError(422, { error: 'face_check_failed', code: 'not_frontal', pose: 'front' }))
    render(<FaceVerify />)
    await startCamera()
    await takeAll()

    expect(await screen.findByText(t.faceVerify.errors.same_side)).toBeInTheDocument()
    expect(activeChip()).toContain(t.faceVerify.poseLeft)
    captureAndNext(); captureAndNext(t.faceVerify.send)

    expect(await screen.findByText(t.faceVerify.errors.not_frontal)).toBeInTheDocument()
    expect(activeChip()).toContain(t.faceVerify.poseFront)
  })

  it('429 → try-later message; retry that hits 409 already_in_review → waiting screen', async () => {
    status('none')
    vi.mocked(api.faceVerification.submit).mockRejectedValueOnce(httpError(429, { error: 'rate_limited' }))
    render(<FaceVerify />)
    await startCamera()
    await takeAll()
    expect(await screen.findByText(t.faceVerify.tooMany)).toBeInTheDocument()

    vi.mocked(api.faceVerification.submit).mockRejectedValueOnce(httpError(409, { error: 'already_in_review' }))
    fireEvent.click(screen.getByRole('button', { name: t.faceVerify.retry }))
    expect(await screen.findByText(t.faceVerify.reviewTitle)).toBeInTheDocument()
  })

  it('no getUserMedia (old Telegram) → "update Telegram" screen, no retry, no file input', async () => {
    status('none')
    setGetUserMedia(undefined)
    render(<FaceVerify />)
    fireEvent.click(await screen.findByRole('button', { name: t.faceVerify.start }))
    expect(await screen.findByText(t.faceVerify.unsupportedTitle)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: t.faceVerify.retry })).not.toBeInTheDocument()
    expect(document.querySelector('input[type="file"]')).toBeNull()
  })

  it('permission denied → allow-camera message, retry reopens the camera', async () => {
    status('none')
    const gum = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('denied'), { name: 'NotAllowedError' }))
      .mockResolvedValueOnce(STREAM)
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: gum } })
    render(<FaceVerify />)
    fireEvent.click(await screen.findByRole('button', { name: t.faceVerify.start }))
    expect(await screen.findByText(t.faceVerify.deniedTitle)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: t.faceVerify.retry }))
    expect(await screen.findByTestId('face-camera')).toBeInTheDocument()
    expect(gum).toHaveBeenCalledTimes(2)
  })

  it('other camera errors → generic camera error with retry', async () => {
    status('none')
    setGetUserMedia(() => Promise.reject(Object.assign(new Error('busy'), { name: 'NotReadableError' })))
    render(<FaceVerify />)
    fireEvent.click(await screen.findByRole('button', { name: t.faceVerify.start }))
    expect(await screen.findByText(t.faceVerify.cameraErrorTitle)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: t.faceVerify.retry })).toBeInTheDocument()
  })

  it('stops the camera on unmount', async () => {
    status('none')
    const { unmount } = render(<FaceVerify />)
    await startCamera()
    unmount()
    expect(stop).toHaveBeenCalled()
  })
})
