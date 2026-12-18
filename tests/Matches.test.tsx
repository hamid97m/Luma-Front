import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { Matches } from '../src/screens/Matches.js'
import { api } from '../src/api.js'
import { useAuthStore } from '../src/store.js'
import { t } from '../src/i18n.js'
import type { UserProfile } from '../src/types.js'

const BASE_MATCH = {
  id: 'match-1',
  matchedAt: '2026-01-01T00:00:00Z',
  user: {
    id: 'other-1',
    name: 'Sara',
    photos: [],
    telegramId: 99,
    username: 'sara',
    age: 24,
    bio: 'Coffee person',
    icebreakerPrompt: 'My perfect Sunday',
    icebreakerAnswer: 'Hiking then pancakes',
  },
}

describe('Matches', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useAuthStore.setState({ user: null })
  })
  afterEach(() => {
    useAuthStore.setState({ user: null })
  })
  it('shows the say-hi prompt when there is no message yet', async () => {
    vi.mocked(api.matches.list).mockResolvedValue({
      matches: [{ ...BASE_MATCH, lastMessage: null, unreadCount: 0 }],
    })
    render(<Matches onOpenChat={vi.fn()} onStartDiscovering={vi.fn()} refreshKey={0} />)
    await waitFor(() => screen.getByText(t.matches.sayHi))
  })

  it('shows the last message body when one exists', async () => {
    vi.mocked(api.matches.list).mockResolvedValue({
      matches: [{
        ...BASE_MATCH,
        lastMessage: { body: 'hey there', createdAt: '2026-01-02T00:00:00Z', senderId: 'other-1' },
        unreadCount: 0,
      }],
    })
    render(<Matches onOpenChat={vi.fn()} onStartDiscovering={vi.fn()} refreshKey={0} />)
    await waitFor(() => screen.getByText('hey there'))
  })

  it('previews my own icebreaker as sent and theirs as the localized question', async () => {
    useAuthStore.setState({ user: { id: 'me-1' } as UserProfile })
    vi.mocked(api.matches.list).mockResolvedValue({
      matches: [
        {
          ...BASE_MATCH,
          lastMessage: { body: 'مهارت عجیب‌وغریبم…', createdAt: '2026-01-02T00:00:00Z', senderId: 'me-1', type: 'icebreaker' },
          unreadCount: 0,
        },
        {
          ...BASE_MATCH,
          id: 'match-2',
          lastMessage: { body: 'My ideal Friday…', createdAt: '2026-01-02T00:00:00Z', senderId: 'other-1', type: 'icebreaker' },
          unreadCount: 0,
        },
      ],
    })
    render(<Matches onOpenChat={vi.fn()} onStartDiscovering={vi.fn()} refreshKey={0} />)
    await waitFor(() => screen.getByText(t.chat.icebreakerPreviewMine))
    expect(screen.getByText('جمعه ایده‌آل تو چه شکلی است؟')).toBeInTheDocument()
    expect(screen.queryByText('مهارت عجیب‌وغریبم…')).not.toBeInTheDocument()
  })

  it('shows an unread badge when unreadCount is greater than zero', async () => {
    vi.mocked(api.matches.list).mockResolvedValue({
      matches: [{ ...BASE_MATCH, lastMessage: null, unreadCount: 2 }],
    })
    render(<Matches onOpenChat={vi.fn()} onStartDiscovering={vi.fn()} refreshKey={0} />)
    await waitFor(() => screen.getByText('2'))
  })

  it('calls onOpenChat with the match when the match row is clicked', async () => {
    vi.mocked(api.matches.list).mockResolvedValue({
      matches: [{ ...BASE_MATCH, lastMessage: null, unreadCount: 0 }],
    })
    const onOpenChat = vi.fn()
    render(<Matches onOpenChat={onOpenChat} onStartDiscovering={vi.fn()} refreshKey={0} />)
    await waitFor(() => screen.getByLabelText(t.aria.openChatWith('Sara')))
    fireEvent.click(screen.getByLabelText(t.aria.openChatWith('Sara')))
    expect(onOpenChat).toHaveBeenCalledWith(expect.objectContaining({ id: 'match-1' }))
  })

  it('refetches matches when refreshKey changes', async () => {
    vi.mocked(api.matches.list).mockResolvedValue({ matches: [] })
    const { rerender } = render(<Matches onOpenChat={vi.fn()} onStartDiscovering={vi.fn()} refreshKey={0} />)
    await waitFor(() => expect(api.matches.list).toHaveBeenCalledTimes(1))

    rerender(<Matches onOpenChat={vi.fn()} onStartDiscovering={vi.fn()} refreshKey={1} />)
    await waitFor(() => expect(api.matches.list).toHaveBeenCalledTimes(2))
  })
})
