import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../api.js'
import { IntrosSection } from '../components/gifts/IntrosSection.js'
import { RequestsSection } from '../components/requests/RequestsSection.js'
import { SentRequestsSection } from '../components/requests/SentRequestsSection.js'
import { Avatar, Badge, Icon } from '../components/ui/index.js'
import { MatchesEmpty } from '../components/MatchesEmpty.js'
import { PremiumBadge } from '../components/premium/PremiumBadge.js'
import { VerifiedMark } from '../components/verified/VerifiedMark.js'
import { haptic } from '../telegram.js'
import { useAuthStore, useRequestsStore } from '../store.js'
import { subscribe, useRealtimeStore } from '../realtime.js'
import { useTypingStore } from '../typing.js'
import { seedPresence, useIsOnline } from '../presence.js'
import { TypingIndicator } from '../components/chat/TypingIndicator.js'
import { SeenTicks } from '../components/chat/MessageBubble.js'
import { t } from '../i18n.js'
import { formatShortDate } from '../i18n/format.js'
import { icebreakerQuestion } from '../utils/icebreaker.js'
import type { Match } from '../types.js'

function formatDate(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime()
  const days = Math.floor(diff / 86400000)
  if (days === 0) return t.time.today
  if (days === 1) return t.time.yesterday
  if (days < 7) return t.time.daysAgo(days)
  return formatShortDate(new Date(iso))
}

function isNewMatch(iso: string): boolean {
  return Date.now() - new Date(iso).getTime() < 24 * 60 * 60 * 1000
}

function preview(last: Match['lastMessage'], myUserId: string | undefined): string {
  if (!last) return t.matches.sayHi
  if (last.type === 'icebreaker') {
    return last.senderId === myUserId ? t.chat.icebreakerPreviewMine : icebreakerQuestion(last.body)
  }
  return last.body
}

interface Props {
  onOpenChat: (match: Match) => void
  onStartDiscovering: () => void
  refreshKey: number
  /** The chat currently open on top of this list — its new messages aren't unread. */
  activeChatId?: string | null
  /** Opened from a message-request notification: bring the requests into view. */
  focusRequests?: boolean
}

/** Without the live stream, refresh the list this often. */
const FALLBACK_POLL_MS = 30_000

