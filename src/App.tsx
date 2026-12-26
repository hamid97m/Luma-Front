import { useEffect, useRef, useState } from 'react'
import { api, onAccountPaused, type AuthUser } from './api.js'
import { clearSessionToken, getSessionToken, isInsideTelegram, onSessionEnded, setSessionToken } from './session.js'
import { initTelegram, notifyPromptDismissedRecently, shouldPromptWriteAccessOnLaunch, useBackButton } from './telegram.js'
import { isNative, nativeCall } from './native.js'
import { clearChatNotification, useNativeApp } from './nativeApp.js'
import { useAuthStore, usePremiumStore, useReferralStore, useRequestsStore } from './store.js'
import { startRealtime, stopRealtime, subscribe } from './realtime.js'
import { seedPresence } from './presence.js'
import { cacheGender, markReturningUser } from './utils/returningUser.js'
import { Splash } from './screens/Splash.js'
import { Reconnect } from './screens/Reconnect.js'
import { Blocked } from './screens/Blocked.js'
import { PhotoRequired } from './screens/PhotoRequired.js'
import { FaceVerify } from './screens/FaceVerify.js'
import { onFaceVerificationRequired } from './faceGate.js'
import { Onboarding } from './screens/Onboarding.js'
import { LanguagePicker } from './screens/LanguagePicker.js'
import { Login } from './screens/Login.js'
import { t, useLocaleStore } from './i18n.js'
import { stopSignupTracking, track, trackAppOpen, trackAuthFailed, trackAuthResolved, trackLoginView, trackSubmitOk } from './signupTrack.js'
import { decisiveTelegramLocale, isLocale, isLocaleChosenHere, isLocalePending, markLocaleChosen, setLocalePending, type Locale } from './i18n/locale.js'
import { prefetchGeoCountry } from './i18n/geo.js'
import { Discovery } from './screens/Discovery.js'
import { Likes } from './screens/Likes.js'
import { Matches } from './screens/Matches.js'
import { MyProfile } from './screens/MyProfile.js'
import { Chat } from './screens/Chat.js'
import { Support } from './screens/Support.js'
import { PaywallSheet } from './components/premium/PaywallSheet.js'
import { VerifyFlowOverlay } from './components/verified/VerifyFlowOverlay.js'
import { InviteSheet } from './components/referrals/InviteSheet.js'
import { BottomNav } from './components/BottomNav.js'
import { NotifyPrompt } from './components/NotifyPrompt.js'
import { AskLink } from './screens/AskLink.js'
import { AskMember } from './screens/AskMember.js'
import { AskResults } from './screens/AskResults.js'
import { readAskLaunch, useAskConfigStore, useAskDecisionStore, useMyAsksStore } from './components/ask/askUtils.js'
import type { Match, UserProfile } from './types.js'

type Screen = 'splash' | 'login' | 'onboarding' | 'main' | 'reconnect' | 'blocked' | 'photoRequired' | 'faceVerify'
type Tab = 'discovery' | 'likes' | 'matches' | 'profile'

const TABS: readonly Tab[] = ['discovery', 'likes', 'matches', 'profile']

// Deep link: a bot message's webApp button opens the app at WEB_URL?screen=<tab>.
// Read it once at launch; only the four main tabs are valid targets.
function readDeepLinkTab(): Tab | null {
  try {
    const s = new URLSearchParams(window.location.search).get('screen')
    return s && (TABS as readonly string[]).includes(s) ? (s as Tab) : null
  } catch {
    return null
  }
}

// Deep link: a new-message notification button opens WEB_URL?screen=matches&chat=<matchId>.
// Read the match id once at launch so we can open that conversation directly.
function readDeepLinkChat(): string | null {
  try {
    return new URLSearchParams(window.location.search).get('chat')
  } catch {
    return null
  }
}

// Deep link: the "new message request" DM opens WEB_URL?screen=matches&tab=requests.
function readDeepLinkRequests(): boolean {
  try {
    const q = new URLSearchParams(window.location.search)
    return q.get('screen') === 'matches' && q.get('tab') === 'requests'
  } catch {
    return false
  }
}

