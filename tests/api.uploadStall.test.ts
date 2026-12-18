import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// 100 KB: four pieces at the starting piece size.
const SIZE = 100 * 1024
vi.mock('../src/utils/compress.js', () => ({
  compressImage: vi.fn(async () => new Blob([new Uint8Array(SIZE)], { type: 'image/jpeg' })),
}))

// setup.ts mocks api globally; this file tests the real one.
vi.unmock('../src/api.ts')
import { api, UPLOAD_STALL_MS, UPLOAD_CHUNK_BYTES, UPLOAD_CHUNK_TRIES } from '../src/api.js'
import { compressImage } from '../src/utils/compress.js'

type Answer = { status: number; body?: unknown } | 'stall' | 'error'

// A storage server that keeps what it is sent. `script` decides what happens
// to each request, in order; with no entry left the request is stored.
const server = {
  held: 0,
  script: [] as Answer[],
  requests: [] as { url: string; offset: number | null; length: number; type: string }[],
}

class FakeXhr {
  static last: FakeXhr
  status = 0
  responseText = ''
  aborted = false
  private url = ''
  private type = ''
  upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null }
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  constructor() { FakeXhr.last = this }
  open(_method: string, url: string) { this.url = url }
  setRequestHeader(_name: string, value: string) { this.type = value }
  abort() { this.aborted = true }
  send(body: Blob) {
    const query = new URL(this.url).searchParams
    const offset = query.has('offset') ? Number(query.get('offset')) : null
    const total = Number(query.get('total'))
    server.requests.push({ url: this.url, offset, length: body.size, type: this.type })
    const answer = server.script.shift()
    if (answer === 'stall') return
    queueMicrotask(() => {
      if (answer === 'error') return this.onerror?.()
      if (answer) {
        this.status = answer.status
        this.responseText = JSON.stringify(answer.body ?? {})
      } else if (offset === null) {
        server.held = body.size
        this.status = 200
        this.responseText = JSON.stringify({ ok: true })
      } else if (offset > server.held) {
        this.status = 409
        this.responseText = JSON.stringify({ error: 'offset_mismatch', received: server.held })
      } else {
        server.held = Math.max(server.held, offset + body.size)
        this.status = 200
        this.responseText = JSON.stringify({ ok: true, received: server.held, done: server.held === total })
      }
      this.onload?.()
    })
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  server.held = 0
  server.script = []
  server.requests = []
  vi.stubGlobal('XMLHttpRequest', FakeXhr)
  vi.stubGlobal('fetch', vi.fn(async (url: string) =>
    new Response(JSON.stringify(String(url).endsWith('/confirm')
      ? { photo: { id: 'p1', url: 'https://img/p1', position: 0 } }
      : { uploadUrl: 'https://up/token', photoId: 'p1' }), { status: 200 })))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const file = () => new File(['x'], 'a.jpg', { type: 'image/jpeg' })
/** Let the upload run, waiting out every stall and pause. */
const settle = () => vi.advanceTimersByTimeAsync(UPLOAD_CHUNK_TRIES * (UPLOAD_STALL_MS + 5000))

describe('photo upload in pieces', () => {
  it('sends the photo in pieces, each from where the last one ended', async () => {
    const p = api.photos.upload(file())
    await settle()
    await expect(p).resolves.toMatchObject({ id: 'p1' })
    expect(server.held).toBe(SIZE)
    expect(server.requests.map((r) => r.offset)).toEqual([0, 1, 2, 3].map((i) => i * UPLOAD_CHUNK_BYTES))
    expect(server.requests.every((r) => r.length <= UPLOAD_CHUNK_BYTES && r.type === 'application/octet-stream')).toBe(true)
    expect(server.requests[0].url).toBe(`https://up/token?offset=0&total=${SIZE}`)
  })

  it('sends a stalled piece again, smaller, and finishes', async () => {
    server.script = [undefined as unknown as Answer, 'stall', 'error']
    const p = api.photos.upload(file())
    await settle()
    await expect(p).resolves.toMatchObject({ id: 'p1' })
    expect(server.held).toBe(SIZE)
    const [, stalled, failed, retried] = server.requests
    expect(stalled.offset).toBe(UPLOAD_CHUNK_BYTES)
    expect(failed).toMatchObject({ offset: UPLOAD_CHUNK_BYTES, length: UPLOAD_CHUNK_BYTES / 2 })
    expect(retried).toMatchObject({ offset: UPLOAD_CHUNK_BYTES, length: UPLOAD_CHUNK_BYTES / 4 })
  })

  it('continues from what the server holds when the answer to a piece was lost', async () => {
    const p = api.photos.upload(file())
    p.catch(() => {})
    // The server stored the first two pieces, but the phone never heard about the second.
    server.held = 2 * UPLOAD_CHUNK_BYTES
    server.script = [{ status: 409, body: { error: 'offset_mismatch', received: 2 * UPLOAD_CHUNK_BYTES } }]
    await settle()
    await expect(p).resolves.toMatchObject({ id: 'p1' })
    expect(server.requests[1].offset).toBe(2 * UPLOAD_CHUNK_BYTES)
    expect(server.held).toBe(SIZE)
  })

  it('gives up with code "timeout" when every try stalls', async () => {
    server.script = Array(UPLOAD_CHUNK_TRIES).fill('stall')
    const p = api.photos.upload(file())
    const check = expect(p).rejects.toMatchObject({ code: 'timeout' })
    await settle()
    await check
    expect(server.requests).toHaveLength(UPLOAD_CHUNK_TRIES)
    expect(FakeXhr.last.aborted).toBe(true)
  })

  it('keeps waiting while bytes are still moving', async () => {
    server.script = ['stall']
    const p = api.photos.upload(file())
    p.catch(() => {})
    await vi.advanceTimersByTimeAsync(UPLOAD_STALL_MS - 1000)
    FakeXhr.last.upload.onprogress?.({ lengthComputable: true, loaded: 5, total: 10 })
    await vi.advanceTimersByTimeAsync(UPLOAD_STALL_MS - 1000)
    expect(FakeXhr.last.aborted).toBe(false)
    expect(server.requests).toHaveLength(1)
  })

  it('does not retry a refused link', async () => {
    server.script = [{ status: 403, body: { error: 'invalid_upload_token' } }]
    const p = api.photos.upload(file())
    const check = expect(p).rejects.toMatchObject({ status: 403 })
    await settle()
    await check
    expect(server.requests).toHaveLength(1)
  })

  it('sends the whole file to a server that does not know pieces', async () => {
    server.script = [{ status: 200, body: { ok: true } }]
    const p = api.photos.upload(file())
    await settle()
    await expect(p).resolves.toMatchObject({ id: 'p1' })
    expect(server.requests[1]).toMatchObject({ url: 'https://up/token', offset: null, length: SIZE, type: 'image/jpeg' })
    expect(server.held).toBe(SIZE)
  })

  it('reports progress that never passes the end', async () => {
    const seen: number[] = []
    const p = api.photos.upload(file(), (pct) => seen.push(pct))
    await settle()
    await p
    expect(Math.max(...seen)).toBe(100)
  })

  it('reports a compression failure as code "compress", not a network error', async () => {
    vi.mocked(compressImage).mockRejectedValueOnce(new Error('boom'))
    await expect(api.photos.upload(file())).rejects.toMatchObject({ code: 'compress' })
  })
})
