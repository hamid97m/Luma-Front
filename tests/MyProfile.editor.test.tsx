import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { api } from '../src/api.js'
import { t } from '../src/i18n.js'

// Stub the editor: immediately confirm with a sentinel edited file.
const EDITED = new File(['e'], 'photo.jpg', { type: 'image/jpeg' })
vi.mock('../src/components/PhotoEditor.js', () => ({
  PhotoEditor: (props: any) => (
    <button data-testid="editor-confirm" onClick={() => props.onConfirm(EDITED)}>editor</button>
  ),
}))

const PROFILE = {
  id: 'u1', name: 'Ali', age: 25, bio: '', location: '', gender: 'male',
  interested_in: 'female', interests: [], prompt: '', answer: '',
  is_active: true, photos: [], setupComplete: true,
}

import { MyProfile } from '../src/screens/MyProfile.js'

describe('MyProfile photo editor wiring', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // jsdom doesn't implement these; a failed upload previews the cropped file.
    URL.createObjectURL = vi.fn(() => 'blob:mock')
    URL.revokeObjectURL = vi.fn()
    vi.mocked(api.profile.get).mockResolvedValue(PROFILE as any)
    vi.mocked(api.photos.upload).mockResolvedValue({ id: 'p1', url: 'u', position: 0 } as any)
  })

  it('opens the editor on file select and uploads the edited file on confirm', async () => {
    const { container } = render(<MyProfile onOpenSupport={vi.fn()} />)
    await screen.findByText(t.profile.title)

    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    const picked = new File([new ArrayBuffer(10)], 'orig.png', { type: 'image/png' })
    fireEvent.change(input, { target: { files: [picked] } })

    // Editor appears, confirm it.
    fireEvent.click(await screen.findByTestId('editor-confirm'))

    await waitFor(() =>
      expect(api.photos.upload).toHaveBeenCalledWith(EDITED, expect.any(Function)),
    )
  })

  it('a failed upload keeps the cropped photo on its slot: retry sends it again, no picking or cropping', async () => {
    vi.mocked(api.photos.upload).mockRejectedValueOnce(new Error('network'))
    const { container } = render(<MyProfile onOpenSupport={vi.fn()} />)
    await screen.findByText(t.profile.title)

    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [EDITED] } })
    fireEvent.click(await screen.findByTestId('editor-confirm'))

    const retry = await screen.findByRole('button', { name: t.photoGrid.retry })
    expect(screen.getByText(t.photoGrid.notUploaded)).toBeInTheDocument()
    fireEvent.click(retry)

    await waitFor(() => expect(api.photos.upload).toHaveBeenCalledTimes(2))
    expect(vi.mocked(api.photos.upload).mock.calls[1][0]).toBe(EDITED)
    await waitFor(() => expect(screen.queryByRole('button', { name: t.photoGrid.retry })).not.toBeInTheDocument())
    expect(screen.queryByTestId('editor-confirm')).not.toBeInTheDocument()
  })

  it('a failed upload can be discarded, giving the empty slot back', async () => {
    vi.mocked(api.photos.upload).mockRejectedValueOnce(new Error('network'))
    const { container } = render(<MyProfile onOpenSupport={vi.fn()} />)
    await screen.findByText(t.profile.title)
    const inputs = container.querySelectorAll('input[type="file"]').length

    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [EDITED] } })
    fireEvent.click(await screen.findByTestId('editor-confirm'))
    fireEvent.click(await screen.findByRole('button', { name: t.photoGrid.discard }))

    expect(screen.queryByRole('button', { name: t.photoGrid.retry })).not.toBeInTheDocument()
    expect(container.querySelectorAll('input[type="file"]').length).toBe(inputs)
  })
})
