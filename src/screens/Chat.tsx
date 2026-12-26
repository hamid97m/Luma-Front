import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api.js'
import { haptic, needsInPageBack } from '../telegram.js'
import { buildChatItems, replySnippet } from '../utils/chatFormat.js'
import { lastServerId, mergeFullList, mergeIncoming, mergeSent, mergeUpdated } from '../utils/chatMerge.js'
import { subscribe, useRealtimeStore } from '../realtime.js'
import { useIsOnline } from '../presence.js'
import { useIsTyping } from '../typing.js'
import { leadingThrottle } from '../utils/throttle.js'
import { MessageBubble } from '../components/chat/MessageBubble.js'
import { ChatInputBar } from '../components/chat/ChatInputBar.js'
import { ChatEmptyState } from '../components/chat/ChatEmptyState.js'
import { TypingIndicator } from '../components/chat/TypingIndicator.js'
import { ProfilePeekSheet } from '../components/chat/ProfilePeekSheet.js'
import { MessageActionSheet } from '../components/chat/MessageActionSheet.js'
import { ReportSheet } from '../components/ReportSheet.js'
import { BlockSheet } from '../components/BlockSheet.js'
import { GiftPickerSheet } from '../components/gifts/GiftPickerSheet.js'
import { PaywallSheet } from '../components/premium/PaywallSheet.js'
import { PremiumBadge } from '../components/premium/PremiumBadge.js'
import { VerifiedMark } from '../components/verified/VerifiedMark.js'
import { useAuthStore, usePremiumStore } from '../store.js'
import { markReportTooltipSeen, reportTooltipSeen } from '../utils/reportTooltip.js'
import { premiumSendBlocked } from '../utils/premium.js'
import { replyLimit } from '../utils/replyLimit.js'
import { Avatar, Button, Icon, IconButton } from '../components/ui/index.js'
import { t } from '../i18n.js'
import type { LocalMessage, Match } from '../types.js'
import { isInsideTelegram } from '../session.js'

interface Props {
  match: Match
  myUserId: string
  onBack: () => void
}

type LoadState = 'loading' | 'ready' | 'unavailable' | 'error'

/** While the draft changes, tell the counterpart at most this often. */
const TYPING_PING_MS = 3_000

let localSeq = 0

