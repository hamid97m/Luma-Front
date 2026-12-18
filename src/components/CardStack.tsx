import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ProfileCard } from './ProfileCard.js'
import { PhotoViewer } from './PhotoViewer.js'
import { ReportSheet } from './ReportSheet.js'
import { haptic } from '../telegram.js'
import { t } from '../i18n.js'
import { Icon } from './ui/index.js'
import type { DiscoveryProfile } from '../types.js'
import { askTooltipSeen, giftTooltipSeen, markAskTooltipSeen, markGiftTooltipSeen, trackAsk } from './ask/askUtils.js'

const THRESHOLD = 110

interface Props {
  profiles: DiscoveryProfile[]
  onLike: () => void
  onPass: () => void
  disabled: boolean
  // Rewind (back to previous profile). `onBack` fires either the actual
  // rewind (premium) or the paywall (non-premium) — CardStack doesn't decide.
  onBack?: () => void
  canGoBack?: boolean
  backLocked?: boolean
  onGiftClick?: (profile: DiscoveryProfile) => void
  onChatClick?: (profile: DiscoveryProfile) => void
  /** Ask-a-friend entry: the button shows only when set (feature enabled for this user). */
  onAskClick?: (profile: DiscoveryProfile) => void
  /** The card's ask badge → results. */
  onAskBadgeClick?: (profile: DiscoveryProfile) => void
  /** Show the gift hint (men) until the gift button is tapped once. */
  giftHint?: boolean
  /** Rendered above the card (e.g. the "my asks" chip). */
  topSlot?: ReactNode
}

