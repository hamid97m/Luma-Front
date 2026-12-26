import { useEffect, useRef, useState } from 'react'
import { t } from '../../i18n.js'
import { haptic } from '../../telegram.js'
import { nativeStore, NativeError } from '../../native.js'
import {
  buyStoreProduct, planServerToman, planSku, recoverStorePurchases, storePrices,
  type Delivery, type StorePrice,
} from '../../nativeStore.js'
import { useAuthStore, usePremiumStore } from '../../store.js'
import { Icon, Sheet } from '../ui'
import { ReplyFreeCard, type ReplyFrom } from './ReplyFreeCard.js'
import { trackPaywall, type PaywallSource } from '../../paywallTrack.js'

interface Props {
  onClose: () => void
  subtitle?: string
  replyFrom?: ReplyFrom
  source?: PaywallSource
}

type Notice = { tone: 'error' | 'info'; text: string }

/** What the plan costs: the store's own price, or the server's copy of it. */
interface Shown {
  toman: number
  text: string
}

// Android app: Premium is bought through the build's store (Cafe Bazaar or
// Myket), at the store's own prices. Replaces the Stars / card checkout.
export function StorePaywall({ onClose, subtitle, replyFrom, source }: Props) {
  const store = nativeStore()
  const status = usePremiumStore((s) => s.status)
  const storeName = store ? t.premium.store.names[store] : ''
  const plans = store && status?.enabled !== false
    ? (status?.plans ?? []).filter((p) => !!planSku(p, store))
    : []
  const skuKey = store ? plans.map((p) => planSku(p, store)).join(',') : ''

  // null: still asking the store.
  const [prices, setPrices] = useState<Record<string, StorePrice> | null>(null)
  const [storeMissing, setStoreMissing] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  // A purchase paid earlier but never confirmed is settled before anything is sold again.
  useEffect(() => {
    recoverStorePurchases().then((granted) => {
      if (granted && mounted.current) {
        haptic.notification('success')
        onClose()
      }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Prices come from the store itself.
  useEffect(() => {
    if (!store || !skuKey) return
    let cancelled = false
    setPrices(null)
    storePrices(skuKey.split(','))
      .then((map) => { if (!cancelled) setPrices(map) })
      .catch((err: unknown) => {
        if (cancelled) return
        if (err instanceof NativeError && err.code === 'unavailable') {
          setStoreMissing(true)
          trackPaywall('store_missing', { source, detail: 'prices' })
        }
        setPrices({})
      })
    return () => { cancelled = true }
  }, [store, skuKey])

  const shownPrice = (planId: string): Shown | null => {
    const plan = plans.find((p) => p.id === planId)
    if (!plan || !store) return null
    const fromStore = prices?.[planSku(plan, store) ?? '']
    if (fromStore && (fromStore.toman > 0 || fromStore.text)) {
      return { toman: fromStore.toman, text: fromStore.toman > 0 ? t.premium.priceToman(fromStore.toman) : fromStore.text }
    }
    const server = planServerToman(plan, store)
    return server != null && server > 0 ? { toman: server, text: t.premium.priceToman(server) } : null
  }

  const perWeek = (planId: string): number | null => {
    const plan = plans.find((p) => p.id === planId)
    const price = shownPrice(planId)
    if (!plan || !price || price.toman <= 0) return null
    return Math.round(price.toman / (Math.max(1, plan.durationDays) / 7))
  }
  const priced = prices ? plans.filter((p) => perWeek(p.id) != null) : []
  const bestValueId = priced.length > 1
    ? priced.reduce((a, b) => ((perWeek(b.id) ?? 0) < (perWeek(a.id) ?? 0) ? b : a)).id
    : null

  useEffect(() => {
    if (selectedId != null || plans.length === 0 || prices == null) return
    setSelectedId(bestValueId ?? plans[0].id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plans.length, prices, selectedId])

  const selected = plans.find((p) => p.id === selectedId) ?? null

  const deliveryNotice = (delivery: Delivery): Notice | null => {
    if (delivery === 'granted') return null
    if (delivery === 'token_used') return { tone: 'error', text: t.premium.store.tokenUsed }
    if (delivery === 'store_down') return { tone: 'error', text: t.premium.store.tempUnavailable }
    if (delivery === 'rejected') return { tone: 'error', text: t.premium.store.contactSupport }
    return { tone: 'info', text: t.premium.store.received }
  }

  const handleBuy = async () => {
    const userId = useAuthStore.getState().user?.id
    const sku = selected && store ? planSku(selected, store) : null
    if (!sku || !userId || busy) return
    haptic.impact('medium')
    setBusy(true)
    setNotice(null)
    const days = `${selected!.durationDays}d`
    trackPaywall('buy_tap', { source, detail: days })
    const result = await buyStoreProduct(sku, userId)
    // Recorded even when the sheet is gone: the outcome is what matters.
    if (result.kind === 'cancelled') trackPaywall('buy_cancel', { source })
    else if (result.kind === 'failed') trackPaywall(result.code === 'unavailable' ? 'store_missing' : 'buy_failed', { source, detail: result.code })
    else if (result.delivery === 'granted') trackPaywall('buy_ok', { source, detail: days })
    else trackPaywall('buy_failed', { source, detail: `delivery:${result.delivery}` })
    if (!mounted.current) return
    setBusy(false)
    if (result.kind === 'cancelled') return
    if (result.kind === 'failed') {
      if (result.code === 'unavailable') {
        setStoreMissing(true)
        return
      }
      if (result.code === 'already_owned') {
        // Paid before and never confirmed: settle that one instead of charging again.
        const granted = await recoverStorePurchases()
        if (!mounted.current) return
        if (granted) {
          haptic.notification('success')
          onClose()
        } else {
          setNotice({ tone: 'info', text: t.premium.store.received })
        }
        return
      }
      setNotice({ tone: 'error', text: result.code === 'network' ? t.login.errors.network : t.premium.store.failed })
      return
    }
    const next = deliveryNotice(result.delivery)
    if (!next) {
      haptic.notification('success')
      onClose()
      return
    }
    setNotice(next)
  }

  const benefits = [
    { icon: 'heart', label: t.premium.benefitSwipes },
    { icon: 'message', label: t.premium.benefitChat },
    { icon: 'eye', label: t.premium.benefitLikes },
  ] as const

  const spinner = (
    <div className="flex flex-col items-center justify-center py-10">
      <div
        className="w-7 h-7 border-[3px] border-primary-container border-t-primary rounded-full"
        style={{ animation: 'lumaSpin .8s linear infinite' }}
      />
    </div>
  )

  return (
    <Sheet
      open
      onClose={onClose}
      title={
        <span className="flex items-center gap-2 text-[22px]">
          <Icon name="sparkle" size={20} className="text-gold" />
          {t.premium.title}
        </span>
      }
    >
      {replyFrom
        ? <ReplyFreeCard person={replyFrom} />
        : <p className="text-txt2 text-[14px] mb-3.5 -mt-1">{subtitle ?? t.premium.subtitle}</p>}

      <div className="grid grid-cols-3 gap-2 mb-4">
        {benefits.map((b) => (
          <div key={b.icon} className="bg-surface rounded-m3-md px-2 py-2.5 flex flex-col items-center gap-1.5 text-center">
            <Icon name={b.icon} size={18} className="text-primary" />
            <span className="text-[11px] font-medium leading-tight text-txt">{b.label}</span>
          </div>
        ))}
      </div>

      {!store ? (
        <p className="text-txt2 text-[14px] text-center py-10" data-testid="store-paywall-no-store">{t.premium.store.unavailableBuild}</p>
      ) : status == null ? (
        spinner
      ) : plans.length === 0 ? (
        <p className="text-txt2 text-[14px] text-center py-10">{t.premium.noPlans}</p>
      ) : prices == null ? (
        spinner
      ) : (
        <>
          {storeMissing && (
            <div role="alert" className="flex items-start gap-2 w-full rounded-m3-md bg-error-container px-4 py-3 mb-3 text-[13px] text-error">
              <Icon name="alert-triangle" size={18} className="flex-none mt-px" />
              <span>{t.premium.store.installStore(storeName)}</span>
            </div>
          )}
          {notice && (
            <p role="alert" className={`text-[14px] mb-3 ${notice.tone === 'error' ? 'text-error' : 'text-txt'}`}>{notice.text}</p>
          )}

          <div className="flex flex-col gap-2 mb-3.5">
            {plans.map((plan) => {
              const isSelected = plan.id === selectedId
              const price = shownPrice(plan.id)
              const week = perWeek(plan.id)
              return (
                <button
                  key={plan.id}
                  type="button"
                  data-testid="store-plan"
                  onClick={() => { if (!busy) { haptic.selection(); setSelectedId(plan.id) } }}
                  disabled={busy}
                  className={`text-start rounded-m3-md px-4 py-3.5 border-2 transition-colors disabled:opacity-50 ${
                    isSelected ? 'border-primary bg-primary-container' : 'border-transparent bg-surface'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-[15px] text-txt flex items-center gap-2">
                      {plan.title}
                      {plan.id === bestValueId && (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full text-primary" style={{ background: 'var(--prtint)' }}>
                          {t.premium.bestValue}
                        </span>
                      )}
                    </span>
                  </div>
                  {plan.description && <div className="text-[12px] text-txt2 mt-0.5">{plan.description}</div>}
                  <div className="flex items-baseline gap-2 mt-2">
                    {price && <span dir="ltr" className="font-bold text-[16px] text-txt">{price.text}</span>}
                    <span className="text-[12px] text-txt2">{price ? '· ' : ''}{t.premium.days(plan.durationDays)}</span>
                    {week != null && (
                      <span dir="ltr" className="ms-auto text-[12px] text-txt2">{t.premium.perWeekToman(week)}</span>
                    )}
                  </div>
                </button>
              )
            })}
          </div>

          <button
            type="button"
            data-testid="store-buy"
            onClick={handleBuy}
            disabled={!selected || busy}
            className="w-full h-12 rounded-full bg-gold-btn text-[#241A00] font-medium text-[15px] flex items-center justify-center transition-opacity disabled:opacity-45"
          >
            {busy ? (
              <span className="w-5 h-5 border-2 border-[#241A00] border-t-transparent rounded-full" style={{ animation: 'lumaSpin .8s linear infinite' }} />
            ) : selected ? (
              (() => {
                const price = shownPrice(selected.id)
                return price && price.toman > 0 ? t.premium.payToman(price.toman) : t.premium.store.buy
              })()
            ) : (
              t.premium.selectPrompt
            )}
          </button>

          <div className="flex items-center justify-center gap-1.5 mt-3">
            <Icon name="lock" size={13} className="text-txt3" />
            <span className="text-[12px] text-txt3">{t.premium.store.payHint(storeName)}</span>
          </div>
          <p className="text-center text-[12px] text-txt2 mt-2.5 mb-0">{t.premium.socialProof}</p>
        </>
      )}
    </Sheet>
  )
}