export function Chat({ match, myUserId, onBack }: Props) {
  const [messages, setMessages] = useState<LocalMessage[]>([])
  const [loadState, setLoadState] = useState<LoadState>('loading')
  const [draft, setDraft] = useState('')
  const [peeking, setPeeking] = useState(false)
  const [showReport, setShowReport] = useState(false)
  const [showBlock, setShowBlock] = useState(false)
  const [actionId, setActionId] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [replyingToId, setReplyingToId] = useState<string | null>(null)
  const [giftOpen, setGiftOpen] = useState(false)
  const [paywallOpen, setPaywallOpen] = useState(false)
  const premiumStatus = usePremiumStore((s) => s.status)
  // True once a full list arrived — `ready` alone can follow a partial catch-up.
  const [historyLoaded, setHistoryLoaded] = useState(false)
  const myGender = useAuthStore((s) => s.user?.gender)
  // Women see a hint under the report flag on every chat until they tap it once.
  const isWoman = useAuthStore((s) => s.user?.gender === 'woman')
  const [reportTooltipDone, setReportTooltipDone] = useState(() => reportTooltipSeen())
  const reportTooltip = isWoman && !reportTooltipDone
  const openReport = () => {
    if (!reportTooltipDone) {
      markReportTooltipSeen()
      setReportTooltipDone(true)
    }
    setShowReport(true)
  }
  const stashedDraft = useRef('')
  const bottomRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const nearBottomRef = useRef(true)
  const didInitialScroll = useRef(false)
  const [showJump, setShowJump] = useState(false)
  const messagesRef = useRef(messages)
  messagesRef.current = messages
  // Their auto-posted icebreaker doesn't count as them having said anything.
  const counterpartSpoke = messages.some((m) => m.senderId !== myUserId && m.type !== 'icebreaker')
  // Latched: a refresh that started before a live reply must not lock again.
  const repliedRef = useRef(false)
  if (counterpartSpoke) repliedRef.current = true
  const limit = repliedRef.current
    ? 'none'
    : replyLimit({ viewerGender: myGender, matchedAt: match.matchedAt, historyLoaded, messages, myUserId })
  const locked = limit === 'locked'
  const lockedRef = useRef(locked)
  lockedRef.current = locked
  const theyAreTyping = useIsTyping(match.id)
  const connected = useRealtimeStore((s) => s.connected)
  const theyAreOnline = useIsOnline(match.user.id !== myUserId ? match.user.id : null)

  const load = useCallback(() => {
    api.messages.list(match.id)
      .then(({ messages: server }) => {
        setMessages((prev) => mergeFullList(prev, server, myUserId))
        setHistoryLoaded(true)
        setLoadState('ready')
      })
      .catch((err: unknown) => {
        setLoadState((s) => {
          if (s === 'ready') return s // a background refresh failing is not fatal
          return (err as { status?: number } | null)?.status === 404 ? 'unavailable' : 'error'
        })
      })
  }, [match.id, myUserId])

  useEffect(() => { load() }, [load])

  // Catch-up after the live stream (re)connects: fetch only what's newer than
  // the last confirmed message. Falls back to a full load before the first one.
  const loadNewer = useCallback(() => {
    const after = lastServerId(messagesRef.current)
    if (!after) { load(); return }
    api.messages.list(match.id, after)
      .then(({ messages: server }) => {
        setMessages((prev) => server.reduce((acc, m) => mergeIncoming(acc, m, myUserId), prev))
        setLoadState('ready')
      })
      .catch(() => {}) // the next sync / foreground return retries
  }, [match.id, myUserId, load])

  // Opening a chat marks it read (GET /messages); a message arriving live
  // while it's open needs an explicit mark-read. Debounced for bursts.
  const readTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const scheduleMarkRead = useCallback(() => {
    if (readTimer.current) clearTimeout(readTimer.current)
    readTimer.current = setTimeout(() => {
      readTimer.current = null
      api.messages.markRead(match.id).catch(() => {})
    }, 400)
  }, [match.id])
  useEffect(() => () => { if (readTimer.current) clearTimeout(readTimer.current) }, [])

  // Live updates for this chat.
  useEffect(() => subscribe((ev) => {
    if (ev.type === 'sync') { loadNewer(); return }
    if (!('matchId' in ev) || ev.matchId !== match.id) return
    if (ev.type === 'message') {
      setMessages((prev) => mergeIncoming(prev, ev.message, myUserId))
      if (ev.message.senderId !== myUserId) scheduleMarkRead()
    } else if (ev.type === 'message_updated') {
      setMessages((prev) => mergeUpdated(prev, ev.message))
    } else if (ev.type === 'message_deleted') {
      setMessages((prev) => prev.filter((m) => m.id !== ev.messageId))
    }
  }), [match.id, myUserId, loadNewer, scheduleMarkRead])

  // No polling: live events cover the foreground; refresh fully when the user
  // returns to the app (e.g. after switching to another Telegram chat).
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') load()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [load])

  const onScroll = () => {
    const el = listRef.current
    if (!el) return
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120
    nearBottomRef.current = nearBottom
    setShowJump(!nearBottom)
  }

  useEffect(() => {
    if (!didInitialScroll.current) {
      if (messages.length === 0) return
      bottomRef.current?.scrollIntoView({ block: 'end' })
      didInitialScroll.current = true
    } else if (nearBottomRef.current) {
      bottomRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' })
    }
  }, [messages])

  const sendBody = useCallback((body: string, existingId?: string, replyToMessageId?: string) => {
    // Every way to send text (input, reply, icebreaker answer, retry) ends here.
    if (lockedRef.current) return
    const id = existingId ?? `local-${++localSeq}`
    const optimistic: LocalMessage = {
      id,
      senderId: myUserId,
      body,
      createdAt: new Date().toISOString(),
      readAt: null,
      replyToMessageId: replyToMessageId ?? null,
      type: 'text',
      status: 'sending',
    }
    setMessages((prev) =>
      existingId ? prev.map((m) => (m.id === id ? optimistic : m)) : [...prev, optimistic]
    )
    haptic.impact('light')
    api.messages.send(match.id, body, replyToMessageId)
      .then(({ message }) => {
        // The live event / a refresh may have merged the server copy first.
        setMessages((prev) => mergeSent(prev, id, message))
      })
      .catch((err: unknown) => {
        const status = (err as { status?: number } | null)?.status
        const message = err instanceof Error ? err.message : ''
        if (status === 403 && message.includes('premium_required')) {
          // Never reached the server's inbox: drop the optimistic bubble,
          // put the text back in the input, and show the paywall.
          setMessages((prev) => prev.filter((m) => m.id !== id))
          setDraft((d) => d || body)
          usePremiumStore.getState().refresh()
          setPaywallOpen(true)
          return
        }
        haptic.notification('error')
        setMessages((prev) => prev.map((m) => (m.id === id ? { ...optimistic, status: 'failed' } : m)))
      })
  }, [match.id, myUserId])

  // "typing…" pings: leading-edge throttled; pointless without a live stream
  // on our side (the counterpart's delivery is the server's business).
  const typingPing = useMemo(
    () => leadingThrottle(() => { api.messages.typing(match.id).catch(() => {}) }, TYPING_PING_MS),
    [match.id],
  )

  const changeDraft = (value: string) => {
    setDraft(value)
    if (!value.trim() || value === draft) return
    if (editingId || !connected || premiumSendBlocked(match, premiumStatus)) return
    typingPing.call()
  }

  const send = () => {
    const body = draft.trim()
    if (!body) return
    typingPing.reset() // the message ends this burst; the next one pings right away
    const replyTo = replyingToId
    setDraft('')
    setReplyingToId(null)
    nearBottomRef.current = true
    setShowJump(false)
    sendBody(body, undefined, replyTo ?? undefined)
  }

  const retry = useCallback((id: string) => {
    const msg = messagesRef.current.find((m) => m.id === id)
    if (msg) sendBody(msg.body, id, msg.replyToMessageId ?? undefined)
  }, [sendBody])

  const openActions = useCallback((id: string) => {
    haptic.impact('light')
    setActionId(id)
  }, [])

  const beginEdit = (id: string) => {
    setActionId(null)
    setReplyingToId(null)
    const msg = messagesRef.current.find((m) => m.id === id)
    if (!msg) return
    stashedDraft.current = draft
    setDraft(msg.body)
    setEditingId(id)
  }

  const cancelEdit = () => {
    setEditingId(null)
    setDraft(stashedDraft.current)
    stashedDraft.current = ''
  }

  const beginReply = (id: string) => {
    setActionId(null)
    if (editingId) cancelEdit()
    setReplyingToId(id)
  }

  const cancelReply = () => setReplyingToId(null)

  const saveEdit = () => {
    const id = editingId
    if (!id) return
    const body = draft.trim()
    if (!body) { cancelEdit(); return } // empty save exits edit mode, no request
    const original = messagesRef.current.find((m) => m.id === id)
    cancelEdit()
    if (!original || body === original.body) return

    setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, body, status: 'sending' as const } : m)))
    haptic.impact('light')
    api.messages.edit(match.id, id, body)
      .then(({ message }) => {
        setMessages((prev) => prev.map((m) => (m.id === id ? message : m)))
      })
      .catch(() => {
        haptic.notification('error')
        setMessages((prev) => prev.map((m) => (m.id === id ? original : m)))
      })
  }

  const deleteMessage = (id: string) => {
    setActionId(null)
    if (editingId === id) cancelEdit()
    const idx = messagesRef.current.findIndex((m) => m.id === id)
    if (idx === -1) return
    const removed = messagesRef.current[idx]
    setMessages((prev) => prev.filter((m) => m.id !== id))
    if (removed.status === 'failed') return // never reached the server — local removal is enough

    api.messages.delete(match.id, id).catch((err: unknown) => {
      if ((err as { status?: number } | null)?.status === 404) return // already gone — treat as success
      haptic.notification('error')
      setMessages((prev) => {
        const next = [...prev]
        next.splice(Math.min(idx, next.length), 0, removed)
        return next
      })
    })
  }

  const retryFromSheet = (id: string) => {
    setActionId(null)
    retry(id)
  }

  const submit = () => {
    if (editingId) { saveEdit(); return }
    if (locked) return // keeps the draft
    if (draft.trim() && premiumSendBlocked(match, premiumStatus)) {
      haptic.impact('light')
      setPaywallOpen(true)
      return
    }
    send()
  }

  const items = useMemo(() => buildChatItems(messages), [messages])

  const byId = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages])

  const resolveReply = useCallback((parentId: string | null | undefined) => {
    if (!parentId) return null
    const parent = byId.get(parentId)
    if (!parent) return { author: '', text: t.chat.replyDeleted }
    return { author: parent.senderId === myUserId ? t.chat.replyYou : match.user.name, text: replySnippet(parent) }
  }, [byId, myUserId, match.user.name])

  const lastMineId = [...messages].reverse().find((m) => m.senderId === myUserId && !m.status)?.id ?? null

  const answeredIds = useMemo(
    () => new Set(messages.filter((m) => m.senderId === myUserId && m.replyToMessageId).map((m) => m.replyToMessageId)),
    [messages, myUserId],
  )

  const replyingTo = replyingToId ? messagesRef.current.find((m) => m.id === replyingToId) : undefined

  if (loadState === 'loading') {
    return (
      <div className="flex items-center justify-center h-full bg-bg">
        <img src="/luma-icon.png" alt="" className="w-14 h-14 rounded-2xl animate-pulse-heart select-none" />
      </div>
    )
  }

  return (
    <div className="flex flex-col h-full bg-bg text-txt" style={{ paddingTop: 'var(--tg-safe-top)' }}>
      <div className="relative z-20 flex items-center gap-2 px-3 pt-3 pb-2 bg-surface w-full flex-none">
        {/* Telegram draws its own back arrow; on the website we need one. */}
        {needsInPageBack() && (
          <IconButton
            icon="arrow-left"
            tone="ghost"
            iconSize={20}
            className="rtl:-scale-x-100"
            aria-label={t.aria.back}
            onClick={onBack}
          />
        )}
        <button
          type="button"
          aria-label={t.chat.viewProfile}
          onClick={() => setPeeking(true)}
          className="flex items-center gap-3 text-start flex-1 min-w-0"
        >
          <Avatar src={match.user.photos[0]} alt={match.user.name} size={40} online={theyAreOnline} />
          {/* Fixed-height block: the name slides up to make room for the
              typing line instead of growing the header. */}
          <div className="relative flex-1 min-w-0 h-10 flex items-center">
            <p
              className={`font-medium text-txt text-[16px] truncate flex items-center gap-1.5 min-w-0 transition-transform duration-200 ${
                theyAreTyping ? '-translate-y-2' : ''
              }`}
            >
              <span className="truncate">
                {match.user.name}
                {match.user.age != null && <span className="text-txt2 font-normal">, {match.user.age}</span>}
              </span>
              {match.user.premium && <PremiumBadge size={16} />}
              {match.user.verified && <VerifiedMark size={17} />}
            </p>
            {theyAreTyping && (
              <span className="absolute inset-x-0 bottom-0 flex text-[12px] leading-4 text-primary">
                <TypingIndicator />
              </span>
            )}
          </div>
        </button>
        <IconButton
          icon="flag"
          tone="ghost"
          iconSize={16}
          aria-label={t.report.title}
          onClick={openReport}
        />
        <IconButton
          icon="ban"
          tone="ghost"
          iconSize={16}
          className="text-error hover:bg-error-container"
          aria-label={t.block.action}
          onClick={() => setShowBlock(true)}
        />
        {/* First-time hint under the report flag (women) — stays until she taps it.
            Flag sits one 44px button + 8px gap in from the end padding (12px),
            so its centre is 12 + 44 + 8 + 22 = 86px from the end edge. */}
        {reportTooltip && (
          <button
            type="button"
            role="tooltip"
            data-testid="report-tooltip"
            onClick={openReport}
            className="absolute top-full end-3 mt-1 z-20 max-w-[240px] px-3 py-2.5 rounded-m3-md bg-bg text-txt text-[13px] leading-normal text-start shadow-m3-1 animate-fade-up"
          >
            <span aria-hidden="true" className="absolute -top-1.5 end-[68px] w-3 h-3 bg-bg rotate-45" />
            <span className="relative">{t.chat.reportTooltip}</span>
          </button>
        )}
      </div>

      {loadState === 'unavailable' ? (
        <div className="flex-1 flex items-center justify-center p-8 text-center text-txt2 text-[15px]">
          {t.chat.unavailable}
        </div>
      ) : loadState === 'error' ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-3 p-8 text-center">
          <p className="text-txt2 text-[15px]">{t.chat.loadError}</p>
          <Button variant="tonal" onClick={() => { setLoadState('loading'); load() }}>
            {t.chat.retry}
          </Button>
        </div>
      ) : (
        <>
          {messages.length === 0 ? (
            <ChatEmptyState match={match} onPrefill={setDraft} />
          ) : (
            <div className="relative flex-1 flex flex-col overflow-hidden">
              <div ref={listRef} onScroll={onScroll} role="log" aria-label={t.aria.messages} className="flex-1 overflow-y-auto px-4 py-4 flex flex-col gap-[2px]">
                {items.map((item) =>
                  item.kind === 'date' ? (
                    <div key={item.id} className="self-center bg-surface-high text-txt2 text-[11px] font-medium px-3 py-1 rounded-full my-2">
                      {item.label}
                    </div>
                  ) : (
                    <MessageBubble
                      key={item.message.id}
                      message={item.message}
                      mine={item.message.senderId === myUserId}
                      first={item.first}
                      last={item.last}
                      showTicks={item.message.id === lastMineId}
                      reply={resolveReply(item.message.replyToMessageId)}
                      counterpartName={match.user.name}
                      awaitingAnswer={!counterpartSpoke}
                      onAnswer={!locked && item.message.type === 'icebreaker' && !answeredIds.has(item.message.id) ? beginReply : undefined}
                      onRetry={locked ? undefined : retry}
                      onLongPress={item.message.status !== 'sending' ? openActions : undefined}
                    />
                  )
                )}
                <div ref={bottomRef} />
              </div>
              {showJump && (
                <button
                  aria-label={t.chat.scrollToLatest}
                  onClick={() => bottomRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' })}
                  className="absolute bottom-3 right-4 w-10 h-10 rounded-full bg-surface text-txt flex items-center justify-center shadow-m3-1"
                >
                  <Icon name="arrow-down" size={20} />
                </button>
              )}
            </div>
          )}

          <ChatInputBar
            draft={draft}
            onDraftChange={changeDraft}
            onSend={submit}
            editingBody={editingId ? messagesRef.current.find((m) => m.id === editingId)?.body ?? null : null}
            onCancelEdit={cancelEdit}
            replyingToBody={replyingTo ? replySnippet(replyingTo) : null}
            onCancelReply={cancelReply}
            // Gifts are paid with Telegram Stars — no gift button on web / the Android app.
            onGiftClick={isInsideTelegram() ? () => setGiftOpen(true) : undefined}
            // Editing a sent message stays possible while waiting.
            locked={locked && !editingId}
            notice={editingId || limit === 'none' ? null : locked ? t.chat.awaitingReply : t.chat.oneMessageNotice}
          />
        </>
      )}

      <GiftPickerSheet
        open={giftOpen}
        onClose={() => setGiftOpen(false)}
        target={{ context: 'chat', matchId: match.id }}
        allowNote={!locked}
        recipientName={match.user.name}
        onSent={load}
      />

      <PaywallSheet
        open={paywallOpen}
        onClose={() => setPaywallOpen(false)}
        source="chat"
        replyFrom={match.replyFree ? { name: match.user.name, photo: match.user.photos[0] ?? null } : undefined}
      />

      {peeking && (
        <ProfilePeekSheet
          user={match.user}
          onClose={() => setPeeking(false)}
          onReport={() => {
            setPeeking(false)
            openReport()
          }}
        />
      )}

      {showReport && (
        <ReportSheet
          reportedUserId={match.user.id}
          context="chat"
          matchId={match.id}
          onClose={() => setShowReport(false)}
          onSubmitted={() => {
            setShowReport(false)
            window.Telegram?.WebApp?.showAlert?.(t.report.thanks)
            onBack()
          }}
        />
      )}

      <BlockSheet
        open={showBlock}
        name={match.user.name}
        userId={match.user.id}
        onClose={() => setShowBlock(false)}
        onBlocked={() => {
          setShowBlock(false)
          // The block row is in place; leaving refetches matches, which now
          // filters this pair out — the chat disappears from the list.
          onBack()
        }}
      />

      {actionId && (() => {
        const msg = messages.find((m) => m.id === actionId)
        return msg ? (
          <MessageActionSheet
            message={msg}
            mine={msg.senderId === myUserId}
            onReply={locked ? undefined : beginReply}
            onEdit={beginEdit}
            // Deleting his one message would let him send another; a failed send never counted.
            onDelete={locked && msg.status !== 'failed' ? undefined : deleteMessage}
            onRetry={locked ? undefined : retryFromSheet}
            onClose={() => setActionId(null)}
          />
        ) : null
      })()}
    </div>
  )
}
