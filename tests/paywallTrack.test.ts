import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { trackPaywall, flushPaywallTracking } from '../src/paywallTrack.js'

describe('paywallTrack', () => {
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.useFakeTimers()
    fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 204 })
    vi.stubGlobal('fetch', fetchMock)
  })
  afterEach(() => {
    flushPaywallTracking()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  const sent = () => fetchMock.mock.calls.map(([url, init]) => ({ url: String(url), body: JSON.parse(init.body) }))

  it('sends buffered events together after a short delay', () => {
    trackPaywall('limit_view', { detail: '10' })
    trackPaywall('paywall_view', { source: 'swipe_limit' })
    expect(fetchMock).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1500)
    expect(sent()).toHaveLength(1)
    expect(sent()[0].url).toMatch(/\/paywall-events$/)
    expect(sent()[0].body.events).toEqual([
      { name: 'limit_view', detail: '10' },
      { name: 'paywall_view', source: 'swipe_limit' },
    ])
    expect(sent()[0].body.platform).toBe('telegram') // the test environment counts as inside Telegram
  })

  it('drops a detail that is not a short code', () => {
    trackPaywall('buy_failed', { source: 'chat', detail: 'Something went wrong!' })
    vi.advanceTimersByTime(1500)
    expect(sent()[0].body.events).toEqual([{ name: 'buy_failed', source: 'chat' }])
  })

  it('sends at once when the app is hidden', () => {
    trackPaywall('paywall_view', { source: 'likes' })
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    expect(sent()).toHaveLength(1)
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  })

  it('never throws when the request fails', () => {
    fetchMock.mockImplementation(() => { throw new Error('offline') })
    expect(() => { trackPaywall('buy_tap', { detail: '7d' }); vi.advanceTimersByTime(1500) }).not.toThrow()
  })
})
