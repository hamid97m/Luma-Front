import { useState, useEffect, useCallback, useRef } from 'react'
import { t } from '../i18n.js'
import { api } from '../api.js'
import { CardStack } from '../components/CardStack.js'
import { MatchPopup } from '../components/MatchPopup.js'
import { NotifyPrompt } from '../components/NotifyPrompt.js'
import { GiftPickerSheet } from '../components/gifts/GiftPickerSheet.js'
import { shouldPromptWriteAccess, haptic } from '../telegram.js'
import { DiscoveryEmpty } from '../components/DiscoveryEmpty.js'
import { SwipeLimited } from '../components/SwipeLimited.js'
import { PaywallSheet } from '../components/premium/PaywallSheet.js'
import { RewindSheet } from '../components/premium/RewindSheet.js'
import { DirectChatSheet } from '../components/premium/DirectChatSheet.js'
import { MessageRequestSheet } from '../components/requests/MessageRequestSheet.js'
import { useAuthStore, usePremiumStore, useRequestsStore } from '../store.js'
import { AskSheet } from '../components/ask/AskSheet.js'
import { AskResults } from './AskResults.js'
import { showToast, trackAsk, useAskConfigStore, useAskDecisionStore, useMyAsksStore } from '../components/ask/askUtils.js'
import type { DiscoveryProfile, SwipeResult, Match, DirectChatStatus, DirectChatResult } from '../types.js'
import { isInsideTelegram } from '../session.js'

const PREFETCH_THRESHOLD = 2
const TOAST_MS = 4000

// Server resetAt with a floor: a device clock ahead of the server would
// otherwise mount SwipeLimited already-expired and refetch-loop; the floor
// degrades that worst case into a gentle 5s poll.
const floorResetAt = (iso: string) => new Date(Math.max(Date.parse(iso), Date.now() + 5000)).toISOString()

interface Props {
  onOpenChat: (match: Match) => void
}

