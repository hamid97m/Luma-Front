import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../src/api.ts', () => ({
  api: {
    premium: { status: vi.fn(() => Promise.resolve({ enabled: true, premiumUntil: null, plans: [] })), storePurchase: vi.fn() },
  },
}))

import { api } from '../src/api.js'
import { isNative, nativeCall, nativeInfo, onNativeEvent, NativeError, resetNativeForTests } from '../src/native.js'
import { buyStoreProduct, recoverStorePurchases, resetNativeStoreForTests } from '../src/nativeStore.js'
import { clientHeaders } from '../src/session.js'

type Win = Window & {
  LumiNative?: { info: () => string; call: (id: string, method: string, args: string) => void }
  __lumiNativeResolve: (id: string, ok: boolean, payload: string) => void
  __lumiNativeEvent: (name: string, payload: string) => void
}
const win = window as unknown as Win

type Answer = { ok: true; result: unknown } | { ok: false; code: string }

/** Installs a fake shell answering each method from `answers`; returns the calls it saw. */
function installShell(store: 'bazaar' | 'myket' | null, answers: Record<string, (args: Record<string, unknown>) => Answer>) {
  const calls: Array<{ method: string; args: Record<string, unknown> }> = []
  win.LumiNative = {
    info: () => JSON.stringify({ platform: 'android', store, version: '2.0 (7)', deviceModel: 'Samsung SM-A515F', os: 'Android 13 (SDK 33)' }),
    call: (id, method, argsJson) => {
      const args = JSON.parse(argsJson) as Record<string, unknown>
      calls.push({ method, args })
      const answer = answers[method]?.(args) ?? { ok: true, result: {} }
      queueMicrotask(() => {
        if (answer.ok) win.__lumiNativeResolve(id, true, JSON.stringify(answer.result))
        else win.__lumiNativeResolve(id, false, JSON.stringify({ code: answer.code }))
      })
    },
  }
  resetNativeForTests()
  resetNativeStoreForTests()
  return calls
}

const httpError = (status: number, error: string) => Object.assign(new Error(JSON.stringify({ error })), { status })

const TG_INIT_DATA = window.Telegram?.WebApp?.initData

beforeEach(() => {
  vi.mocked(api.premium.storePurchase).mockReset()
  if (window.Telegram?.WebApp) (window.Telegram.WebApp as { initData: string }).initData = ''
})
afterEach(() => {
  delete win.LumiNative
  resetNativeForTests()
  resetNativeStoreForTests()
  if (window.Telegram?.WebApp) (window.Telegram.WebApp as { initData: string }).initData = TG_INIT_DATA ?? ''
})