export function Matches({ onOpenChat, onStartDiscovering, refreshKey, activeChatId = null, focusRequests = false }: Props) {
  const [matches, setMatches] = useState<Match[]>([])
  const [loading, setLoading] = useState(true)
  const myUserId = useAuthStore((s) => s.user?.id)
  const connected = useRealtimeStore((s) => s.connected)
  const typingByMatch = useTypingStore((s) => s.byMatch)
  const matchesRef = useRef(matches)
  matchesRef.current = matches
  const activeChatRef = useRef(activeChatId)
  activeChatRef.current = activeChatId
  const myUserIdRef = useRef(myUserId)
  myUserIdRef.current = myUserId

  // Every list load also refreshes who's online.
  const applyList = useCallback((m: Match[]) => {
    seedPresence(m)
    setMatches(m)
  }, [])

  // Silent refetch; a failure keeps the stale list.
  const refetch = useCallback(() => {
    api.matches.list().then(({ matches: m }) => applyList(m)).catch(() => {})
    // A brand-new match may be one of my requests being accepted.
    useRequestsStore.getState().loadReceived()
    useRequestsStore.getState().loadSent()
  }, [applyList])

  const refetchTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const refetchSoon = useCallback(() => {
    if (refetchTimer.current) clearTimeout(refetchTimer.current)
    refetchTimer.current = setTimeout(() => { refetchTimer.current = null; refetch() }, 500)
  }, [refetch])
  useEffect(() => () => { if (refetchTimer.current) clearTimeout(refetchTimer.current) }, [])

  useEffect(() => {
    // On silent refreshes (refreshKey bump) a failure just keeps the stale list.
    api.matches.list()
      .then(({ matches: m }) => applyList(m))
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [refreshKey, applyList])

  // Live updates: a new message bumps its row to the top with a fresh preview.
  useEffect(() => subscribe((ev) => {
    if (ev.type === 'sync') { refetch(); return }
    const me = myUserIdRef.current
    if (ev.type === 'message') {
      const { matchId, message } = ev
      if (!matchesRef.current.some((m) => m.id === matchId)) { refetchSoon(); return } // brand-new match
      const unread = message.senderId !== me && matchId !== activeChatRef.current
      setMatches((prev) => {
        const row = prev.find((m) => m.id === matchId)
        if (!row) return prev
        const updated: Match = {
          ...row,
          lastMessage: {
            id: message.id, body: message.body, createdAt: message.createdAt,
            senderId: message.senderId, type: message.type, readAt: message.readAt ?? null,
          },
          unreadCount: row.unreadCount + (unread ? 1 : 0),
        }
        return [updated, ...prev.filter((m) => m.id !== matchId)]
      })
    } else if (ev.type === 'message_updated') {
      const { matchId, message } = ev
      if (message.senderId !== me) { refetchSoon(); return } // they edited / I read theirs elsewhere → counts may change
      // My own last message edited (another device) or read by them: update
      // its preview and seen tick in place.
      setMatches((prev) => prev.map((m) => {
        const last = m.lastMessage
        if (m.id !== matchId || !last || last.senderId !== message.senderId) return m
        const same = last.id ? last.id === message.id : last.createdAt === message.createdAt
        return same ? { ...m, lastMessage: { ...last, body: message.body, readAt: message.readAt ?? null } } : m
      }))
    } else if (ev.type === 'message_deleted') {
      if (matchesRef.current.some((m) => m.id === ev.matchId)) refetchSoon() // the preview may change
    }
  }), [refetch, refetchSoon])

  // Fallback while the live stream is down: poll the list.
  useEffect(() => {
    if (connected) return
    const id = setInterval(() => {
      if (document.visibilityState !== 'hidden') refetch()
    }, FALLBACK_POLL_MS)
    return () => clearInterval(id)
  }, [connected, refetch])

  // Accepting an intro only returns a matchId, so it may not be in the
  // already-loaded list (it's a brand-new match). Reuse the same
  // api.matches.list() + onOpenChat navigation the "Chat" button below uses,
  // refetching first if the match isn't found locally yet.
  // `fallback` opens the chat anyway when that refetch fails or misses it.
  const openChatById = (matchId: string, fallback?: Match) => {
    const local = matches.find((m) => m.id === matchId)
    if (local) {
      onOpenChat(local)
      return
    }
    api.matches.list()
      .then(({ matches: fresh }) => {
        applyList(fresh)
        const found = fresh.find((m) => m.id === matchId)
        const target = found ?? fallback
        if (target) onOpenChat(target)
      })
      .catch(() => { if (fallback) onOpenChat(fallback) })
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full">
        <img src="/luma-icon.png" alt="" className="w-14 h-14 rounded-2xl animate-pulse-heart select-none" />
      </div>
    )
  }

  return (
    <div className="flex flex-col h-full overflow-y-auto bg-bg text-txt pt-6">
      <RequestsSection onOpenChat={openChatById} refreshKey={refreshKey} focus={focusRequests} />
      <IntrosSection onOpenChat={openChatById} refreshKey={refreshKey} />
      <SentRequestsSection refreshKey={refreshKey} />

      {matches.length === 0 ? (
        <MatchesEmpty onStartDiscovering={onStartDiscovering} />
      ) : (
        <div className="flex flex-col gap-2 px-4 pb-6">
          {matches.map((match) => (
            <button
              key={match.id}
              type="button"
              onClick={() => { haptic.selection(); onOpenChat(match) }}
              aria-label={t.aria.openChatWith(match.user.name)}
              className="w-full text-start bg-surface rounded-m3-lg flex items-center gap-3 px-3.5 py-3 transition-colors active:brightness-95"
            >
              {/* Avatar */}
              <div className="relative flex-none">
                <RowAvatar user={match.user} />
                {isNewMatch(match.matchedAt) && (
                  <span className="absolute -top-1 -end-1.5 text-white text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-primary">
                    {t.matches.newBadge}
                  </span>
                )}
              </div>

              {/* Info */}
              <div className="flex-1 min-w-0">
                <p className="font-medium text-[16px] text-txt truncate flex items-center gap-1.5">
                  <span className="truncate">{match.user.name}</span>
                  {match.user.premium && <PremiumBadge size={16} />}
                  {match.user.verified && <VerifiedMark size={17} />}
                </p>
                {typingByMatch[match.id] ? (
                  <p className="text-[13px] text-primary truncate flex">
                    <TypingIndicator />
                  </p>
                ) : (
                  <p className="text-[13px] text-txt2 flex items-center gap-1 min-w-0">
                    {match.lastMessage && match.lastMessage.senderId === myUserId && (
                      <SeenTicks
                        seen={!!match.lastMessage.readAt}
                        className={`flex-none ${match.lastMessage.readAt ? 'text-primary' : 'text-txt3'}`}
                      />
                    )}
                    <span className="truncate">{preview(match.lastMessage, myUserId)}</span>
                  </p>
                )}
              </div>

              {/* Time + unread */}
              <div className="flex flex-col items-end gap-1 flex-none">
                <p className="text-[11px] text-txt3">
                  {formatDate(match.lastMessage ? match.lastMessage.createdAt : match.matchedAt)}
                </p>
                {match.unreadCount > 0 && <Badge>{match.unreadCount}</Badge>}
              </div>

              {/* Chevron cue */}
              <Icon name="chevron-right" size={20} className="rtl:-scale-x-100 text-txt3 flex-none" />
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** A row's avatar with the counterpart's presence dot. */
function RowAvatar({ user }: { user: Match['user'] }) {
  const online = useIsOnline(user.id)
  return <Avatar src={user.photos[0]} alt={user.name} size={56} online={online} />
}
