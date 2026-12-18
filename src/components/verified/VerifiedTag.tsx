import { useState, type SyntheticEvent } from 'react'
import { createPortal } from 'react-dom'
import { t } from '../../i18n.js'
import { haptic } from '../../telegram.js'
import { Icon } from '../ui/index.js'
import { VerifiedInfoSheet } from './VerifiedInfoSheet.js'
import { VERIFIED_GREEN, VERIFIED_GREEN_ON_DARK } from './colors.js'

interface Props {
  /** The verified person's name, used in the explanation sheet. */
  name: string
  /** `overlay`: on a photo (dark translucent pill). `plain`: on a normal surface. */
  variant?: 'overlay' | 'plain'
  /** Just the seal, for tight name rows. */
  iconOnly?: boolean
  className?: string
}

const stop = (e: SyntheticEvent) => e.stopPropagation()

/** Tappable "verified" tag (face check passed). Owns its explanation sheet. */
export function VerifiedTag({ name, variant = 'plain', iconOnly = false, className = '' }: Props) {
  const [open, setOpen] = useState(false)
  const overlay = variant === 'overlay'
  const green = overlay ? VERIFIED_GREEN_ON_DARK : VERIFIED_GREEN

  return (
    <>
      <button
        type="button"
        // The Discovery card's wrapper drags and taps on pointer events: keep ours to ourselves.
        onClick={(e) => { e.stopPropagation(); haptic.selection(); setOpen(true) }}
        onPointerDown={stop}
        aria-label={iconOnly ? t.verified.tag : undefined}
        data-testid="verified-tag"
        className={[
          'inline-flex items-center flex-none rounded-full font-medium leading-none pointer-events-auto',
          iconOnly ? 'p-0.5' : 'gap-1 text-[12px] ps-1.5 pe-2.5 py-1',
          overlay ? 'text-white' : 'text-txt',
          className,
        ].join(' ')}
        style={
          iconOnly ? undefined
            : overlay ? { background: 'rgba(0,0,0,.45)', backdropFilter: 'blur(8px)' }
              : { background: `color-mix(in srgb, ${VERIFIED_GREEN} 14%, transparent)` }
        }
      >
        <Icon name="verified" size={iconOnly ? 20 : 16} style={{ color: green }} />
        {!iconOnly && t.verified.tag}
      </button>

      {/* In document.body: on the Discovery card an ancestor is CSS-transformed,
          which would pin the sheet's position:fixed to the card. React events
          still bubble through a portal to the card, so they stop at this wrapper. */}
      {open && createPortal(
        <div
          onClick={stop}
          onPointerDown={stop}
          onPointerMove={stop}
          onPointerUp={stop}
          onPointerCancel={stop}
        >
          <VerifiedInfoSheet open name={name} onClose={() => setOpen(false)} />
        </div>,
        document.body,
      )}
    </>
  )
}
