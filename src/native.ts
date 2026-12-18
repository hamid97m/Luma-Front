// Bridge to the Android shell (the app wraps this website in a WebView and
// injects `window.LumiNative`). Absent in Telegram and in a plain browser, so
// every caller checks isNative() first.

export type NativeStore = 'bazaar' | 'myket'

export interface NativeInfo {
  platform: 'android'
  store: NativeStore | null
  version: string
  deviceModel: string
  os: string
}

interface NativeBridge {
  info: () => string
  call: (id: string, method: string, argsJson: string) => void
}

type NativeWindow = Window & {
  LumiNative?: NativeBridge
  __lumiNativeResolve?: (id: string, ok: boolean, payloadJson: string) => void
  __lumiNativeEvent?: (name: string, payloadJson: string) => void
}

const win = () => window as NativeWindow

/** A failed bridge call; `code` is the shell's reason ('unavailable', 'network', …). */
export class NativeError extends Error {
  code: string
  constructor(code: string, message?: string) {
    super(message ?? code)
    this.name = 'NativeError'
    this.code = code
  }
}

export function isNative(): boolean {
  return typeof window !== 'undefined' && typeof win().LumiNative?.call === 'function'
}

let cachedInfo: NativeInfo | null | undefined

/** What the shell says about itself; null outside the app. */
export function nativeInfo(): NativeInfo | null {
  if (cachedInfo !== undefined) return cachedInfo
  if (!isNative()) return (cachedInfo = null)
  try {
    const raw = JSON.parse(win().LumiNative!.info()) as Partial<NativeInfo>
    cachedInfo = {
      platform: 'android',
      store: raw.store === 'bazaar' || raw.store === 'myket' ? raw.store : null,
      version: String(raw.version ?? ''),
      deviceModel: String(raw.deviceModel ?? ''),
      os: String(raw.os ?? ''),
    }
  } catch {
    cachedInfo = { platform: 'android', store: null, version: '', deviceModel: '', os: '' }
  }
  return cachedInfo
}

/** The store this build sells through, or null (not the app, or a build without one). */
export function nativeStore(): NativeStore | null {
  return nativeInfo()?.store ?? null
}

/** Tests only: forget the cached shell info. */
export function resetNativeForTests(): void {
  cachedInfo = undefined
  pending.clear()
}

interface Pending {
  resolve: (value: unknown) => void
  reject: (err: NativeError) => void
  timer: ReturnType<typeof setTimeout> | null
}

const pending = new Map<string, Pending>()
let seq = 0

// Calls that wait on the person (a sign-in sheet, the store's payment dialog,
// the system permission dialog) have no time limit.
const INTERACTIVE = new Set(['signIn', 'purchase', 'requestNotifications'])
const CALL_TIMEOUT_MS = 30_000

function parse(json: string): unknown {
  if (json === '' || json == null) return null
  try {
    return JSON.parse(json)
  } catch {
    return null
  }
}

/** Ask the shell to do something. Rejects with NativeError (code 'not_native' outside the app). */
export function nativeCall<T>(method: string, args: Record<string, unknown> = {}): Promise<T> {
  if (!isNative()) return Promise.reject(new NativeError('not_native'))
  return new Promise<T>((resolve, reject) => {
    const id = `${Date.now().toString(36)}-${++seq}`
    const entry: Pending = { resolve: resolve as (v: unknown) => void, reject, timer: null }
    if (!INTERACTIVE.has(method)) {
      entry.timer = setTimeout(() => {
        pending.delete(id)
        reject(new NativeError('timeout', `${method} timed out`))
      }, CALL_TIMEOUT_MS)
    }
    pending.set(id, entry)
    try {
      win().LumiNative!.call(id, method, JSON.stringify(args))
    } catch (err) {
      if (entry.timer) clearTimeout(entry.timer)
      pending.delete(id)
      reject(new NativeError('other', err instanceof Error ? err.message : String(err)))
    }
  })
}

type EventListener = (payload: unknown) => void
const listeners = new Map<string, Set<EventListener>>()

/** Listen for something the shell reports by itself (e.g. a new push token). Returns an unsubscribe. */
export function onNativeEvent<T>(name: string, fn: (payload: T) => void): () => void {
  let set = listeners.get(name)
  if (!set) listeners.set(name, (set = new Set()))
  set.add(fn as EventListener)
  return () => { set.delete(fn as EventListener) }
}

if (typeof window !== 'undefined') {
  win().__lumiNativeResolve = (id, ok, payloadJson) => {
    const entry = pending.get(id)
    if (!entry) return
    pending.delete(id)
    if (entry.timer) clearTimeout(entry.timer)
    const payload = parse(payloadJson)
    if (ok) {
      entry.resolve(payload)
      return
    }
    const failure = (payload ?? {}) as { code?: string; message?: string }
    entry.reject(new NativeError(failure.code ?? 'other', failure.message))
  }
  win().__lumiNativeEvent = (name, payloadJson) => {
    const payload = parse(payloadJson)
    for (const fn of listeners.get(name) ?? []) {
      try {
        fn(payload)
      } catch (err) {
        console.error(err)
      }
    }
  }
}

// Android app: no pinch or double-tap zoom, like any app. Only here, so the
// website stays zoomable.
if (isNative()) {
  const viewport = document.querySelector('meta[name="viewport"]')
  viewport?.setAttribute(
    'content',
    'width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, interactive-widget=resizes-content',
  )
}

/** Open a link outside the app (browser, Telegram, a store page). False when not in the app. */
export function openExternalNative(url: string): boolean {
  if (!isNative()) return false
  nativeCall('openExternal', { url }).catch(() => {})
  return true
}
