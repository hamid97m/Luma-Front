import { useEffect } from 'react'
import { Button, Icon } from '../components/ui'
import { t } from '../i18n.js'
import { isNative } from '../native.js'

interface Props {
  onRetry: () => void
}

// Shown when auth fails — e.g. a stale Telegram session or a transient network
// error — so the user gets a retry instead of being sent through onboarding,
// which can't finish without a verified account.
export function Reconnect({ onRetry }: Props) {
  // Android app: try again by itself as soon as the connection is back or the
  // app is reopened, instead of waiting for a tap.
  useEffect(() => {
    if (!isNative()) return
    const onOnline = () => onRetry()
    const onVisible = () => { if (document.visibilityState === 'visible') onRetry() }
    window.addEventListener('online', onOnline)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('online', onOnline)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [onRetry])

  return (
    <div className="flex flex-col items-center justify-center h-full gap-4 px-8 text-center bg-bg text-txt">
      <div className="w-[72px] h-[72px] rounded-m3-lg bg-primary-container flex items-center justify-center">
        <Icon name="refresh" size={32} className="text-primary" />
      </div>
      <h1 className="text-[24px] font-medium">{t.reconnect.title}</h1>
      <p className="text-[14px] text-txt2 leading-relaxed">
        {isNative() ? t.reconnect.bodyApp : t.reconnect.body}
      </p>
      <Button onClick={onRetry} className="mt-2">
        {t.reconnect.retry}
      </Button>
    </div>
  )
}
