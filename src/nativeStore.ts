// Android app: Premium bought through the build's store (Cafe Bazaar or Myket).
// The store takes the payment; the server checks the purchase token and turns
// Premium on; only then is the purchase consumed, so one the server never saw
// stays owned and is sent again (recoverStorePurchases).
import { api } from './api.js'
import { nativeCall, nativeStore, NativeError, type NativeStore } from './native.js'
import { usePremiumStore } from './store.js'
import type { PremiumPlan } from './types.js'

export interface StorePrice {
  /** Toman amount; 0 when the store's text had no number. */
  toman: number
  /** The store's own price text. */
  text: string
}

export interface OwnedPurchase {
  sku: string
  token: string
  payload?: string | null
}

type PurchaseAnswer = { status: 'purchased'; sku: string; token: string } | { status: 'cancelled' }

/** How sending a paid purchase to the server ended. */
export type Delivery =
  /** Premium is on (or already was, for this purchase). */
  | 'granted'
  /** The purchase already unlocked Premium on another account. */
  | 'token_used'
  /** Paid, but the server couldn't be reached or failed: sent again later. */
  | 'pending'
  /** The server has no access to this store right now. */
  | 'store_down'
  /** The server refused the purchase (not valid, or not this user's). */
  | 'rejected'

export type BuyResult =
  | { kind: 'cancelled' }
  | { kind: 'delivered'; delivery: Delivery }
  /** The store itself failed; `code` is the shell's reason ('unavailable', 'network', …). */
  | { kind: 'failed'; code: string }

export function planSku(plan: PremiumPlan, store: NativeStore): string | null {
  return (store === 'bazaar' ? plan.bazaarSku : plan.myketSku) ?? null
}

/** The server's copy of the store price, for when the store can't be asked. */
export function planServerToman(plan: PremiumPlan, store: NativeStore): number | null {
  return (store === 'bazaar' ? plan.bazaarPriceToman : plan.myketPriceToman) ?? null
}

/** The store's current prices for these products; products it doesn't know are left out. */
export function storePrices(skus: string[]): Promise<Record<string, StorePrice>> {
  return nativeCall<Record<string, StorePrice> | null>('products', { skus }).then((r) => r ?? {})
}

// Tokens the server refused during this page load: asking again changes nothing.
const refused = new Set<string>()
// A purchase or a recovery is running: the two must not send the same token at once.
let busy = false
let recovering: Promise<boolean> | null = null

async function consume(token: string): Promise<void> {
  // A failed consume leaves the purchase owned; recovery sends it again, the
  // server answers "already", and it is consumed then.
  await nativeCall('consume', { token }).catch(() => {})
}

async function deliver(store: NativeStore, purchase: { sku: string; token: string }): Promise<Delivery> {
  try {
    await api.premium.storePurchase(store, purchase.sku, purchase.token)
    await consume(purchase.token)
    return 'granted'
  } catch (err) {
    const status = (err as { status?: number } | null)?.status
    if (status === 409) {
      await consume(purchase.token)
      return 'token_used'
    }
    if (status === 503) return 'store_down'
    if (status === 400 || status === 402 || status === 403) {
      refused.add(purchase.token)
      return 'rejected'
    }
    return 'pending'
  }
}

/** Buy one product and hand the purchase to the server. Never throws. */
export async function buyStoreProduct(sku: string, userId: string): Promise<BuyResult> {
  const store = nativeStore()
  if (!store) return { kind: 'failed', code: 'unavailable' }
  if (busy) return { kind: 'failed', code: 'other' }
  busy = true
  try {
    let answer: PurchaseAnswer | null
    try {
      answer = await nativeCall<PurchaseAnswer | null>('purchase', { sku, payload: userId })
    } catch (err) {
      return { kind: 'failed', code: err instanceof NativeError ? err.code : 'other' }
    }
    if (!answer || answer.status !== 'purchased') return { kind: 'cancelled' }
    const delivery = await deliver(store, { sku: answer.sku || sku, token: answer.token })
    if (delivery === 'granted') await usePremiumStore.getState().refresh()
    return { kind: 'delivered', delivery }
  } finally {
    busy = false
  }
}

/**
 * Sends every purchase the store still holds to the server again (paid while
 * offline, the app closed mid-purchase, a failed consume). True when one of
 * them turned Premium on. Safe to call often: one run at a time.
 */
export function recoverStorePurchases(): Promise<boolean> {
  const store = nativeStore()
  if (!store) return Promise.resolve(false)
  if (recovering) return recovering
  // A purchase is in flight: it delivers its own token.
  if (busy) return Promise.resolve(false)
  busy = true
  recovering = (async () => {
    let granted = false
    try {
      const owned = (await nativeCall<OwnedPurchase[] | null>('ownedPurchases')) ?? []
      for (const purchase of owned) {
        if (!purchase?.token || !purchase.sku || refused.has(purchase.token)) continue
        if ((await deliver(store, purchase)) === 'granted') granted = true
      }
    } catch {
      // The store app is missing or didn't answer: nothing to recover now.
    }
    if (granted) await usePremiumStore.getState().refresh()
    return granted
  })().finally(() => {
    busy = false
    recovering = null
  })
  return recovering
}

/** Tests only. */
export function resetNativeStoreForTests(): void {
  refused.clear()
  busy = false
  recovering = null
}
