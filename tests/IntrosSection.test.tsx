import { useLocaleStore } from '../src/i18n.js'

// These tests assert the English copy; the shared setup pins Persian.
beforeAll(() => useLocaleStore.setState({ locale: 'en' }))

import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import { IntrosSection } from '../src/components/gifts/IntrosSection.js'
import { api } from '../src/api.js'

const BASE_INTRO = {
  id: 'intro-1',
  buyer: { id: 'buyer-1', name: 'Sara', photo: null },
  emoji: '🌹',
  note: 'Hope you like it!',
  createdAt: '2026-01-01T00:00:00Z',
}

describe('IntrosSection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders nothing when there are no pending intros', async () => {
    vi.mocked(api.gifts.intros).mockResolvedValue({ intros: [] })
    const { container } = render(<IntrosSection onOpenChat={vi.fn()} refreshKey={0} />)
    await waitFor(() => expect(api.gifts.intros).toHaveBeenCalledTimes(1))
    expect(container).toBeEmptyDOMElement()
  })

  it('renders a card for each pending intro', async () => {
    vi.mocked(api.gifts.intros).mockResolvedValue({ intros: [BASE_INTRO] })
    render(<IntrosSection onOpenChat={vi.fn()} refreshKey={0} />)
    await waitFor(() => screen.getByText('Sara'))
    expect(screen.getByText('Hope you like it!')).toBeInTheDocument()
    expect(screen.getByText('🌹')).toBeInTheDocument()
  })

  it('accepts an intro, opens the chat for the returned matchId, and removes the card', async () => {
    vi.mocked(api.gifts.intros).mockResolvedValue({ intros: [BASE_INTRO] })
    vi.mocked(api.gifts.acceptIntro).mockResolvedValue({ matchId: 'match-99' })
    const onOpenChat = vi.fn()
    render(<IntrosSection onOpenChat={onOpenChat} refreshKey={0} />)
    await waitFor(() => screen.getByText('Sara'))

    fireEvent.click(screen.getByText('Accept'))

    await waitFor(() => expect(api.gifts.acceptIntro).toHaveBeenCalledWith('intro-1'))
    await waitFor(() => expect(onOpenChat).toHaveBeenCalledWith('match-99'))
    await waitFor(() => expect(screen.queryByText('Sara')).not.toBeInTheDocument())
  })

  it('dismisses an intro and removes the card', async () => {
    vi.mocked(api.gifts.intros).mockResolvedValue({ intros: [BASE_INTRO] })
    vi.mocked(api.gifts.dismissIntro).mockResolvedValue({ ok: true })
    render(<IntrosSection onOpenChat={vi.fn()} refreshKey={0} />)
    await waitFor(() => screen.getByText('Sara'))

    fireEvent.click(screen.getByText('Dismiss'))

    await waitFor(() => expect(api.gifts.dismissIntro).toHaveBeenCalledWith('intro-1'))
    await waitFor(() => expect(screen.queryByText('Sara')).not.toBeInTheDocument())
  })

  it('shows an inline error and keeps the card when accept fails', async () => {
    vi.mocked(api.gifts.intros).mockResolvedValue({ intros: [BASE_INTRO] })
    vi.mocked(api.gifts.acceptIntro).mockRejectedValue(new Error('nope'))
    render(<IntrosSection onOpenChat={vi.fn()} refreshKey={0} />)
    await waitFor(() => screen.getByText('Sara'))

    fireEvent.click(screen.getByText('Accept'))

    await waitFor(() => screen.getByText("Couldn't accept the gift. Please try again."))
    expect(screen.getByText('Sara')).toBeInTheDocument()
  })

  it('clears busy after accepting one of several intros, leaving the others usable', async () => {
    const intro2 = { ...BASE_INTRO, id: 'intro-2', buyer: { id: 'buyer-2', name: 'Mona', photo: null } }
    vi.mocked(api.gifts.intros).mockResolvedValue({ intros: [BASE_INTRO, intro2] })
    vi.mocked(api.gifts.acceptIntro).mockResolvedValue({ matchId: 'match-99' })
    const onOpenChat = vi.fn()
    render(<IntrosSection onOpenChat={onOpenChat} refreshKey={0} />)
    await waitFor(() => screen.getByText('Sara'))
    await waitFor(() => screen.getByText('Mona'))

    fireEvent.click(screen.getAllByText('Accept')[0])

    await waitFor(() => expect(onOpenChat).toHaveBeenCalledWith('match-99'))
    await waitFor(() => expect(screen.queryByText('Sara')).not.toBeInTheDocument())

    // Only Mona's card remains — its Accept/Dismiss must not be stuck disabled
    // from the now-departed Sara card's busy state (the bug: busy was never
    // cleared on handleAccept's success path since the component stays
    // mounted while the chat is open).
    expect(screen.getByText('Mona')).toBeInTheDocument()
    expect(screen.getByText('Accept').closest('button')).not.toBeDisabled()
    expect(screen.getByText('Dismiss').closest('button')).not.toBeDisabled()
  })

  it('refetches intros when refreshKey changes', async () => {
    vi.mocked(api.gifts.intros).mockResolvedValue({ intros: [] })
    const { rerender } = render(<IntrosSection onOpenChat={vi.fn()} refreshKey={0} />)
    await waitFor(() => expect(api.gifts.intros).toHaveBeenCalledTimes(1))

    rerender(<IntrosSection onOpenChat={vi.fn()} refreshKey={1} />)
    await waitFor(() => expect(api.gifts.intros).toHaveBeenCalledTimes(2))
  })
})
