import '@testing-library/jest-dom'
import { vi } from 'vitest'

// Mock scrollIntoView
Element.prototype.scrollIntoView = vi.fn()

// Existing tests assert Persian copy via `t`; pin the locale so the new
// Telegram-language default (en) doesn't flip them.
localStorage.setItem('luma.locale', 'fa')

// Mock Telegram WebApp global
Object.assign(window, {
  Telegram: {
    WebApp: {
      initData: 'mock_init_data',
      initDataUnsafe: {
        user: { id: 123, first_name: 'Ali', username: 'ali' },
      },
      ready: vi.fn(),
      expand: vi.fn(),
      close: vi.fn(),
    },
  },
})

vi.mock('@telegram-apps/sdk-react', () => ({
  useRawInitData: () => 'mock_init_data',
  useLaunchParams: () => ({
    tgWebAppData: undefined,
    tgWebAppPlatform: 'tdesktop',
    tgWebAppVersion: '7.0',
    tgWebAppThemeParams: {},
  }),
}))

vi.mock('../src/api.ts', () => ({
  onAccountPaused: () => () => {},
  api: {
    auth: { verify: vi.fn() },
    profile: {
      get: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(() => Promise.resolve({ ok: true })),
      setWriteAccess: vi.fn(() => Promise.resolve({ ok: true })),
      setLocale: vi.fn(() => Promise.resolve({ ok: true, locale: 'fa' })),
      checkText: vi.fn(() => Promise.resolve({ ok: true })),
    },
    faceVerification: { status: vi.fn(() => Promise.resolve({ required: false, state: 'none', verifiedAt: null })), submit: vi.fn() },
    photos: { getUploadUrl: vi.fn(), delete: vi.fn(), reorder: vi.fn(), upload: vi.fn(), uploadFile: vi.fn(), fromTelegram: vi.fn() },
    discovery: { feed: vi.fn() },
    swipes: { swipe: vi.fn() },
    matches: { list: vi.fn(), unreadCount: vi.fn() },
    messages: { list: vi.fn(), send: vi.fn(), markRead: vi.fn(() => Promise.resolve({ ok: true })), typing: vi.fn(() => Promise.resolve({ ok: true })) },
    requests: {
      list: vi.fn(() => Promise.resolve({ requests: [] })),
      sent: vi.fn(() => Promise.resolve({ requests: [] })),
      accept: vi.fn(),
      ignore: vi.fn(),
    },
    gifts: {
      intros: vi.fn(() => Promise.resolve({ intros: [] })),
      acceptIntro: vi.fn(),
      dismissIntro: vi.fn(),
    },
  },
}))

// Never open a real /events stream in tests; subscribe/dispatch stay real so
// screens can be driven with `dispatch(...)`.
vi.mock('../src/realtime.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/realtime.ts')>()),
  startRealtime: vi.fn(),
  stopRealtime: vi.fn(),
}))