// Deep link: WEB_URL?screen=plans opens the premium plans sheet on launch
// (used by broadcasts / bot buttons to send users straight to the paywall).
function readDeepLinkPlans(): boolean {
  try {
    return new URLSearchParams(window.location.search).get('screen') === 'plans'
  } catch {
    return false
  }
}

// Deep links for "ask a friend": WEB_URL?screen=ask&r=<recipientId> (member
// answer screen, from the bot DM) and WEB_URL?screen=ask_result&id=<askId>
// (requester results, from the "<name> answered" DM).
function readDeepLinkAsk(): { kind: 'answer'; recipientId: string } | { kind: 'result'; askId: string } | null {
  try {
    const q = new URLSearchParams(window.location.search)
    const s = q.get('screen')
    const r = q.get('r')
    const id = q.get('id')
    if (s === 'ask' && r) return { kind: 'answer', recipientId: r }
    if (s === 'ask_result' && id) return { kind: 'result', askId: id }
    return null
  } catch {
    return null
  }
}

// The intro splash plays once per page load. A locale change remounts the
// keyed <App> (see main.tsx) — that remount must not replay the 2.6 s intro.
let splashPlayed = false

// The ask-link flow and the ask deep links are read from launch params that
// persist for the whole session. Once left/closed they must stay consumed, or
// the locale remount of the keyed <App> would re-enter them.
let askLaunchConsumed = false
let askDeepLinkConsumed = false

/** Resume a stored session. In the Android app the first request of a launch
 * can fail just after the network changes (VPN on/off, Wi-Fi ↔ mobile data),
 * so a request that got no answer is tried a few more times before the
 * Reconnect screen; an answer from the server (any status) is final. */
async function loadSignedInUser() {
  const tries = 'LumiNative' in window ? 4 : 1
  for (let attempt = 1; ; attempt++) {
    try {
      return await api.auth.me()
    } catch (err) {
      const answered = (err as { status?: number } | null)?.status != null
      if (answered || attempt >= tries) throw err
      await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** (attempt - 1)))
    }
  }
}

/** Tests only: forget that the ask launch / deep link were consumed. */
export function resetAskLaunchState(): void {
  askLaunchConsumed = false
  askDeepLinkConsumed = false
}

/** Reconcile the server's saved locale with the local store on launch.
 * Server wins — unless a Settings change failed to reach it, in which case
 * the local value is re-sent first (and the pending flag cleared on success). */
export function syncLocaleFromServer(serverLocale: Locale | null | undefined): 'kept' | 'synced' | 'resent' {
  const local = useLocaleStore.getState().locale
  if (isLocalePending()) {
    api.profile.setLocale(local).then(() => setLocalePending(false)).catch(() => {})
    return 'resent'
  }
  if (isLocale(serverLocale) && serverLocale !== local) {
    useLocaleStore.getState().setLocale(serverLocale)
    return 'synced'
  }
  return 'kept'
}

/** A finished profile with no saved locale (onboarded by a frontend that
 * predates the picker) never reaches the picker — persist the device-detected
 * locale so bot messages match the UI language. Returns whether it did. */
export function healMissingLocale(serverLocale: Locale | null): boolean {
  if (serverLocale !== null) return false
  api.profile.setLocale(useLocaleStore.getState().locale).catch(() => {})
  return true
}

