import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'

vi.mock('../src/telegram.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/telegram.js')>()),
  haptic: { impact: vi.fn(), notification: vi.fn(), selection: vi.fn() },
}))

import { MyProfile } from '../src/screens/MyProfile.js'
import { VerifyFlowOverlay } from '../src/components/verified/VerifyFlowOverlay.js'
import { api } from '../src/api.js'
import { useAuthStore, useVerifyStore } from '../src/store.js'
import { t } from '../src/i18n.js'

const PROFILE = {
  id: 'u1', name: 'Ali', age: 25, gender: 'man' as const, looking_for: 'women' as const,
  bio: null, interests: [], location: null,
  icebreaker_prompt: null, icebreaker_answer: null,
  is_active: true, photos: [], setupComplete: true,
}
type FV = 'verified' | 'review' | 'none'
const withState = (faceVerification?: FV) => ({ ...PROFILE, ...(faceVerification && { faceVerification }) })

async function mount(faceVerification?: FV) {
  vi.mocked(api.profile.get).mockResolvedValue(withState(faceVerification) as never)
  render(<><MyProfile onOpenSupport={vi.fn()} /><VerifyFlowOverlay /></>)
  await waitFor(() => expect(screen.getByText(t.profile.title)).toBeInTheDocument())
  await waitFor(() => expect(useAuthStore.getState().user).not.toBeNull())
}

describe('MyProfile verified-badge row', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useAuthStore.setState({ user: null })
    useVerifyStore.setState({ open: false })
  })

  it('renders nothing when the backend sends no state', async () => {
    await mount()
    expect(screen.queryByTestId('verify-cta')).not.toBeInTheDocument()
    expect(screen.queryByTestId('verify-review')).not.toBeInTheDocument()
    expect(screen.queryByTestId('verify-own')).not.toBeInTheDocument()
  })

  it('none → call to action that opens the verify flow', async () => {
    await mount('none')
    expect(screen.getByText(t.verified.ctaSub)).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('verify-cta'))
    expect(useVerifyStore.getState().open).toBe(true)
    // The voluntary flow: its own copy, no "we check everyone" line.
    expect(await screen.findByText(t.verified.flowBody)).toBeInTheDocument()
    expect(screen.queryByText(t.faceVerify.everyoneChecked)).not.toBeInTheDocument()
    expect(screen.getByText(t.faceVerify.privacy)).toBeInTheDocument()
  })

  it('review → a calm row that is not a button', async () => {
    await mount('review')
    const row = screen.getByTestId('verify-review')
    expect(row).toHaveTextContent(t.verified.reviewRowTitle)
    expect(row.tagName).not.toBe('BUTTON')
    expect(screen.queryByTestId('verify-cta')).not.toBeInTheDocument()
  })

  it('verified → row opens the own explanation, without a "get verified" button', async () => {
    await mount('verified')
    fireEvent.click(screen.getByTestId('verify-own'))
    expect(screen.getByText(t.verified.sheetBodyOwn)).toBeInTheDocument()
    expect(screen.getByText(t.verified.sheetOwnNote)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: t.verified.sheetCta })).not.toBeInTheDocument()
  })

  it('follows the store when the verify flow refreshes the profile', async () => {
    await mount('none')
    act(() => useAuthStore.getState().setUser(withState('verified') as never))
    expect(screen.getByTestId('verify-own')).toBeInTheDocument()
    expect(screen.queryByTestId('verify-cta')).not.toBeInTheDocument()
  })
})

describe('VerifyFlowOverlay outcomes', () => {
  const stop = vi.fn()
  const STREAM = { getTracks: () => [{ stop }] } as unknown as MediaStream
  const reload = vi.fn()
  const originalLocation = window.location
  const httpError = (status: number, body: unknown) => Object.assign(new Error(JSON.stringify(body)), { status })

  beforeEach(() => {
    vi.clearAllMocks()
    useAuthStore.setState({ user: withState('none') as never })
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn(() => Promise.resolve(STREAM)) } })
    Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', { configurable: true, get: () => 1280 })
    Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', { configurable: true, get: () => 960 })
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ({ drawImage: vi.fn() })) as never
    HTMLCanvasElement.prototype.toDataURL = vi.fn(() => 'data:image/jpeg;base64,SHOT') as never
    Object.defineProperty(window, 'location', { configurable: true, value: { ...originalLocation, reload } })
  })
  afterEach(() => {
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined })
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation })
  })

  async function runFlow() {
    render(<VerifyFlowOverlay />)
    act(() => useVerifyStore.getState().start())
    fireEvent.click(await screen.findByRole('button', { name: t.faceVerify.start }))
    await screen.findByTestId('face-camera')
    await waitFor(() => expect(screen.getByRole('button', { name: t.faceVerify.capture })).not.toBeDisabled())
    for (const label of [t.faceVerify.send]) { // the voluntary check takes one front selfie
      fireEvent.click(screen.getByRole('button', { name: t.faceVerify.capture }))
      fireEvent.click(screen.getByRole('button', { name: label }))
    }
  }

  it('closed until started', () => {
    useVerifyStore.setState({ open: false })
    render(<VerifyFlowOverlay />)
    expect(screen.queryByTestId('verify-overlay')).not.toBeInTheDocument()
  })

  it('passed → confirmation, profile refreshed into the store, done closes', async () => {
    vi.mocked(api.faceVerification.submit).mockResolvedValue({ status: 'passed' })
    vi.mocked(api.profile.get).mockResolvedValue(withState('verified') as never)
    await runFlow()
    expect(await screen.findByText(t.verified.passedTitle)).toBeInTheDocument()
    await waitFor(() => expect(useAuthStore.getState().user?.faceVerification).toBe('verified'))
    fireEvent.click(screen.getByRole('button', { name: t.verified.done }))
    expect(useVerifyStore.getState().open).toBe(false)
    expect(screen.queryByTestId('verify-overlay')).not.toBeInTheDocument()
    expect(reload).not.toHaveBeenCalled()
  })

  it('review and 409 already_in_review → "we are reviewing it"', async () => {
    vi.mocked(api.faceVerification.submit).mockResolvedValue({ status: 'review' })
    vi.mocked(api.profile.get).mockResolvedValue(withState('review') as never)
    await runFlow()
    expect(await screen.findByText(t.verified.reviewBody)).toBeInTheDocument()
    await waitFor(() => expect(useAuthStore.getState().user?.faceVerification).toBe('review'))
  })

  it('409 not_required (already verified) → closes and refreshes', async () => {
    vi.mocked(api.faceVerification.submit).mockRejectedValue(httpError(409, { error: 'not_required' }))
    vi.mocked(api.profile.get).mockResolvedValue(withState('verified') as never)
    await runFlow()
    await waitFor(() => expect(useVerifyStore.getState().open).toBe(false))
    await waitFor(() => expect(useAuthStore.getState().user?.faceVerification).toBe('verified'))
  })

  it('photo_required → reload (the paused screen asks for the own photo)', async () => {
    vi.mocked(api.faceVerification.submit).mockResolvedValue({ status: 'photo_required' })
    await runFlow()
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
  })
})
