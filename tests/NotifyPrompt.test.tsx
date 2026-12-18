import { useLocaleStore } from '../src/i18n.js'

// These tests assert the English copy; the shared setup pins Persian.
beforeAll(() => useLocaleStore.setState({ locale: 'en' }))

import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest'
import { NotifyPrompt } from '../src/components/NotifyPrompt.js'
import { api } from '../src/api.js'

const originalWebApp = window.Telegram?.WebApp

function setWebApp(webApp: unknown) {
  Object.assign(window, { Telegram: { WebApp: webApp } })
}

afterEach(() => {
  setWebApp(originalWebApp)
  vi.clearAllMocks()
  localStorage.removeItem('luma_notify_dismissed_at')
})

describe('NotifyPrompt', () => {
  it('calls onDone without requesting access when Not now is clicked', () => {
    const requestWriteAccess = vi.fn()
    setWebApp({ requestWriteAccess, isVersionAtLeast: () => true, initData: 'mock_init_data', initDataUnsafe: {} })
    const onDone = vi.fn()
    render(<NotifyPrompt onDone={onDone} />)

    fireEvent.click(screen.getByText('Not now'))

    expect(onDone).toHaveBeenCalled()
    expect(requestWriteAccess).not.toHaveBeenCalled()
    // Dismissal is remembered so the launch prompt backs off.
    expect(localStorage.getItem('luma_notify_dismissed_at')).not.toBeNull()
  })

  it('shows the native popup and records a grant server-side', async () => {
    setWebApp({
      requestWriteAccess: (cb?: (granted: boolean) => void) => cb?.(true),
      isVersionAtLeast: () => true,
      initData: 'mock_init_data',
      initDataUnsafe: {},
      HapticFeedback: { notificationOccurred: vi.fn() },
    })
    const onDone = vi.fn()
    render(<NotifyPrompt onDone={onDone} />)

    fireEvent.click(screen.getByText('Turn on notifications'))

    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(api.profile.setWriteAccess).toHaveBeenCalledWith(true)
  })

  it('does not record anything when the user declines the native popup', async () => {
    setWebApp({
      requestWriteAccess: (cb?: (granted: boolean) => void) => cb?.(false),
      isVersionAtLeast: () => true,
      initData: 'mock_init_data',
      initDataUnsafe: {},
    })
    const onDone = vi.fn()
    render(<NotifyPrompt onDone={onDone} />)

    fireEvent.click(screen.getByText('Turn on notifications'))

    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(api.profile.setWriteAccess).not.toHaveBeenCalled()
  })
})
