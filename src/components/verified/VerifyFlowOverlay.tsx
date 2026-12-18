import { useEffect, useState } from 'react'
import { api } from '../../api.js'
import { t } from '../../i18n.js'
import { useBackButton } from '../../telegram.js'
import { useAuthStore, useVerifyStore } from '../../store.js'
import { Button, Icon, type IconName } from '../ui/index.js'
import { FaceCheckFlow, type FaceCheckOutcome } from '../faceVerify/FaceCheckFlow.js'
import { VERIFIED_GREEN } from './colors.js'

type View = 'flow' | 'passed' | 'review'

// The profile carries the badge state (`faceVerification`); screens read it from the auth store.
function refreshProfile() {
  api.profile.get().then((p) => useAuthStore.getState().setUser(p)).catch(() => {})
}

/** Voluntary face check for the verified badge. Mounted once in App, opened through useVerifyStore. */
export function VerifyFlowOverlay() {
  const open = useVerifyStore((s) => s.open)
  const close = useVerifyStore((s) => s.close)
  const [view, setView] = useState<View>('flow')

  useEffect(() => { if (open) setView('flow') }, [open])
  useBackButton(open, close)

  if (!open) return null

  const onOutcome = (outcome: FaceCheckOutcome) => {
    // The profile photos are clearly someone else: the account is paused now,
    // and a reload lands on the "upload your own photo" screen.
    if (outcome === 'photo_required') { window.location.reload(); return }
    refreshProfile()
    if (outcome === 'passed') setView('passed')
    else if (outcome === 'review' || outcome === 'inReview') setView('review')
    else close() // already verified
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-bg text-txt"
      style={{ paddingTop: 'var(--tg-safe-top)' }}
      data-testid="verify-overlay"
    >
      {view === 'flow' && <FaceCheckFlow mode="verify" onOutcome={onOutcome} onClose={close} />}
      {view === 'passed' && (
        <Final icon="verified" color={VERIFIED_GREEN} title={t.verified.passedTitle} body={t.verified.passedBody} onDone={close} />
      )}
      {view === 'review' && (
        <Final icon="clock" title={t.verified.reviewTitle} body={t.verified.reviewBody} onDone={close} />
      )}
    </div>
  )
}

function Final({ icon, color, title, body, onDone }: { icon: IconName; color?: string; title: string; body: string; onDone: () => void }) {
  return (
    <div className="flex flex-col h-full">
      <div className="flex-1 flex flex-col items-center justify-center gap-4 px-8 text-center max-w-[420px] mx-auto w-full">
        <div
          className={`w-[72px] h-[72px] rounded-m3-lg flex items-center justify-center ${color ? '' : 'bg-primary-container'}`}
          style={color ? { background: `color-mix(in srgb, ${color} 16%, transparent)` } : undefined}
        >
          <Icon name={icon} size={36} className={color ? undefined : 'text-primary'} style={color ? { color } : undefined} />
        </div>
        <h1 className="text-[22px] font-medium">{title}</h1>
        <p className="text-[14px] text-txt2 leading-relaxed">{body}</p>
      </div>
      <div className="flex-none px-6 pb-[max(20px,env(safe-area-inset-bottom))] max-w-[420px] mx-auto w-full">
        <Button block size="lg" onClick={onDone}>{t.verified.done}</Button>
      </div>
    </div>
  )
}