export function App() {
  // Inside Telegram initData always wins; a stored web session token is ignored.
  const initDataRaw = isInsideTelegram() ? window.Telegram?.WebApp?.initData ?? null : null
  // startapp=ask_<token> → the ask-link flow runs before (and instead of) the
  // normal auth/onboarding gate; leaving it continues into the regular launch.
  const [askLaunch, setAskLaunch] = useState(() => (initDataRaw && !askLaunchConsumed ? readAskLaunch() : null))
  const askToken = askLaunch?.token ?? null
  const [askDeepLink, setAskDeepLink] = useState(() => (askDeepLinkConsumed ? null : readDeepLinkAsk()))
  const closeAskDeepLink = () => {
    askDeepLinkConsumed = true
    setAskDeepLink(null)
  }
  const { setUser, setInitDataRaw } = useAuthStore()
  const [screen, setScreen] = useState<Screen>('splash')
  const [splashDone, setSplashDone] = useState(splashPlayed)
  const [authResult, setAuthResult] = useState<Exclude<Screen, 'splash'> | null>(null)
  // Signup: the face check is an onboarding step (auth `faceVerificationSignup`).
  const [faceSignup, setFaceSignup] = useState(false)
  // Locale the server returned from /auth/verify. Reconciled with the local
  // store only once the splash is over (see the advance effect below).
  const [serverLocale, setServerLocale] = useState<Locale | null | undefined>(undefined)
  // First-open language picker gate. A choice made on this device *by this
  // Telegram account* counts (and survives the keyed App remount that follows
  // Continue); a locale saved on the server (every existing user, backfilled
  // to 'fa') counts too — see the verify handler below. Keyed per account
  // because localStorage is shared by all accounts on one Telegram client.
  const [localeChosen, setLocaleChosen] = useState(() => isLocaleChosenHere())
  const [tab, setTab] = useState<Tab>(() => readDeepLinkTab() ?? 'discovery')
  const [activeChatMatch, setActiveChatMatch] = useState<Match | null>(null)
  const [chatDeepLinkDone, setChatDeepLinkDone] = useState(false)
  // ?screen=plans → open the premium plans sheet once we reach the main app.
  const [plansOpen, setPlansOpen] = useState(() => readDeepLinkPlans())
  const [matchesRefreshKey, setMatchesRefreshKey] = useState(0)
  const [matchesBadge, setMatchesBadge] = useState(0)
  const requestsCount = useRequestsStore((s) => s.received.length)
  const [likesBadge, setLikesBadge] = useState(0)
  const [showNotifyPrompt, setShowNotifyPrompt] = useState(false)
  const [showSupport, setShowSupport] = useState(false)
  // Bot handle from the banned 401 — the Blocked screen deep-links there.
  const [supportBot, setSupportBot] = useState<string | null>(null)
  // Set when the 401 was a temporary suspension (`error: 'suspended'`) — the
  // Blocked screen then shows "suspended until <date>" instead of the ban copy.
  const [suspendedUntil, setSuspendedUntil] = useState<string | null>(null)
  // Once a tab has been visited, keep it mounted (hidden via CSS) instead of
  // unmounting — avoids refetching and a loading flash on every tab switch.
  const [visited, setVisited] = useState<Record<Tab, boolean>>(() => {
    const d = readDeepLinkTab()
    return {
      discovery: true,
      likes: d === 'likes',
      matches: d === 'matches',
      profile: d === 'profile',
    }
  })

  // One-time Telegram setup: ready/expand, fullscreen, swipe-lock, safe-area vars.
  useEffect(() => { initTelegram() }, [])

  // Signup funnel: held until auth tells a new user from a returning one.
  useEffect(() => { trackAppOpen() }, [])
  useEffect(() => {
    if (screen === 'login') trackLoginView()
    if (screen === 'onboarding' && !localeChosen) track('picker_view', { step: 'picker' })
  }, [screen, localeChosen])

  // Mid-session pause (AI photo reject or report auto-pause): drop overlays
  // and lock the app on the "upload a fresh photo" screen. Redeploy 2026-10-16T19:05.
  useEffect(() => onAccountPaused(() => {
    setActiveChatMatch(null)
    setShowSupport(false)
    setPlansOpen(false)
    setShowNotifyPrompt(false)
    setScreen('photoRequired')
  }), [])

  // Mid-session face-verification requirement (admin asked for a selfie
  // check): same lock-down, onto the FaceVerify screen. A pause wins.
  useEffect(() => onFaceVerificationRequired(() => {
    setActiveChatMatch(null)
    setShowSupport(false)
    setPlansOpen(false)
    setShowNotifyPrompt(false)
    setScreen((s) => (s === 'photoRequired' ? s : 'faceVerify'))
  }), [])

  // Website only: the account was banned mid-use (see endSession in
  // session.ts) — drop overlays and go to Blocked. A sign-out / rejected
  // session reloads the page instead, so it never reaches here.
  useEffect(() => onSessionEnded((end) => {
    setActiveChatMatch(null)
    setShowSupport(false)
    setPlansOpen(false)
    setShowNotifyPrompt(false)
    if (end.kind === 'banned' && handleBanned(end.error)) {
      setScreen('blocked')
      return
    }
    setAuthResult('login')
    setScreen('login')
  }), [])

  // Catch a pause even if the user is sitting still (no swipe / send).
  useEffect(() => {
    if (screen !== 'main') return
    const id = setInterval(() => { api.profile.get().catch(() => {}) }, 8_000)
    return () => clearInterval(id)
  }, [screen])

  useEffect(() => {
    setVisited((v) => (v[tab] ? v : { ...v, [tab]: true }))
  }, [tab])

  // Shared back-to-matches handler — used by both the Telegram BackButton and
  // any in-chat action (e.g. after reporting) that needs to leave the chat.
  const closeChat = () => {
    setActiveChatMatch(null)
    setMatchesRefreshKey((k) => k + 1)
  }

  // Back-press closes the chat overlay. Sheets/Support push their own handler
  // on top of this via the shared back-button stack (see telegram.ts), so
  // whichever overlay is topmost gets the back-press.
  useBackButton(!!activeChatMatch, closeChat)

  // Discovery/Likes synthesize a minimal Match (no photos or profile details)
  // from the swipe/direct-chat response. Open it right away, then swap in the
  // full match — only while that same chat is still the one open.
  const openChat = (match: Match) => {
    setActiveChatMatch(match)
    if (match.user.photos.length > 0) return
    api.matches.list()
      .then(({ matches }) => {
        seedPresence(matches)
        const full = matches.find((m) => m.id === match.id)
        if (full) setActiveChatMatch((cur) => (cur?.id === match.id ? full : cur))
      })
      .catch(() => {})
  }

  useEffect(() => {
    if (screen !== 'main') return
    api.matches.unreadCount().then(({ count }) => setMatchesBadge(count))
    api.likes.unreadCount().then(({ count }) => setLikesBadge(count))
  }, [screen, matchesRefreshKey, tab])

  // Message requests feed the Matches badge; `request` is the live nudge.
  useEffect(() => {
    if (screen === 'main') useRequestsStore.getState().loadReceived()
  }, [screen, tab])
  useEffect(() => {
    if (screen !== 'main') return
    const unsubscribe = subscribe((ev) => {
      if (ev.type === 'request' || ev.type === 'sync') useRequestsStore.getState().loadReceived()
    })
    return () => {
      unsubscribe()
      useRequestsStore.getState().reset() // never show one account's requests to the next
    }
  }, [screen])

  // Live chat stream — open only inside the main app.
  useEffect(() => {
    if (screen !== 'main') return
    startRealtime()
    return () => stopRealtime()
  }, [screen])

  // Matches badge follows live events: a message from the other person in a
  // chat that isn't open, any change to their messages (read elsewhere, edits,
  // deletes), or a resync. Debounced — read receipts arrive in bursts.
  const activeChatIdRef = useRef<string | null>(null)
  activeChatIdRef.current = activeChatMatch?.id ?? null
  useEffect(() => {
    if (screen !== 'main') return
    let timer: ReturnType<typeof setTimeout> | null = null
    const refreshBadge = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        api.matches.unreadCount().then(({ count }) => setMatchesBadge(count)).catch(() => {})
      }, 500)
    }
    const unsubscribe = subscribe((ev) => {
      const me = useAuthStore.getState().user?.id
      if (ev.type === 'sync' || ev.type === 'message_deleted') { refreshBadge(); return }
      // Only message events from here on — typing, presence and any future
      // event type never touch the badge.
      if (ev.type !== 'message' && ev.type !== 'message_updated') return
      if (ev.message.senderId === me) return
      if (ev.type === 'message_updated' || ev.matchId !== activeChatIdRef.current) refreshBadge()
    })
    return () => {
      unsubscribe()
      if (timer) clearTimeout(timer)
    }
  }, [screen])

  // Message-notification deep link: once in the app, resolve ?chat=<matchId> to
  // its Match and open the chat overlay. Runs once — guarded so returning from
  // the chat (which clears activeChatMatch) doesn't reopen it.
  useEffect(() => {
    if (screen !== 'main' || chatDeepLinkDone) return
    setChatDeepLinkDone(true)
    const chatId = readDeepLinkChat()
    if (!chatId) return
    api.matches.list()
      .then(({ matches }) => {
        seedPresence(matches)
        const found = matches.find((m) => m.id === chatId)
        if (found) setActiveChatMatch(found)
      })
      .catch(() => {})
  }, [screen, chatDeepLinkDone])

  // Premium gate status (toggle + own expiry + plans) — needed before the
  // user first hits send in a gated chat; refreshed by the paywall on purchase.
  useEffect(() => {
    if (screen === 'main') usePremiumStore.getState().refresh()
  }, [screen])

  // Ask-a-friend rollout flag — drives the Discovery entry button.
  useEffect(() => {
    if (screen === 'main') useAskConfigStore.getState().refresh()
  }, [screen])
  // Women with "ask a friend": «برای تو» tab + its badge counts asks with answers.
  const askEnabled = useAskConfigStore((s) => s.enabled)
  const asksAnswered = useMyAsksStore((s) => s.asks.filter((a) => a.answered > 0).length)
  useEffect(() => {
    if (screen === 'main' && askEnabled && (tab === 'likes' || tab === 'discovery')) useMyAsksStore.getState().load()
  }, [screen, askEnabled, tab])

  // Referral status (enabled flag + milestones) — drives the My Profile entry
  // card and the invite sheet's stepper.
  useEffect(() => {
    if (screen === 'main') useReferralStore.getState().refresh()
  }, [screen])

  // Ask for bot DM permission on entering the app — covers both a fresh
  // profile right after onboarding and returning users who never granted it.
  // Cooldown-gated so "Not now" isn't re-asked on every launch.
  useEffect(() => {
    // Bot DM permission is a Telegram popup — never asked on the website.
    if (screen !== 'main') return
    if (!isNative()) {
      setShowNotifyPrompt(isInsideTelegram() && shouldPromptWriteAccessOnLaunch())
      return
    }
    // Android app: the phone's notification permission, asked a moment after
    // landing, and not again for a while after "Not now".
    if (notifyPromptDismissedRecently()) return
    let cancelled = false
    const timer = setTimeout(() => {
      nativeCall<{ granted: boolean }>('notificationsGranted')
        .then((r) => { if (!cancelled && r && !r.granted) setShowNotifyPrompt(true) })
        .catch(() => {})
    }, 1500)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [screen])

  // Android app: push token registration and store-purchase recovery.
  useNativeApp(screen === 'main')
  // Android app: opening a chat clears its notification.
  const openChatId = activeChatMatch?.id ?? null
  useEffect(() => {
    if (openChatId) clearChatNotification(openChatId)
  }, [openChatId])

  // Advance only when both the splash timer has fired and auth has resolved.
  // Server-locale reconciliation runs here, after the intro, because adopting
  // the server's locale remounts the keyed <App> — doing it mid-splash would
  // restart the intro. On 'synced' the remount takes over, so don't advance.
  useEffect(() => {
    if (!(splashDone && authResult)) return
    if (syncLocaleFromServer(serverLocale) === 'synced') return
    // A new user whose Telegram is in Persian or Arabic skips the picker and
    // gets that language (changeable later in Settings). Marked chosen first
    // so the remount a locale change triggers lands straight on onboarding.
    const pickerDue = authResult === 'onboarding' && !isLocale(serverLocale) && !isLocaleChosenHere()
    const telegramLocale = pickerDue ? decisiveTelegramLocale() : null
    if (telegramLocale) {
      markLocaleChosen()
      setLocaleChosen(true)
      if (useLocaleStore.getState().locale !== telegramLocale) {
        useLocaleStore.getState().setLocale(telegramLocale)
        return
      }
    }
    setScreen(authResult)
  }, [splashDone, authResult, serverLocale])

  // Shared by every sign-in path (initData, stored web session, fresh website
  // sign-in): route the signed-in user to onboarding, the app or photo review.
  const applySignedInUser = (partial: AuthUser) => {
    const locale = (partial as { locale?: Locale | null }).locale ?? null
    setServerLocale(locale)
    trackAuthResolved(!!partial.setupComplete)
    // Only a brand-new user (server has no locale yet) gets the picker.
    if (isLocale(locale)) setLocaleChosen(true)
    // Picker is coming — start the IP-country lookup now so its default
    // row is settled by the time the splash ends (see LanguagePicker).
    else if (!partial.setupComplete && !isLocaleChosenHere() && !decisiveTelegramLocale()) prefetchGeoCountry()
    if (partial.setupComplete) {
      healMissingLocale(locale)
      markReturningUser()
      const gender = (partial as Partial<UserProfile>).gender
      if (gender) cacheGender(gender)
      setUser(partial as UserProfile)
      setAuthResult(partial.paused ? 'photoRequired' : partial.faceVerificationRequired ? 'faceVerify' : 'main')
    } else {
      setFaceSignup(!!partial.faceVerificationSignup)
      setAuthResult('onboarding')
    }
  }

  // Banned or temporarily suspended → the terminal Blocked screen (with the
  // bot handle for support). Returns false for any other failure.
  const handleBanned = (err: unknown): boolean => {
    const status = (err as { status?: number } | null)?.status
    const message = err instanceof Error ? err.message : ''
    if (status !== 401) return false
    type BlockedBody = { error?: string; botUsername?: string | null; suspendedUntil?: string | null }
    let body: BlockedBody | null = null
    try {
      body = JSON.parse(message) as BlockedBody
    } catch { /* older backend: plain-text body, no bot handle */ }
    const suspended = body?.error === 'suspended'
    if (!suspended && !message.includes('account_banned')) return false
    stopSignupTracking()
    setSupportBot(body?.botUsername ?? null)
    setSuspendedUntil(suspended ? body?.suspendedUntil ?? null : null)
    setAuthResult('blocked')
    return true
  }

  // Website Login screen succeeded: keep the session, then continue exactly
  // like a launch with that session.
  const completeSignIn = (token: string, user: AuthUser) => {
    setSessionToken(token)
    applySignedInUser(user)
  }

  useEffect(() => {
    // The ask-link flow authenticates its own calls with initData and must not
    // create an account (verify does) for a friend who only wants to answer.
    if (askToken) return
    if (!initDataRaw) {
      // Website (no Telegram): resume a stored session, otherwise sign in.
      if (!getSessionToken()) {
        setAuthResult('login')
        return
      }
      loadSignedInUser()
        .then(({ user }) => applySignedInUser(user))
        .catch((err: unknown) => {
          if (handleBanned(err)) return
          trackAuthFailed(err)
          const status = (err as { status?: number } | null)?.status
          // The session itself was rejected (expired, deleted account, …):
          // drop it and ask to sign in again. Anything else (network, 5xx)
          // keeps it for a retry.
          if (status === 401) {
            clearSessionToken()
            setAuthResult('login')
            return
          }
          setAuthResult('reconnect')
        })
      return
    }
    setInitDataRaw(initDataRaw)

    api.auth.verify(initDataRaw)
      .then(({ user: partial }) => applySignedInUser(partial))
      .catch((err: unknown) => {
        if (handleBanned(err)) return
        trackAuthFailed(err)
        // Never onboarding: verify is what creates the account, so a new user
        // would fill in every step and then fail at the first authed call.
        setAuthResult('reconnect')
      })
  }, [initDataRaw, askToken])

  if (askToken) {
    return <AskLink token={askToken} skipLanding={askLaunch?.skipLanding} onExit={() => { askLaunchConsumed = true; setAskLaunch(null) }} />
  }

  if (screen === 'splash') {
    // After a locale remount only auth is still in flight — hold a blank
    // canvas for those few hundred ms instead of replaying the intro.
    if (splashPlayed) return <div className="h-full bg-bg" />
    return <Splash onDone={() => { splashPlayed = true; setSplashDone(true) }} />
  }

  if (screen === 'login') {
    return <Login onSignedIn={completeSignIn} onBanned={handleBanned} />
  }

  if (screen === 'blocked') {
    return <Blocked supportBot={supportBot} suspendedUntil={suspendedUntil} />
  }

  if (screen === 'photoRequired') {
    return <PhotoRequired />
  }

  if (screen === 'faceVerify') {
    return <FaceVerify />
  }

  if (screen === 'reconnect') {
    return <Reconnect onRetry={() => window.location.reload()} />
  }

  if (screen === 'onboarding') {
    if (!localeChosen) {
      // markLocaleChosen runs synchronously before React commits, so the keyed
      // remount that may follow the store change reads the flag on mount.
      return <LanguagePicker onDone={() => { track('picker_done', { step: 'picker' }); markLocaleChosen(); setLocaleChosen(true) }} />
    }
    return (
      <Onboarding
        faceCheck={faceSignup}
        onComplete={async () => {
          markReturningUser()
          const p = await api.profile.get()
          cacheGender(p.gender)
          setUser(p)
          trackSubmitOk()
          setScreen('main')
        }}
      />
    )
  }

  // Chat renders alongside the main layout (hidden via CSS) instead of
  // replacing it, so the tabs stay mounted while chatting. Coming back shows
  // their content instantly; the back-button's refreshKey bump then refetches
  // matches silently instead of remounting into a loading screen.
  return (
    <>
      {showSupport && <Support onClose={() => setShowSupport(false)} />}
      {/* ?screen=plans deep link — the plans sheet self-refreshes plans on open. */}
      <PaywallSheet open={plansOpen} onClose={() => setPlansOpen(false)} source="deeplink" />
      <InviteSheet />
      {askDeepLink?.kind === 'answer' && (
        <AskMember recipientId={askDeepLink.recipientId} onClose={closeAskDeepLink} />
      )}
      {askDeepLink?.kind === 'result' && (
        <AskResults
          askId={askDeepLink.askId}
          onClose={closeAskDeepLink}
          onReply={(detail) => {
            useAskDecisionStore.getState().request({ targetId: detail.target?.id ?? detail.targetId, decision: 'reply', askId: detail.id })
            setTab('discovery')
            closeAskDeepLink()
          }}
          onPass={(detail) => {
            // Discovery records the pass; she stays where she was (e.g. the waiting list).
            useMyAsksStore.getState().remove(detail.id)
            useAskDecisionStore.getState().request({ targetId: detail.target?.id ?? detail.targetId, decision: 'pass' })
            closeAskDeepLink()
          }}
        />
      )}
      {activeChatMatch && (
        <Chat
          key={activeChatMatch.id}
          match={activeChatMatch}
          myUserId={useAuthStore.getState().user!.id}
          onBack={closeChat}
        />
      )}
      <div
        className={`flex-col h-full bg-bg ${activeChatMatch ? 'hidden' : 'flex'}`}
        style={{ paddingTop: 'var(--tg-safe-top)' }}
      >
        <div className="flex-1 overflow-hidden">
          {visited.discovery && (
            <div className={`h-full ${tab === 'discovery' ? '' : 'hidden'}`}>
              <Discovery onOpenChat={openChat} />
            </div>
          )}
          {visited.likes && (
            <div className={`h-full ${tab === 'likes' ? '' : 'hidden'}`}>
              <Likes active={tab === 'likes'} onOpenChat={openChat} onOpenAskResults={(askId) => setAskDeepLink({ kind: 'result', askId })} />
            </div>
          )}
          {visited.matches && (
            <div className={`h-full ${tab === 'matches' ? '' : 'hidden'}`}>
              <Matches onOpenChat={setActiveChatMatch} onStartDiscovering={() => setTab('discovery')} refreshKey={matchesRefreshKey} activeChatId={activeChatMatch?.id ?? null} focusRequests={readDeepLinkRequests()} />
            </div>
          )}
          {visited.profile && <div className={`h-full ${tab === 'profile' ? '' : 'hidden'}`}><MyProfile onOpenSupport={() => setShowSupport(true)} /></div>}
        </div>
        <BottomNav
          active={tab}
          onChange={setTab}
          matchesBadge={matchesBadge + requestsCount}
          likesBadge={likesBadge + (askEnabled ? asksAnswered : 0)}
          likesLabel={askEnabled ? t.nav.forYou : undefined}
        />
        {showNotifyPrompt && <NotifyPrompt onDone={() => setShowNotifyPrompt(false)} />}
      </div>
      {/* Voluntary face check for the verified badge (started from My Profile or a badge's sheet). */}
      <VerifyFlowOverlay />
    </>
  )
}
