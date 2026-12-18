import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { api } from '../src/api.js'
import { t } from '../src/i18n.js'

const EDITED = new File(['e'], 'photo.jpg', { type: 'image/jpeg' })
vi.mock('../src/components/PhotoEditor.js', () => ({
  PhotoEditor: (props: { onConfirm: (file: File) => void }) => (
    <button data-testid="editor-confirm" onClick={() => props.onConfirm(EDITED)}>editor</button>
  ),
}))

import { PhotoRequired } from '../src/screens/PhotoRequired.js'

describe('PhotoRequired photo editor wiring', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(api.photos.upload).mockResolvedValue({ id: 'p1', url: 'u', position: 0 } as never)
    vi.mocked(api.faceVerification.status).mockResolvedValue({ required: false, state: 'none', verifiedAt: null })
  })

  it('shows the general wording by default, also when the status cannot be read', async () => {
    vi.mocked(api.faceVerification.status).mockRejectedValue(new Error('offline'))
    render(<PhotoRequired />)
    expect(screen.getByText(t.photoRequired.title)).toBeInTheDocument()
    await waitFor(() => expect(api.faceVerification.status).toHaveBeenCalled())
    expect(screen.queryByText(t.photoRequired.notYouTitle)).not.toBeInTheDocument()
  })

  it('paused by the face check → says the photo is not the user', async () => {
    vi.mocked(api.faceVerification.status).mockResolvedValue({ required: true, state: 'review', verifiedAt: null, photoMismatch: true })
    render(<PhotoRequired />)
    expect(await screen.findByText(t.photoRequired.notYouTitle)).toBeInTheDocument()
    expect(screen.getByText(t.photoRequired.notYouBody)).toBeInTheDocument()
    expect(screen.queryByText(t.photoRequired.title)).not.toBeInTheDocument()
  })

  it('opens the editor on file select and uploads the edited file on confirm', async () => {
    const { container } = render(<PhotoRequired />)

    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    const picked = new File([new ArrayBuffer(10)], 'orig.png', { type: 'image/png' })
    fireEvent.change(input, { target: { files: [picked] } })

    expect(api.photos.upload).not.toHaveBeenCalled()
    fireEvent.click(await screen.findByTestId('editor-confirm'))

    await waitFor(() =>
      expect(api.photos.upload).toHaveBeenCalledWith(EDITED),
    )
  })

  it('tells the user when the photo was removed before, instead of "try again"', async () => {
    vi.mocked(api.photos.upload).mockRejectedValue(
      Object.assign(new Error('{"error":"photo_previously_removed"}'), { status: 409 }))
    const { container } = render(<PhotoRequired />)
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [EDITED] } })
    fireEvent.click(await screen.findByTestId('editor-confirm'))
    expect(await screen.findByText(t.photoGrid.previouslyRemoved)).toBeInTheDocument()
  })

  it('a failed upload keeps the cropped photo: retry sends it again without picking or cropping', async () => {
    vi.mocked(api.photos.upload).mockRejectedValueOnce(new Error('network'))
    const { container } = render(<PhotoRequired />)
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [EDITED] } })
    fireEvent.click(await screen.findByTestId('editor-confirm'))
    expect(await screen.findByText(t.photoRequired.error)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: t.photoGrid.retry }))
    await waitFor(() => expect(api.photos.upload).toHaveBeenCalledTimes(2))
    expect(vi.mocked(api.photos.upload).mock.calls[1][0]).toBe(EDITED)
    expect(screen.queryByTestId('editor-confirm')).not.toBeInTheDocument()
  })

  it('a refused photo gets no retry button', async () => {
    vi.mocked(api.photos.upload).mockRejectedValue(
      Object.assign(new Error('{"error":"photo_previously_removed"}'), { status: 409 }))
    const { container } = render(<PhotoRequired />)
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [EDITED] } })
    fireEvent.click(await screen.findByTestId('editor-confirm'))
    expect(await screen.findByText(t.photoGrid.previouslyRemoved)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: t.photoGrid.retry })).not.toBeInTheDocument()
  })
})
