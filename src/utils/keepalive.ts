/** Keepalive bodies are capped at 64 KB in total; stay well under it. */
const KEEPALIVE_MAX_BODY = 48 * 1024

export function isLargeBody(body: BodyInit | null | undefined): boolean {
  if (body == null) return false
  if (typeof body === 'string') return body.length > KEEPALIVE_MAX_BODY / 4 // UTF-16 → up to 4 bytes/char; be safe
  if (typeof Blob !== 'undefined' && body instanceof Blob) return body.size > KEEPALIVE_MAX_BODY
  return true
}
