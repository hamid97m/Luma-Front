import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { MyProfile } from '../src/screens/MyProfile.js'
import { api } from '../src/api.js'
import { t } from '../src/i18n.js'

vi.mock('../src/api.js', () => ({
  api: {
    auth: { verify: vi.fn() },
    profile: { get: vi.fn(), update: vi.fn(), delete: vi.fn() },
    photos: { getUploadUrl: vi.fn(), delete: vi.fn(), reorder: vi.fn(), uploadFile: vi.fn() },
    discovery: { feed: vi.fn() },
    swipes: { swipe: vi.fn() },
    matches: { list: vi.fn() },
  },
}))

const PROFILE = {
  id: 'u1', name: 'Ali', age: 25, gender: 'man' as const, looking_for: 'women' as const,
  bio: null, interests: [], location: null,
  icebreaker_prompt: null, icebreaker_answer: null,
  is_active: true, photos: [], setupComplete: true,
}

describe('MyProfile settings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('opens the settings sheet when the gear icon is clicked', async () => {
    vi.mocked(api.profile.get).mockResolvedValue(PROFILE as any)
    render(<MyProfile onOpenSupport={vi.fn()} />)

    await waitFor(() => screen.getByText(t.profile.title))
    fireEvent.click(screen.getByLabelText(t.aria.settings))

    expect(screen.getByText(t.settings.pause)).toBeInTheDocument()
  })

  it('closes the settings sheet when dismissed (Escape)', async () => {
    vi.mocked(api.profile.get).mockResolvedValue(PROFILE as any)
    render(<MyProfile onOpenSupport={vi.fn()} />)

    await waitFor(() => screen.getByText(t.profile.title))
    fireEvent.click(screen.getByLabelText(t.aria.settings))
    fireEvent.keyDown(document.body, { key: 'Escape' })

    expect(screen.queryByText(t.settings.pause)).not.toBeInTheDocument()
  })

  it('deletes a photo from its action sheet, showing a loading state on the photo while in flight', async () => {
    const ph1 = { id: 'ph1', url: 'http://x/ph1.jpg', position: 0 }
    const ph2 = { id: 'ph2', url: 'http://x/ph2.jpg', position: 1 }
    // Mount with two photos; after the delete completes, the refetch returns one.
    vi.mocked(api.profile.get)
      .mockResolvedValueOnce({ ...PROFILE, photos: [ph1, ph2] } as any)
      .mockResolvedValue({ ...PROFILE, photos: [ph1] } as any)

    // Hold the delete open so we can observe the in-flight loading state.
    let resolveDelete: () => void
    vi.mocked(api.photos.delete).mockReturnValue(
      new Promise<any>((res) => { resolveDelete = () => res({ ok: true }) })
    )

    const { container } = render(<MyProfile onOpenSupport={vi.fn()} />)
    await waitFor(() => screen.getByText(t.profile.title))

    const photo = (id: string) => container.querySelector(`img[src="http://x/${id}.jpg"]`)
    await waitFor(() => expect(photo('ph2')).toBeInTheDocument())
    const slot = photo('ph2')!.parentElement!
    expect(slot.querySelector('.animate-spin')).not.toBeInTheDocument()

    // Tapping a photo opens its action sheet; delete lives there.
    fireEvent.click(photo('ph2')!)
    const del = screen.getByRole('button', { name: t.myProfile.deletePhotoAction })
    expect(del).not.toBeDisabled()
    fireEvent.click(del)

    // The sheet closes and the photo shows a spinner while deleting.
    expect(screen.queryByRole('button', { name: t.myProfile.deletePhotoAction })).not.toBeInTheDocument()
    expect(api.photos.delete).toHaveBeenCalledWith('ph2')
    await waitFor(() => expect(slot.querySelector('.animate-spin')).toBeInTheDocument())
    // Other photos can't be acted on meanwhile.
    fireEvent.click(photo('ph1')!)
    expect(screen.queryByRole('button', { name: t.myProfile.deletePhotoAction })).not.toBeInTheDocument()

    // Finish the delete → loading clears and the photo is gone.
    resolveDelete!()
    await waitFor(() => expect(photo('ph2')).not.toBeInTheDocument())
    expect(photo('ph1')).toBeInTheDocument()
    expect(container.querySelector('.animate-spin')).not.toBeInTheDocument()
  })

  it('disables delete in the action sheet for the last remaining photo', async () => {
    const ph1 = { id: 'ph1', url: 'http://x/ph1.jpg', position: 0 }
    vi.mocked(api.profile.get).mockResolvedValue({ ...PROFILE, photos: [ph1] } as any)

    const { container } = render(<MyProfile onOpenSupport={vi.fn()} />)
    await waitFor(() => expect(container.querySelector('img[src="http://x/ph1.jpg"]')).toBeInTheDocument())

    fireEvent.click(container.querySelector('img[src="http://x/ph1.jpg"]')!)

    expect(screen.getByRole('button', { name: t.myProfile.deletePhotoAction })).toBeDisabled()
    expect(screen.getByText(t.myProfile.lastPhotoHint)).toBeInTheDocument()
  })
})
