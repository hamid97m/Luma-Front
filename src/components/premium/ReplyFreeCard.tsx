import { t } from '../../i18n.js'
import { Avatar } from '../ui'

export interface ReplyFrom {
  name: string
  photo: string | null
}

// Top of the paywall when it opens from a chat: the person on the other side
// answers without paying, so the member's own Premium is the only step left.
// Shown only when the server says so (Match.replyFree).
export function ReplyFreeCard({ person }: { person: ReplyFrom }) {
  return (
    <div className="bg-surface rounded-m3-md px-3 py-3 mb-3.5 -mt-1 flex items-center gap-3">
      <Avatar src={person.photo} alt={person.name} size={48} />
      <div className="min-w-0">
        <p className="text-txt text-[15px] font-semibold leading-snug">{t.premium.replyFreeTitle(person.name)}</p>
        <p className="text-txt2 text-[13px] leading-snug mt-0.5">{t.premium.replyFreeBody}</p>
      </div>
    </div>
  )
}
