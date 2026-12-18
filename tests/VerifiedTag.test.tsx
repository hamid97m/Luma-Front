import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

vi.mock('../src/telegram.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/telegram.js')>()),
  haptic: { impact: vi.fn(), notification: vi.fn(), selection: vi.fn() },
}))

import { VerifiedTag } from '../src/components/verified/VerifiedTag.js'
import { ProfileCard } from '../src/components/ProfileCard.js'
import { useAuthStore, useVerifyStore } from '../src/store.js'
import { haptic } from '../src/telegram.js'
import { t } from '../src/i18n.js'

const ME = {
  id: 'me', name: 'Ali', age: 25, gender: 'man' as const, looking_for: 'women' as const,
  bio: null, interests: [], location: null, icebreaker_prompt: null, icebreaker_answer: null,
  is_active: true, photos: [], setupComplete: true,
}

// Stands in for CardStack's draggable wrapper: any event reaching it would tap / drag the card.
function Wrapper({ spies, children }: { spies: Record<string, () => void>; children: React.ReactNode }) {
  return (
    <div
      style={{ transform: 'translateX(0)' }}
      onClick={spies.click}
      onPointerDown={spies.down}
      onPointerMove={spies.move}
      onPointerUp={spies.up}
    >
      {children}
    </div>
  )
}
const makeSpies = () => ({ click: vi.fn(), down: vi.fn(), move: vi.fn(), up: vi.fn() })

describe('VerifiedTag', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useAuthStore.setState({ user: { ...ME, faceVerification: 'verified' } })
    useVerifyStore.setState({ open: false })
  })

  it('opens the explanation sheet in document.body without the tap reaching the card', () => {
    const spies = makeSpies()
    const { container } = render(<Wrapper spies={spies}><VerifiedTag name="Sara" variant="overlay" /></Wrapper>)
    const tag = screen.getByRole('button', { name: t.verified.tag })
    expect(screen.queryByText(t.verified.sheetTitle)).not.toBeInTheDocument()

    fireEvent.pointerDown(tag)
    fireEvent.pointerUp(tag)
    fireEvent.click(tag)

    expect(spies.down).not.toHaveBeenCalled()
    expect(spies.click).not.toHaveBeenCalled()
    expect(haptic.selection).toHaveBeenCalled()
    expect(screen.getByText(t.verified.sheetTitle)).toBeInTheDocument()
    expect(screen.getByText(t.verified.sheetBody('Sara'))).toBeInTheDocument()
    expect(screen.getByText(t.verified.sheetNote)).toBeInTheDocument()
    // Portaled: not inside the (transformed) card wrapper.
    const sheet = screen.getByTestId('verified-sheet')
    expect(container.contains(sheet)).toBe(false)
  })

  it('interacting with the open sheet never reaches the card; the close button closes it', () => {
    const spies = makeSpies()
    render(<Wrapper spies={spies}><VerifiedTag name="Sara" variant="overlay" /></Wrapper>)
    fireEvent.click(screen.getByRole('button', { name: t.verified.tag }))
    Object.values(spies).forEach((s) => s.mockClear())

    const body = screen.getByText(t.verified.sheetBody('Sara'))
    fireEvent.pointerDown(body)
    fireEvent.pointerMove(body)
    fireEvent.pointerUp(body)
    fireEvent.click(body)
    const close = screen.getByRole('button', { name: t.verified.close })
    fireEvent.pointerDown(close)
    fireEvent.pointerUp(close)
    fireEvent.click(close)

    Object.values(spies).forEach((s) => expect(s).not.toHaveBeenCalled())
    expect(screen.queryByText(t.verified.sheetTitle)).not.toBeInTheDocument()
  })

  it('offers "get verified" only to a viewer who can still verify, and starts the flow', () => {
    render(<VerifiedTag name="Sara" />)
    fireEvent.click(screen.getByRole('button', { name: t.verified.tag }))
    expect(screen.queryByRole('button', { name: t.verified.sheetCta })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: t.verified.close }))

    useAuthStore.setState({ user: { ...ME, faceVerification: 'none' } })
    fireEvent.click(screen.getByRole('button', { name: t.verified.tag }))
    fireEvent.click(screen.getByRole('button', { name: t.verified.sheetCta }))
    expect(useVerifyStore.getState().open).toBe(true)
    expect(screen.queryByText(t.verified.sheetTitle)).not.toBeInTheDocument()
  })

  it('no button for a viewer on an older backend (no faceVerification field) or in review', () => {
    useAuthStore.setState({ user: { ...ME } })
    render(<VerifiedTag name="Sara" />)
    fireEvent.click(screen.getByRole('button', { name: t.verified.tag }))
    expect(screen.queryByRole('button', { name: t.verified.sheetCta })).not.toBeInTheDocument()
  })
})

describe('ProfileCard verified tag', () => {
  const profile = { id: 'p1', name: 'Sara', age: 24, bio: null, telegramId: 9, photos: ['https://img1'], interests: [], location: null }

  it('shows the tag only for a verified profile', () => {
    const { rerender } = render(<ProfileCard profile={profile} photoIdx={0} onReport={vi.fn()} />)
    expect(screen.queryByTestId('verified-tag')).not.toBeInTheDocument()
    rerender(<ProfileCard profile={{ ...profile, verified: true }} photoIdx={0} onReport={vi.fn()} />)
    expect(screen.getByTestId('verified-tag')).toHaveTextContent(t.verified.tag)
  })
})
