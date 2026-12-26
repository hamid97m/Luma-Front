import { t } from '../../i18n.js'
import { Icon } from '../ui/index.js'
import { VERIFIED_COLOR } from './colors.js'

/** The verified check (a violet circle) on its own, not tappable — for dense rows that are
 *  themselves a button (matches list, chat header). The tappable tag with the
 *  explanation is VerifiedTag. */
export function VerifiedMark({ size = 16 }: { size?: number }) {
  return (
    <span role="img" aria-label={t.verified.tag} data-testid="verified-mark" className="flex-none inline-flex">
      <Icon name="verified" size={size} style={{ color: VERIFIED_COLOR }} />
    </span>
  )
}