describe('native bridge', () => {
  it('is absent in a plain browser: calls reject, headers stay the website ones', async () => {
    expect(isNative()).toBe(false)
    expect(nativeInfo()).toBeNull()
    await expect(nativeCall('pushToken')).rejects.toMatchObject({ code: 'not_native' })
    const headers = clientHeaders()
    expect(headers['X-Client-Platform']).toBe('web')
    expect(headers['X-Client-Store']).toBeUndefined()
  })

  it('resolves results, rejects with the shell code, and delivers events', async () => {
    installShell('bazaar', {
      pushToken: () => ({ ok: true, result: { token: 'tok' } }),
      products: () => ({ ok: false, code: 'unavailable' }),
    })
    expect(await nativeCall('pushToken')).toEqual({ token: 'tok' })
    const err = await nativeCall('products', { skus: ['a'] }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(NativeError)
    expect((err as NativeError).code).toBe('unavailable')

    const seen: unknown[] = []
    const off = onNativeEvent('pushToken', (p) => seen.push(p))
    win.__lumiNativeEvent('pushToken', JSON.stringify({ token: 'new' }))
    off()
    win.__lumiNativeEvent('pushToken', JSON.stringify({ token: 'later' }))
    expect(seen).toEqual([{ token: 'new' }])
  })

  it('identifies itself to the API as the Android app with its store', () => {
    installShell('myket', {})
    const headers = clientHeaders()
    expect(headers['X-Client-Platform']).toBe('android')
    expect(headers['X-Client-Store']).toBe('myket')
    expect(headers['X-Client-Version']).toBe('2.0 (7)')
    expect(headers['X-Device-Model']).toBe('Samsung SM-A515F')
    expect(headers['X-Device-Os']).toBe('Android 13 (SDK 33)')
    expect(headers['X-Device-Id']).toBeTruthy()
  })

  it('sends no store header for a build without a store', () => {
    installShell(null, {})
    expect(clientHeaders()['X-Client-Store']).toBeUndefined()
  })
})

describe('store purchases', () => {
  const purchased = { ok: true as const, result: { status: 'purchased', sku: 'sku-1', token: 'tok-1' } }

  it('consumes only after the server confirms', async () => {
    const calls = installShell('bazaar', { purchase: () => purchased, consume: () => ({ ok: true, result: { ok: true } }) })
    vi.mocked(api.premium.storePurchase).mockResolvedValue({})
    const result = await buyStoreProduct('sku-1', 'user-1')
    expect(result).toEqual({ kind: 'delivered', delivery: 'granted' })
    expect(calls[0]).toEqual({ method: 'purchase', args: { sku: 'sku-1', payload: 'user-1' } })
    expect(api.premium.storePurchase).toHaveBeenCalledWith('bazaar', 'sku-1', 'tok-1')
    expect(calls.filter((c) => c.method === 'consume')).toEqual([{ method: 'consume', args: { token: 'tok-1' } }])
    expect(api.premium.status).toHaveBeenCalled()
  })

  it.each([
    [409, 'token_used', 'token_used', true],
    [500, 'grant_failed', 'pending', false],
    [502, 'store_unavailable', 'pending', false],
    [503, 'store_not_configured', 'store_down', false],
    [402, 'purchase_invalid', 'rejected', false],
    [403, 'payload_mismatch', 'rejected', false],
    [400, 'unknown_sku', 'rejected', false],
  ])('server %i %s → %s (consumed: %s)', async (status, error, delivery, consumed) => {
    const calls = installShell('myket', { purchase: () => purchased })
    vi.mocked(api.premium.storePurchase).mockRejectedValue(httpError(status, error))
    expect(await buyStoreProduct('sku-1', 'user-1')).toEqual({ kind: 'delivered', delivery })
    expect(calls.some((c) => c.method === 'consume')).toBe(consumed)
  })

  it('a network failure keeps the purchase for later', async () => {
    const calls = installShell('bazaar', { purchase: () => purchased })
    vi.mocked(api.premium.storePurchase).mockRejectedValue(new TypeError('Failed to fetch'))
    expect(await buyStoreProduct('sku-1', 'user-1')).toEqual({ kind: 'delivered', delivery: 'pending' })
    expect(calls.some((c) => c.method === 'consume')).toBe(false)
  })

  it('reports a cancel and a missing store app without calling the server', async () => {
    installShell('bazaar', { purchase: () => ({ ok: true, result: { status: 'cancelled' } }) })
    expect(await buyStoreProduct('sku-1', 'user-1')).toEqual({ kind: 'cancelled' })
    installShell('bazaar', { purchase: () => ({ ok: false, code: 'unavailable' }) })
    expect(await buyStoreProduct('sku-1', 'user-1')).toEqual({ kind: 'failed', code: 'unavailable' })
    expect(api.premium.storePurchase).not.toHaveBeenCalled()
  })

  it('recovery resends owned purchases once, and skips ones the server refused', async () => {
    const calls = installShell('bazaar', {
      ownedPurchases: () => ({ ok: true, result: [{ sku: 'sku-1', token: 'good' }, { sku: 'sku-2', token: 'bad' }] }),
    })
    vi.mocked(api.premium.storePurchase).mockImplementation((_store, _sku, token) =>
      token === 'good' ? Promise.resolve({ already: true }) : Promise.reject(httpError(402, 'purchase_invalid')))
    const [a, b] = await Promise.all([recoverStorePurchases(), recoverStorePurchases()])
    expect(a).toBe(true)
    expect(b).toBe(true)
    // Two concurrent calls are one run.
    expect(calls.filter((c) => c.method === 'ownedPurchases')).toHaveLength(1)
    expect(calls.filter((c) => c.method === 'consume')).toEqual([{ method: 'consume', args: { token: 'good' } }])

    vi.mocked(api.premium.storePurchase).mockClear()
    await recoverStorePurchases()
    expect(vi.mocked(api.premium.storePurchase).mock.calls.map((c) => c[2])).toEqual(['good'])
  })
})
