import { render, screen, fireEvent, act, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { api } from '../src/api.js'

// The flow itself is covered by FaceVerify.test; here only its place in signup.
let outcome: ((o: 'captured') => void) | null = null
vi.mock('../src/components/faceVerify/FaceCheckFlow.js', () => ({
  FaceCheckFlow: (props: { mode: string; onOutcome: (o: 'captured') => void }) => {
    outcome = props.onOutcome
    return <div data-testid="face-step" data-mode={props.mode} />
  },
}))
vi.mock('../src/signupTrack.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/signupTrack.js')>()),
  track: vi.fn(),
}))

import { Onboarding } from '../src/screens/Onboarding.js'
import { track } from '../src/signupTrack.js'

const faceApi = { status: vi.fn(), submit: vi.fn() }
;(api as unknown as { faceVerification: typeof faceApi }).faceVerification = faceApi

function clickContinue() {
  const btn = screen.queryByRole('button', { name: 'ادامه' })
  if (btn) { fireEvent.click(btn); return }
  const mb = window.Telegram?.WebApp?.MainButton as { onClick?: { mock: { calls: Array<[() => void]> } } } | undefined
  const calls = mb?.onClick?.mock?.calls
  const handler = calls?.[calls.length - 1]?.[0]
  if (!handler) throw new Error('no continue control')
  act(() => { handler() })
}

async function finishInterests() {
  fireEvent.change(screen.getByPlaceholderText('تینا'), { target: { value: 'Ali' } })
  clickContinue()
  await screen.findByPlaceholderText('تهران')
  fireEvent.change(screen.getByPlaceholderText('تهران'), { target: { value: 'شیراز' } })
  clickContinue()
  fireEvent.change(screen.getByPlaceholderText('25'), { target: { value: '25' } })
  clickContinue()
  fireEvent.click(screen.getByText('زن'))
  clickContinue()
  fireEvent.click(screen.getByRole('button', { name: 'بله، درسته' }))
  fireEvent.click(screen.getByText('همه'))
  clickContinue()
  fireEvent.click(screen.getByText('☕ قهوه'))
  fireEvent.click(screen.getByText('✈️ سفر'))
  fireEvent.click(screen.getByText('🎵 موسیقی'))
  clickContinue()
}

const photoHeading = () => screen.queryByText((_, el) => el?.tagName === 'H2' && /عکس/.test(el.textContent ?? ''))

describe('Onboarding face-check step', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    outcome = null
    vi.mocked(api.profile.checkText).mockResolvedValue({ ok: true })
  })

  it('sits between interests and the photo, and advances to the photo once captured', async () => {
    faceApi.status.mockResolvedValue({ required: false, state: 'none', verifiedAt: null, signupStep: true })
    const { container } = render(<Onboarding onComplete={vi.fn()} faceCheck />)
    await waitFor(() => expect(faceApi.status).toHaveBeenCalled())
    // 8 progress segments with the face step.
    expect(container.querySelectorAll('.h-1.flex-1.rounded-full')).toHaveLength(8)
    await finishInterests()

    const step = await screen.findByTestId('face-step')
    expect(step.dataset.mode).toBe('signup')
    expect(container.querySelector('input[type="file"]')).toBeNull() // not the photo step yet
    expect(screen.queryByRole('button', { name: 'ادامه' })).toBeNull() // no skip / continue
    expect(track).toHaveBeenCalledWith('step_view', { step: 'face' })

    act(() => { outcome?.('captured') })
    expect(screen.queryByTestId('face-step')).toBeNull()
    expect(container.querySelector('input[type="file"]')).not.toBeNull()
    expect(photoHeading()).not.toBeNull()
    expect(track).toHaveBeenCalledWith('face_captured', { step: 'face', detail: undefined })

    // Back from the photo skips the finished face check.
    fireEvent.click(screen.getByRole('button', { name: /بازگشت|برگشت/ }))
    expect(screen.queryByTestId('face-step')).toBeNull()
    expect(screen.getByText('☕ قهوه')).toBeInTheDocument()
  })

  it('no face step when the flag is off', async () => {
    const { container } = render(<Onboarding onComplete={vi.fn()} />)
    expect(container.querySelectorAll('.h-1.flex-1.rounded-full')).toHaveLength(7)
    await finishInterests()
    expect(screen.queryByTestId('face-step')).toBeNull()
    expect(container.querySelector('input[type="file"]')).not.toBeNull()
    expect(faceApi.status).not.toHaveBeenCalled()
  })

  it('drops the face step when /status says signupStep is off', async () => {
    faceApi.status.mockResolvedValue({ required: false, state: 'none', verifiedAt: null, signupStep: false })
    const { container } = render(<Onboarding onComplete={vi.fn()} faceCheck />)
    await waitFor(() => expect(container.querySelectorAll('.h-1.flex-1.rounded-full')).toHaveLength(7))
    await finishInterests()
    expect(screen.queryByTestId('face-step')).toBeNull()
    expect(container.querySelector('input[type="file"]')).not.toBeNull()
  })
})
