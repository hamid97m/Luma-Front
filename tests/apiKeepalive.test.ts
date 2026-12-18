import { describe, it, expect } from 'vitest'
import { isLargeBody } from '../src/utils/keepalive.js'

// Browsers throw on keepalive fetches with a body over 64 KB (before sending),
// which silently broke the face-check upload (three ~150 KB selfies).
describe('isLargeBody (keepalive guard)', () => {
  it('keeps keepalive for no body and small JSON', () => {
    expect(isLargeBody(undefined)).toBe(false)
    expect(isLargeBody(null)).toBe(false)
    expect(isLargeBody(JSON.stringify({ text: 'سلام' }))).toBe(false)
  })
  it('drops keepalive for a face-check sized body', () => {
    const shot = 'A'.repeat(150_000)
    expect(isLargeBody(JSON.stringify({ front: shot, left: shot, right: shot }))).toBe(true)
  })
  it('drops keepalive for large blobs and unknown body types', () => {
    expect(isLargeBody(new Blob([new Uint8Array(100_000)]))).toBe(true)
    expect(isLargeBody(new Blob([new Uint8Array(100)]))).toBe(false)
    expect(isLargeBody(new FormData())).toBe(true)
  })
})
