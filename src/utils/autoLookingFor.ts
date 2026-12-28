import type { Locale } from '../i18n/locale.js'

/** Persian-language members are not asked who they are interested in: a man
 * is set to women and a woman to men. Null means "ask" (another language, or
 * a gender with no fixed answer). */
export function autoLookingFor(locale: Locale, gender: string): 'men' | 'women' | null {
  if (locale !== 'fa') return null
  if (gender === 'man') return 'women'
  if (gender === 'woman') return 'men'
  return null
}
