import { t } from '../../i18n.js'
import { haptic } from '../../telegram.js'
import { useAuthStore, useVerifyStore } from '../../store.js'
import { Button, Icon, Sheet } from '../ui/index.js'
import { VERIFIED_GREEN } from './colors.js'

interface Props {
  open: boolean
  onClose: () => void
  /** The verified person's display name (other people's badge). */
  name?: string
  /** The viewer's own badge: own wording, no "get verified" button. */
  own?: boolean
}

/** Explains the "verified" badge. A viewer who can still verify gets a button to start. */
export function VerifiedInfoSheet({ open, onClose, name = '', own = false }: Props) {
  const canVerify = useAuthStore((s) => s.user?.faceVerification) === 'none'

  const startVerify = () => {
    haptic.selection()
    onClose()
    useVerifyStore.getState().start()
  }

  return (
    <Sheet open={open} onClose={onClose}>
      <div className="flex flex-col items-center text-center pb-2" data-testid="verified-sheet">
        <div
          className="w-14 h-14 rounded-m3-lg flex items-center justify-center mb-3.5"
          style={{ background: `color-mix(in srgb, ${VERIFIED_GREEN} 16%, transparent)` }}
        >
          <Icon name="verified" size={30} style={{ color: VERIFIED_GREEN }} />
        </div>
        <h2 className="text-[19px] font-semibold text-txt">{t.verified.sheetTitle}</h2>
        <p className="mt-2.5 text-[13.5px] leading-[1.9] text-txt2">
          {own ? t.verified.sheetBodyOwn : t.verified.sheetBody(name)}
        </p>
        <p className="mt-2 text-[12px] leading-relaxed text-txt3">
          {own ? t.verified.sheetOwnNote : t.verified.sheetNote}
        </p>

        {!own && canVerify && (
          <Button onClick={startVerify} block size="lg" className="mt-5">
            {t.verified.sheetCta}
          </Button>
        )}
        <Button
          onClick={onClose}
          variant={!own && canVerify ? 'text' : 'tonal'}
          block
          size={!own && canVerify ? undefined : 'lg'}
          className={!own && canVerify ? 'mt-2' : 'mt-5'}
        >
          {t.verified.close}
        </Button>
      </div>
    </Sheet>
  )
}
