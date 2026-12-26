// Paywall tracking: which signed-in members reach a limit or the plans sheet,
// and how far they go towards buying. Never throws, never touches the UI and
// never goes through api.ts `request` (which reacts to 401/403 answers).
import { clientHeaders, isInsideTelegram } from './session.js'
import { isNative } from './native.js'

export type PaywallEventName =
  | 'limit_view' | 'paywall_view' | 'paywall_close'
  | 'buy_tap' | 'buy_cancel' | 'buy_failed' | 'buy_ok'
  // Android: the store app is missing or can't be reached, so nothing can be bought.
  | 'store_missing'

/** What opened the plans sheet. */
export type PaywallSource = 'swipe_limit' | 'chat' | 'direct_chat' | 'rewind' | 'likes' | 'profile' | 'deeplink'

interface PaywallEvent {
  name: PaywallEventName
  source?: PaywallSource
  detail?: string
}

const BASE = import.meta.env.VITE_API_URL as string
const FLUSH_DELAY_MS = 1500
const MAX_EVENTS_PER_POST = 20
const DETAIL_RE = /^[a-z0-9_:.-]{1,32}$/

let buffer: PaywallEvent[] = []
let flushTimer: ReturnType<typeof setTimeout> | null = null
let listening = false

function quietly(fn: () => void): void {
  try {
    fn()
  } catch { /* tracking must never affect the app */ }
}

function flush(): void {
  if (flushTimer) clearTimeout(flushTimer)
  flushTimer = null
  const events = buffer
  buffer = []
  for (let i = 0; i < events.length; i += MAX_EVENTS_PER_POST) {
    const batch = events.slice(i, i + MAX_EVENTS_PER_POST)
    quietly(() => {
      fetch(`${BASE}/paywall-events`, {
        method: 'POST',
        keepalive: true,
        headers: { 'Content-Type': 'application/json', ...clientHeaders() },
        body: JSON.stringify({
          platform: isNative() ? 'android' : isInsideTelegram() ? 'telegram' : 'web',
          events: batch,
        }),
      }).catch(() => {})
    })
  }
}

function listen(): void {
  if (listening || typeof document === 'undefined') return
  listening = true
  // Someone who leaves the app from the paywall must still be counted.
  document.addEventListener('visibilitychange', () => quietly(() => {
    if (document.visibilityState === 'hidden') flush()
  }))
  window.addEventListener('pagehide', () => quietly(flush))
}

/** Record an event. `detail` must be a short code; anything else is dropped. */
export function trackPaywall(name: PaywallEventName, opts: { source?: PaywallSource; detail?: string } = {}): void {
  quietly(() => {
    listen()
    const detail = opts.detail !== undefined && DETAIL_RE.test(opts.detail) ? opts.detail : undefined
    buffer.push({ name, ...(opts.source ? { source: opts.source } : {}), ...(detail ? { detail } : {}) })
    flushTimer ??= setTimeout(flush, FLUSH_DELAY_MS)
  })
}

/** Tests only: send what is waiting now. */
export function flushPaywallTracking(): void {
  quietly(flush)
}