export function CardStack({ profiles, onLike, onPass, disabled, onBack, canGoBack, backLocked, onGiftClick, onChatClick, onAskClick, onAskBadgeClick, giftHint, topSlot }: Props) {
  const dragRef = useRef({ active: false, startX: 0, startY: 0, moved: false })
  const [offset, setOffset] = useState(0)
  const [flying, setFlying] = useState<'like' | 'pass' | null>(null)
  const [photoIdx, setPhotoIdx] = useState(0)
  const [viewerOpen, setViewerOpen] = useState(false)
  const [reportUserId, setReportUserId] = useState<string | null>(null)

  const profile = profiles[0]
  const nextProfile = profiles[1]
  const askEnabled = !!onAskClick
  // The "ask a friend" tooltip stays on every card until she taps the ask button once.
  const [askTooltipDone, setAskTooltipDone] = useState(() => askTooltipSeen())
  const askTooltip = askEnabled && !askTooltipDone && !!profile
  useEffect(() => {
    if (askTooltip) trackAsk({ name: 'ask_tooltip_shown' })
  }, [askTooltip])

  // The gift tooltip (men) stays on every card until he taps the gift button once.
  const [giftTooltipDone, setGiftTooltipDone] = useState(() => giftTooltipSeen())
  const giftTooltip = !!giftHint && !!onGiftClick && !askEnabled && !giftTooltipDone && !!profile

  // Preload photos for the current + upcoming cards so swiping never shows a blank/loading image.
  useEffect(() => {
    const urls = profiles.slice(0, 3).flatMap((p) => p.photos)
    urls.forEach((url) => {
      const img = new Image()
      img.src = url
    })
  }, [profiles])

  const likeOpacity = Math.min(1, Math.max(0, offset / THRESHOLD))
  const nopeOpacity = Math.min(1, Math.max(0, -offset / THRESHOLD))

  const fly = (dir: 'like' | 'pass') => {
    haptic.impact('medium')
    setFlying(dir)
    setTimeout(() => {
      setOffset(0)
      setFlying(null)
      setPhotoIdx(0)
      if (dir === 'like') onLike()
      else onPass()
    }, 300)
  }

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || flying) return
    dragRef.current = { active: true, startX: e.clientX, startY: e.clientY, moved: false }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return
    const dx = e.clientX - dragRef.current.startX
    // 10px slop so natural finger jitter on touch devices still counts as a tap.
    if (Math.abs(dx) > 10) dragRef.current.moved = true
    setOffset(dx)
  }

  // A tap anywhere on the photo (above the info panel) opens the fullscreen
  // viewer; photo browsing happens inside it. Handled here on pointerup (not
  // via onClick in ProfileCard) because setPointerCapture retargets the click
  // event to this wrapper, so child click handlers never fire in regular
  // browsers.
  const handleTap = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const y = e.clientY - rect.top
    if (y > rect.height * 0.7) return
    if (!profile?.photos.length) return
    haptic.selection()
    setViewerOpen(true)
  }

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return
    dragRef.current.active = false
    const dx = e.clientX - dragRef.current.startX
    if (Math.abs(dx) >= THRESHOLD) {
      fly(dx > 0 ? 'like' : 'pass')
    } else {
      setOffset(0)
      if (!dragRef.current.moved && !flying) handleTap(e)
    }
  }

  const cardStyle: React.CSSProperties = flying
    ? {
        transform: `translateX(${flying === 'like' ? '130%' : '-130%'}) rotate(${flying === 'like' ? 18 : -18}deg)`,
        opacity: 0,
        transition: 'transform .3s ease, opacity .3s ease',
      }
    : offset !== 0
      ? {
          transform: `translateX(${offset}px) rotate(${offset * 0.05}deg)`,
          transition: 'none',
          touchAction: 'pan-y',
        }
      : {
          transform: 'translateX(0) rotate(0deg)',
          transition: 'transform .3s cubic-bezier(.2,.8,.2,1)',
          touchAction: 'pan-y',
        }

  const handleGiftClick = () => {
    if (disabled || flying || !profile) return
    if (!giftTooltipDone) {
      markGiftTooltipSeen()
      setGiftTooltipDone(true)
    }
    haptic.selection()
    onGiftClick?.(profile)
  }

  const handleAskClick = () => {
    if (disabled || flying || !profile) return
    if (!askTooltipDone) {
      markAskTooltipSeen()
      setAskTooltipDone(true)
    }
    haptic.selection()
    onAskClick?.(profile)
  }

  const handleChatClick = () => {
    if (disabled || flying || !profile) return
    haptic.selection()
    onChatClick?.(profile)
  }

  // Locked (non-premium) always taps through to the paywall; premium taps
  // only when there's history to go back to.
  const backDisabled = disabled || !!flying || (!backLocked && !canGoBack)
  const handleBack = () => {
    if (backDisabled) return
    haptic.selection()
    onBack?.()
  }

  const handleReported = () => {
    setReportUserId(null)
    window.Telegram?.WebApp?.showAlert?.(t.report.thanks)
    // Advance past this card the same way the Pass button does — the user
    // is already auto-hidden server-side, this just clears the local queue.
    if (!disabled && !flying) fly('pass')
  }

  if (!profile) return null

  return (
    <div className="flex flex-col h-full px-4 pt-4 pb-2 gap-3">
      {topSlot}
      {/* Card area */}
      <div className="relative flex-1">
        {/* Peek card behind */}
        {nextProfile && (
          <div className="absolute inset-x-3 top-3 bottom-0 rounded-m3-xl bg-surface-high -z-10" />
        )}

        {/* Top card — draggable */}
        <div
          className="absolute inset-0 cursor-grab active:cursor-grabbing"
          style={cardStyle}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
        >
          {/* LIKE stamp. The stamps are physical, not logical: the drag
              gesture is physical in every locale (drag right = like, card
              flies right), so the stamp corners must not mirror with dir. */}
          <div
            className="absolute top-7 left-5 z-20 text-white font-bold text-[22px] tracking-wide rounded-xl px-4 py-1.5 pointer-events-none"
            style={{
              opacity: likeOpacity,
              transform: 'rotate(-10deg)',
              background: '#1B6B3A',
              boxShadow: '0 4px 12px rgba(0,0,0,.25)',
            }}
          >
            {t.discovery.like}
          </div>

          {/* PASS stamp */}
          <div
            className="absolute top-7 right-5 z-20 bg-destructive text-white font-bold text-[22px] tracking-wide rounded-xl px-4 py-1.5 pointer-events-none"
            style={{
              opacity: nopeOpacity,
              transform: 'rotate(10deg)',
              boxShadow: '0 4px 12px rgba(0,0,0,.25)',
            }}
          >
            {t.discovery.pass}
          </div>

          <ProfileCard
            key={profile.id}
            profile={profile}
            photoIdx={photoIdx}
            onReport={() => !disabled && !flying && setReportUserId(profile.id)}
            onGiftClick={onGiftClick ? handleGiftClick : undefined}
            onAskBadgeClick={() => !disabled && !flying && onAskBadgeClick?.(profile)}
            onAskClick={askEnabled ? handleAskClick : undefined}
            askTooltip={askTooltip}
            giftTooltip={giftTooltip}
          />
        </div>
      </div>

      {askEnabled ? (
        /* Women with "ask a friend": pass · ask · like (Luma "Ask a friend" design). */
        <div className="flex items-center justify-center gap-5 h-[88px] flex-none">
          <button
            onClick={() => !disabled && !flying && fly('pass')}
            disabled={disabled}
            className="w-14 h-14 rounded-full border border-outline bg-bg text-txt2 flex items-center justify-center disabled:opacity-40 hover:bg-surface transition-colors"
            aria-label={t.aria.pass}
          >
            <Icon name="x" size={24} strokeWidth={2} />
          </button>
          <button
            onClick={handleAskClick}
            disabled={disabled}
            className="w-12 h-12 rounded-full bg-primary-container text-on-primary-container flex items-center justify-center disabled:opacity-40 hover:bg-primary-container-high transition-colors"
            aria-label={t.ask.entryAria}
          >
            <Icon name="users" size={22} strokeWidth={2} />
          </button>
          <button
            onClick={() => !disabled && !flying && fly('like')}
            disabled={disabled}
            className="w-16 h-16 rounded-full bg-primary text-white flex items-center justify-center disabled:opacity-40 hover:bg-primary-hover transition-colors"
            style={{ boxShadow: '0 6px 18px rgba(176,41,92,.35)' }}
            aria-label={t.aria.like}
          >
            <Icon name="heart" size={28} filled />
          </button>
        </div>
      ) : (
      <>
      {/* Hint */}
      <p className="text-center text-[11px] text-txt3 select-none">
        {t.discovery.swipeHint}
      </p>

      {/* Action buttons */}
      <div className="relative flex items-center justify-center pb-2 gap-[18px]">
        <button
          onClick={() => !disabled && !flying && fly('pass')}
          disabled={disabled}
          className="w-14 h-14 rounded-[18px] bg-surface text-txt2 shadow-m3-1 flex items-center justify-center disabled:opacity-40 hover:bg-surface-high transition-colors"
          aria-label={t.aria.pass}
        >
          <Icon name="x" size={24} strokeWidth={2.5} />
        </button>

        <button
          onClick={() => !disabled && !flying && fly('like')}
          disabled={disabled}
          className="w-[76px] h-[76px] rounded-[24px] bg-primary text-white shadow-m3-fab flex items-center justify-center disabled:opacity-40 hover:bg-primary-hover transition-colors"
          aria-label={t.aria.like}
        >
          <Icon name="heart" size={32} filled />
        </button>

        {profile?.canDirectChat !== false && <button
          onClick={handleChatClick}
          disabled={disabled}
          className="w-14 h-14 rounded-[18px] bg-primary-container text-on-primary-container shadow-m3-1 flex items-center justify-center disabled:opacity-40 hover:bg-primary-container-high transition-colors"
          aria-label={t.aria.directChat}
        >
          <Icon name="message-dots" size={23} strokeWidth={2} />
        </button>}

        <button
          onClick={handleBack}
          disabled={backDisabled}
          className={`w-12 h-12 rounded-2xl bg-field border border-outline shadow-m3-1 flex items-center justify-center transition-colors hover:bg-surface ${canGoBack ? 'text-primary' : 'text-txt3'}`}
          style={{ opacity: canGoBack || backLocked ? 1 : 0.45 }}
          aria-label={t.aria.rewind}
        >
          <Icon name="arrow-left" size={22} strokeWidth={2} />
        </button>
      </div>
      </>
      )}

      {viewerOpen && (
        <PhotoViewer
          photos={profile.photos}
          initialIndex={photoIdx}
          alt={profile.name}
          onClose={(finalIdx) => {
            setViewerOpen(false)
            setPhotoIdx(finalIdx)
          }}
        />
      )}

      {reportUserId && (
        <ReportSheet
          reportedUserId={reportUserId}
          context="discovery"
          onClose={() => setReportUserId(null)}
          onSubmitted={handleReported}
        />
      )}
    </div>
  )
}
