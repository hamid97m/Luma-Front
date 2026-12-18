import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, act } from '@testing-library/react'
import { useEffect } from 'react'

vi.mock('../src/api.ts', () => ({
  onAccountPaused: () => () => {},
  api: {
    auth: { verify: vi.fn() },
    profile: { get: vi.fn(), update: vi.fn(), setLocale: vi.fn(() => Promise.resolve({ ok: true })) },
    matches: { list: vi.fn(), unreadCount: vi.fn(() => Promise.resolve({ count: 0 })) },
    likes: { unreadCount: vi.fn(() => Promise.resolve({ count: 0 })) },
    premium: { status: vi.fn(() => Promise.reject(new Error('n/a'))) },
    faceVerification: { status: vi.fn(() => Promise.reject(new Error('n/a'))), submit: vi.fn() },
    referrals: { me: vi.fn(() => Promise.reject(new Error('n/a'))) },
  },
}))
vi.mock('../src/screens/Splash.js', () => ({
  Splash: ({ onDone }: { onDone: () => void }) => {
    useEffect(() => { onDone() }, [])
    return null
  },
}))
vi.mock('../src/telegram.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/telegram.js')>()),
  initTelegram: vi.fn(),
  shouldPromptWriteAccessOnLaunch: vi.fn(() => false),
}))
vi.mock('../src/screens/FaceVerify.js', () => ({ FaceVerify: () => <div data-testid="face-verify" /> }))
vi.mock('../src/screens/Onboarding.js', () => ({
  Onboarding: ({ faceCheck }: { faceCheck?: boolean }) => <div data-testid="onboarding" data-face={String(!!faceCheck)} />,
}))
vi.mock('../src/screens/Discovery.js', () => ({ Discovery: () => <div data-testid="discovery" /> }))
vi.mock('../src/screens/Likes.js', () => ({ Likes: () => null }))
vi.mock('../src/screens/Matches.js', () => ({ Matches: () => null }))
vi.mock('../src/screens/MyProfile.js', () => ({ MyProfile: () => null }))
vi.mock('../src/components/premium/PaywallSheet.js', () => ({ PaywallSheet: () => null }))
vi.mock('../src/components/referrals/InviteSheet.js', () => ({ InviteSheet: () => null }))

import { App } from '../src/App.js'
import { api } from '../src/api.js'
import { t } from '../src/i18n.js'
import { notifyFaceVerificationRequired } from '../src/faceGate.js'

const USER = {
  id: 'me', name: 'Ali', age: 27, gender: 'man', looking_for: 'women',
  bio: null, interests: [], location: 'Tehran', photos: [],
  is_active: true, setupComplete: true, paused: false, locale: 'fa',
}

describe('App face-verification gate', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('routes a signed-in user who must verify their face to FaceVerify', async () => {
    vi.mocked(api.auth.verify).mockResolvedValue({ user: { ...USER, faceVerificationRequired: true } } as never)
    render(<App />)
    await waitFor(() => expect(screen.getByTestId('face-verify')).toBeInTheDocument())
    expect(screen.queryByTestId('discovery')).not.toBeInTheDocument()
  })

  it('a pause wins over the face check', async () => {
    vi.mocked(api.auth.verify).mockResolvedValue({ user: { ...USER, paused: true, faceVerificationRequired: true } } as never)
    render(<App />)
    await waitFor(() => expect(screen.getByText(t.photoRequired.title)).toBeInTheDocument())
    expect(screen.queryByTestId('face-verify')).not.toBeInTheDocument()
  })

  it('a mid-session 403 face_verification_required locks the app on FaceVerify', async () => {
    vi.mocked(api.auth.verify).mockResolvedValue({ user: USER } as never)
    render(<App />)
    await waitFor(() => expect(screen.getByTestId('discovery')).toBeInTheDocument())

    act(() => { notifyFaceVerificationRequired() })

    expect(screen.queryByTestId('discovery')).not.toBeInTheDocument()
    expect(screen.getByTestId('face-verify')).toBeInTheDocument()
  })

  it('passes faceVerificationSignup to onboarding as the face step flag', async () => {
    vi.mocked(api.auth.verify).mockResolvedValue({
      user: { id: 'new', name: '', setupComplete: false, locale: 'fa', faceVerificationSignup: true },
    } as never)
    render(<App />)
    const onboarding = await screen.findByTestId('onboarding')
    expect(onboarding.dataset.face).toBe('true')
  })
})