export function Discovery({ onOpenChat }: Props) {
  const [queue, setQueue] = useState<DiscoveryProfile[]>([])
  // Session history of swiped profiles, oldest→newest. Powers the premium
  // "rewind" button (client-side re-show); the recorded swipe is left as-is
  // and overwritten if the restored profile is re-swiped (POST /swipes upsert).
  const [history, setHistory] = useState<DiscoveryProfile[]>([])
  const [rewindSheetOpen, setRewindSheetOpen] = useState(false)
  const [rewindPaywallOpen, setRewindPaywallOpen] = useState(false)
  const [exhausted, setExhausted] = useState(false)
  const [loading, setLoading] = useState(true)
  const [swiping, setSwiping] = useState(false)
  const [activeMatch, setActiveMatch] = useState<NonNullable<SwipeResult['match']> | null>(null)
  const [showNotifyPrompt, setShowNotifyPrompt] = useState(false)
  const [giftTarget, setGiftTarget] = useState<{ id: string; name: string } | null>(null)
  // Every id swiped this session — outlives the queue, so a prefetch response
  // started before a swipe (and thus unaware of it) can't re-add that profile.
  const swipedIds = useRef<Set<string>>(new Set())
  // Profiles set aside for "ask a friend" — kept out of batches until she goes back to one.
  const parkedIds = useRef<Set<string>>(new Set())
  const [limitResetAt, setLimitResetAt] = useState<string | null>(null)
  const [paywallOpen, setPaywallOpen] = useState(false)
  // The member's own swipes per window, as the server counts it.
  const [swipeLimitSize, setSwipeLimitSize] = useState<number | null>(null)
  const [directChat, setDirectChat] = useState<DirectChatStatus>({ gate: 'free', remaining: 3, limit: 3, resetAt: null })
  const [chatTarget, setChatTarget] = useState<DiscoveryProfile | null>(null)
  const [chatMode, setChatMode] = useState<'paywall' | 'confirm' | 'limit'>('confirm')
  const [chatPaywallOpen, setChatPaywallOpen] = useState(false)
  const [starting, setStarting] = useState(false)
  // Writing a message request to this person (she accepts it before a chat opens).
  const [composeTarget, setComposeTarget] = useState<DiscoveryProfile | null>(null)
  const [composeError, setComposeError] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const askEnabled = useAskConfigStore((s) => s.enabled)
  const [askTarget, setAskTarget] = useState<DiscoveryProfile | null>(null)
  const [resultsAskId, setResultsAskId] = useState<string | null>(null)
  const askDecision = useAskDecisionStore((s) => s.pending)
  // Her open asks live in the Likes tab («منتظر نظر»); Discovery only keeps it fresh.
  const loadMyAsks = useMyAsksStore((s) => s.load)
  const premiumStatus = usePremiumStore((s) => s.status)
  // Buying premium clears the limit instantly (server stops gating; no refetch needed).
  const isMan = useAuthStore((s) => s.user?.gender === 'man')
  const isWoman = useAuthStore((s) => s.user?.gender === 'woman')
  // For cards without the server's `messageRequest` flag: someone who only sees
  // women always needs an opener; otherwise a 400 message_required says so.
  const seeksWomenOnly = useAuthStore((s) => s.user?.looking_for === 'women')
  const premiumActive =
    !!premiumStatus?.premiumUntil && new Date(premiumStatus.premiumUntil).getTime() > Date.now()
  const limited = limitResetAt != null && !premiumActive

  const fetchBatch = useCallback(async () => {
    const { profiles, exhausted: done, swipeLimit, directChat: dc } = await api.discovery.feed()
    setQueue((q) => {
      const seen = new Set(q.map((p) => p.id))
      return [...q, ...profiles.filter((p) => !seen.has(p.id) && !swipedIds.current.has(p.id) && !parkedIds.current.has(p.id))]
    })
    setExhausted(done)
    if (dc) setDirectChat(dc)
    if (swipeLimit?.limit) setSwipeLimitSize(swipeLimit.limit)
    if (swipeLimit?.limited && swipeLimit.resetAt) setLimitResetAt(floorResetAt(swipeLimit.resetAt))
    setLoading(false)
  }, [])

  useEffect(() => { fetchBatch() }, [fetchBatch])

  useEffect(() => {
    if (!toast) return
    const id = setTimeout(() => setToast(null), TOAST_MS)
    return () => clearTimeout(id)
  }, [toast])

  // Pass on a candidate from the results screen. The top card goes through the
  // normal swipe; anything else is recorded here so a later batch can't re-add it.
  const passFromResults = (id: string) => {
    if (queue[0]?.id === id) { swipe('pass'); return }
    swipedIds.current.add(id)
    setQueue((q) => q.filter((p) => p.id !== id))
    // Reload her asks only once the pass has closed the ask server-side.
    api.swipes.swipe(id, 'pass').then(() => loadMyAsks(), () => {})
  }

  // Decided straight from «منتظر نظر» (✕/♥ there): drop that card if it was brought back.
  const decidedTargets = useMyAsksStore((s) => s.decided)
  useEffect(() => {
    if (!decidedTargets.length) return
    decidedTargets.forEach((id) => { swipedIds.current.add(id); parkedIds.current.delete(id) })
    setQueue((q) => q.filter((p) => !decidedTargets.includes(p.id)))
  }, [decidedTargets])

  // App-level results (bot DM deep link) decision — applied once against the
  // current batch, then cleared whether or not the card was in it.
  useEffect(() => {
    if (!askDecision || loading) return
    useAskDecisionStore.getState().clear()
    const { targetId, decision } = askDecision
    if (decision === 'pass') { passFromResults(targetId); return }
    bringBack(targetId, askDecision.askId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askDecision, loading])

  // Back to an asked-about profile: to the top of the deck, loading it if it was set aside.
  const bringBack = (targetId: string, askId?: string) => {
    parkedIds.current.delete(targetId)
    const idx = queue.findIndex((p) => p.id === targetId)
    if (idx === 0) return
    if (idx > 0) { setQueue((q) => [q[idx], ...q.slice(0, idx), ...q.slice(idx + 1)]); return }
    if (!askId) return
    api.asks.profile(askId)
      .then(({ profile }) => {
        swipedIds.current.delete(profile.id)
        setQueue((q) => [profile, ...q.filter((p) => p.id !== profile.id)])
      })
      .catch(() => { showToast(t.ask.profileGone); loadMyAsks() })
  }

  // "Review profiles again" — re-check the feed (e.g. new people joined).
  const refresh = useCallback(() => {
    setLoading(true)
    setExhausted(false)
    setQueue([])
    setHistory([])
    fetchBatch()
  }, [fetchBatch])

  const swipe = async (direction: 'like' | 'pass') => {
    const [current, ...rest] = queue
    if (!current || swiping) return

    swipedIds.current.add(current.id)
    setHistory((h) => [...h, current])
    setSwiping(true)
    setQueue(rest)

    try {
      const result = await api.swipes.swipe(current.id, direction)
      if (current.ask) loadMyAsks()
      if (result.swipeLimit?.remaining === 0) setLimitResetAt(floorResetAt(result.swipeLimit.resetAt))
      if (result.matched && result.match) {
        const matched = result.match
        // Small delay so card animation can finish before popup.
        // Carry the card's premium flag — the swipe payload doesn't include it.
        setTimeout(() => setActiveMatch({
          ...matched,
          user: { ...matched.user, premium: current.premium },
        }), 400)
      }
      // Prefetch next batch when queue runs low
      if (rest.length <= PREFETCH_THRESHOLD && !exhausted) fetchBatch()
    } catch (err) {
      // The swipe never reached the server — put the card back.
      swipedIds.current.delete(current.id)
      setHistory((h) => (h[h.length - 1]?.id === current.id ? h.slice(0, -1) : h))
      setQueue((q) => [current, ...q])
      const status = (err as { status?: number } | null)?.status
      const message = err instanceof Error ? err.message : ''
      if (status === 403 && message.includes('swipe_limit')) {
        // request() throws Error(bodyText), so the 403 body's resetAt is parseable.
        let resetAt: string | null = null
        try { resetAt = (JSON.parse(message) as { resetAt?: string }).resetAt ?? null } catch { /* not JSON */ }
        setLimitResetAt(resetAt ? floorResetAt(resetAt) : new Date(Date.now() + 4 * 3600_000).toISOString())
        usePremiumStore.getState().refresh()
      }
      haptic.notification('error')
    } finally {
      setSwiping(false)
    }
  }

  // The swipe response only carries a minimal match shape (id + counterpart
  // identity, no photos/timestamps) — synthesize the fields Chat needs with
  // safe defaults for a match that (by definition) has no messages yet.
  const openMatchChat = () => {
    if (!activeMatch) return
    onOpenChat({
      id: activeMatch.id,
      matchedAt: new Date().toISOString(),
      user: { ...activeMatch.user, photos: [], age: null, bio: null, icebreakerPrompt: null, icebreakerAnswer: null },
      lastMessage: null,
      unreadCount: 0,
    })
    setActiveMatch(null)
  }

  // Same synthesis as openMatchChat, for a match created via the direct-chat
  // route (its response carries the same minimal id + counterpart shape).
  const openDirectChat = (
    match: NonNullable<DirectChatResult['match']>,
    premium?: boolean,
  ) => {
    onOpenChat({
      id: match.id,
      // An existing chat keeps its real date — "now" would put it under the reply limit.
      matchedAt: match.matchedAt,
      user: { telegramId: 0, username: null, ...match.user, premium, photos: [], age: null, bio: null, icebreakerPrompt: null, icebreakerAnswer: null },
      lastMessage: null,
      unreadCount: 0,
    })
  }

  const openCompose = (profile: DiscoveryProfile) => {
    setComposeError(null)
    setComposeTarget(profile)
  }

  // Her answer is pending: move on. No swipe is recorded — the server keeps
  // the profile out of the deck while the request waits.
  const advancePast = (profile: DiscoveryProfile) => {
    swipedIds.current.add(profile.id)
    const rest = queue.filter((p) => p.id !== profile.id)
    setQueue((q) => q.filter((p) => p.id !== profile.id))
    if (rest.length <= PREFETCH_THRESHOLD && !exhausted) fetchBatch().catch(() => {})
  }

  const startDirectChat = async (profile: DiscoveryProfile, text?: string) => {
    if (starting) return
    setStarting(true)
    setComposeError(null)
    try {
      const { match, request, directChat: dc } = text
        ? await api.directChat.start(profile.id, text)
        : await api.directChat.start(profile.id)
      setChatTarget(null)
      setComposeTarget(null)
      // Trust the server's post-consume window (remaining + resetAt). It's only
      // present when a NEW match was created for a quota user — so re-chatting the
      // same person (existing match) never decrements, and the limit countdown
      // always has a real resetAt.
      if (dc) setDirectChat((d) => ({ ...d, remaining: dc.remaining, resetAt: dc.resetAt }))
      if (match) {
        openDirectChat(match, profile.premium)
      } else if (request) {
        haptic.notification('success')
        setToast(t.requests.sentToast)
        advancePast(profile)
        useRequestsStore.getState().loadSent()
        if (profile.ask) loadMyAsks()
      }
    } catch (err) {
      const status = (err as { status?: number } | null)?.status
      const message = err instanceof Error ? err.message : ''
      if (status === 403 && message.includes('direct_chat_limit')) {
        let resetAt: string | null = null
        try { resetAt = (JSON.parse(message) as { resetAt?: string }).resetAt ?? null } catch { /* not JSON */ }
        setDirectChat((d) => ({ ...d, gate: 'quota', remaining: 0, resetAt }))
        setComposeTarget(null)
        setChatMode('limit')
        setChatTarget(profile)
      } else if (status === 403 && message.includes('premium_required')) {
        setComposeTarget(null)
        setChatMode('paywall')
        setChatTarget(profile)
        usePremiumStore.getState().refresh()
      } else if (status === 400 && message.includes('message_required') && !text) {
        setChatTarget(null)
        openCompose(profile)
      } else {
        haptic.notification('error')
        setChatTarget(null)
        // The sheet (if it's open) stays up so the text isn't lost.
        setComposeError(message.includes('too_many_pending') ? t.requests.tooManyPending : t.requests.sendError)
      }
    } finally {
      setStarting(false)
    }
  }

  const handleChatClick = (profile: DiscoveryProfile) => {
    // Within today's quota (or ungated): write the opener, or — for a target who
    // needs no request — chat directly, no sheet.
    // A 403 from the server (limit hit / premium expired) still surfaces the
    // right sheet via startDirectChat's catch.
    if (directChat.gate === 'free' || (directChat.gate === 'quota' && directChat.remaining > 0)) {
      if (profile.messageRequest ?? seeksWomenOnly) openCompose(profile)
      else startDirectChat(profile)
      return
    }
    // Non-premium → paywall pitch; premium who used all 3 today → limit sheet.
    setChatMode(directChat.gate === 'paywall' ? 'paywall' : 'limit')
    setChatTarget(profile)
  }

  // Rewind: re-show the most-recently-swiped profile (client-side only). The
  // recorded swipe stays; re-swiping upserts over it. Removing the id from
  // swipedIds keeps a future prefetch from filtering the restored card back out.
  const goBack = () => {
    if (swiping) return
    const prev = history[history.length - 1]
    if (!prev) return
    setHistory((h) => h.slice(0, -1))
    swipedIds.current.delete(prev.id)
    setQueue((q) => [prev, ...q])
  }

  const handleBack = () => {
    if (premiumActive) goBack()
    else { haptic.impact('medium'); setRewindSheetOpen(true) }
  }

  const toastNode = toast && (
    <div className="fixed inset-x-4 z-50 flex justify-center pointer-events-none" style={{ bottom: 'calc(96px + var(--tg-safe-bottom))' }}>
      <p role="status" className="max-w-md bg-surface-high text-txt text-[14px] text-center rounded-m3-lg px-4 py-3 shadow-m3-1">
        {toast}
      </p>
    </div>
  )

  // Rendered on top of both the main card stack and the limited screen: a
  // like that lands as the last free swipe can both match AND trip the limit, so
  // the match popup must still show even while `limited` is true.
  const matchPopupNode = (
    <>
      {activeMatch && (
        <MatchPopup
          match={activeMatch}
          onClose={() => {
            setActiveMatch(null)
            // They just matched but the bot still can't reach them — second
            // (and last) chance this session to ask for notifications.
            if (shouldPromptWriteAccess()) setShowNotifyPrompt(true)
          }}
          onMessage={openMatchChat}
        />
      )}
      {showNotifyPrompt && <NotifyPrompt onDone={() => setShowNotifyPrompt(false)} />}
    </>
  )

  // Ask sheet + results — mounted in every branch (incl. the empty deck), so
  // asking about the last card can't unmount the share step mid-way.
  const askNodes = (
    <>
      {askTarget && (
        <AskSheet
          open
          target={{ id: askTarget.id, name: askTarget.name }}
          onClose={() => setAskTarget(null)}
          onCreated={(ask) => {
            // Set aside while friends weigh in: she moves on to the next profile and
            // comes back from "my asks". No swipe is recorded (that would close the ask).
            const id = askTarget.id
            parkedIds.current.add(id)
            parkedIds.current.add(ask.targetId)
            const rest = queue.filter((p) => p.id !== id && p.id !== ask.targetId)
            setQueue((q) => q.filter((p) => p.id !== id && p.id !== ask.targetId))
            if (rest.length <= PREFETCH_THRESHOLD && !exhausted) fetchBatch()
            useMyAsksStore.getState().upsert(ask)
            loadMyAsks()
          }}
          onExists={(askId) => setResultsAskId(askId)}
        />
      )}
      {resultsAskId && (
        <AskResults
          askId={resultsAskId}
          onClose={() => setResultsAskId(null)}
          onReply={(detail) => {
            setResultsAskId(null)
            bringBack(detail.target?.id ?? detail.targetId, detail.id)
          }}
          onPass={(detail) => {
            setResultsAskId(null)
            passFromResults(detail.target?.id ?? detail.targetId)
            useMyAsksStore.getState().remove(detail.id)
          }}
        />
      )}
    </>
  )

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full bg-bg text-txt">
        <img src="/luma-icon.png" alt="" className="w-14 h-14 rounded-m3-lg animate-pulse-heart select-none" />
      </div>
    )
  }

  if (limited) {
    return (
      <div className="h-full bg-bg text-txt flex flex-col">
        <SwipeLimited
          resetAt={limitResetAt!}
          limit={swipeLimitSize ?? (isWoman ? 20 : 10)}
          onExpired={() => { setLimitResetAt(null); refresh() }}
          onGetPremium={() => { haptic.impact('medium'); setPaywallOpen(true) }}
        />
        <PaywallSheet
          open={paywallOpen}
          onClose={() => setPaywallOpen(false)}
          subtitle={t.swipeLimit.paywallSubtitle}
          source="swipe_limit"
        />
        {matchPopupNode}
      </div>
    )
  }

  if (exhausted && queue.length === 0) {
    return (
      <>
        <div className="h-full bg-bg text-txt flex flex-col">
          <DiscoveryEmpty onReview={refresh} />
          {toastNode}
        </div>
        {askNodes}
      </>
    )
  }

  return (
    <>
      <>
      <CardStack
        profiles={queue}
        onLike={() => swipe('like')}
        onPass={() => swipe('pass')}
        disabled={swiping}
        onBack={handleBack}
        canGoBack={history.length > 0}
        backLocked={!premiumActive}
        giftHint={isMan}
        // Gifts are paid with Telegram Stars — no gift entry on web / the Android app.
        onGiftClick={isInsideTelegram() ? (profile) => setGiftTarget({ id: profile.id, name: profile.name }) : undefined}
        onChatClick={handleChatClick}
        onAskClick={askEnabled ? (profile) => {
          trackAsk({ name: 'ask_entry_tap', props: { source: 'discovery' } })
          // Already asked about this person → straight to the results.
          if (profile.ask) setResultsAskId(profile.ask.id)
          else setAskTarget(profile)
        } : undefined}
        onAskBadgeClick={(profile) => profile.ask && setResultsAskId(profile.ask.id)}
      />
      {composeTarget && (
        <MessageRequestSheet
          key={composeTarget.id}
          recipientName={composeTarget.name}
          remaining={directChat.gate === 'quota' ? directChat.remaining : null}
          sending={starting}
          error={composeError}
          onClose={() => setComposeTarget(null)}
          onSend={(text) => startDirectChat(composeTarget, text)}
        />
      )}
      {chatTarget && (
        <DirectChatSheet
          open={!chatPaywallOpen}
          onClose={() => setChatTarget(null)}
          recipientName={chatTarget.name}
          mode={chatMode}
          remaining={directChat.remaining}
          resetAt={directChat.resetAt}
          starting={starting}
          onStart={() => startDirectChat(chatTarget)}
          onGoPremium={() => { haptic.impact('medium'); setChatPaywallOpen(true) }}
        />
      )}
      <PaywallSheet
        open={chatPaywallOpen}
        onClose={() => { setChatPaywallOpen(false); setChatTarget(null) }}
        subtitle={t.directChat.paywallSubtitle}
        source="direct_chat"
      />
      <RewindSheet
        open={rewindSheetOpen}
        onClose={() => setRewindSheetOpen(false)}
        onGoPremium={() => { haptic.impact('medium'); setRewindSheetOpen(false); setRewindPaywallOpen(true) }}
      />
      <PaywallSheet
        open={rewindPaywallOpen}
        onClose={() => setRewindPaywallOpen(false)}
        subtitle={t.rewind.paywallSubtitle}
        source="rewind"
      />
      {giftTarget && (
        <GiftPickerSheet
          open={true}
          onClose={() => setGiftTarget(null)}
          target={{ context: 'discovery', targetUserId: giftTarget.id }}
          recipientName={giftTarget.name}
          onSent={() => {
            window.Telegram?.WebApp?.showAlert?.(t.gifts.sentToast(giftTarget.name))
            setGiftTarget(null)
          }}
        />
      )}
      {toastNode}
      {matchPopupNode}
      </>
      {askNodes}
    </>
  )
}
