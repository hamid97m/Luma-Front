import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import '@testing-library/jest-dom'
import { PhotoGrid } from '../src/components/PhotoGrid.js'
import type { Photo } from '../src/components/PhotoGrid.js'
import { t } from '../src/i18n.js'

// Photos are decorative (alt=""), so they have no accessible "img" role.
const photoImgs = () => Array.from(document.querySelectorAll('img'))
// The add slot is a dashed tile holding a plus icon and the file input.
const addInput = () => document.querySelector('label input[type="file"]')
const deleteButtons = () => screen.getAllByRole('button', { name: t.aria.deletePhoto })
const xIcons = () => document.querySelectorAll('button svg')

const PHOTOS: Photo[] = [
  { id: 'p1', url: 'https://example.com/p1.jpg', position: 0 },
  { id: 'p2', url: 'https://example.com/p2.jpg', position: 1 },
]

describe('PhotoGrid', () => {
  it('renders existing photos as images', () => {
    render(
      <PhotoGrid photos={PHOTOS} onUpload={vi.fn()} onDelete={vi.fn()} onReorder={vi.fn()} />
    )
    expect(photoImgs().map((i) => i.getAttribute('src'))).toEqual(PHOTOS.map((p) => p.url))
  })

  it('shows add slot when below maxPhotos', () => {
    render(
      <PhotoGrid photos={PHOTOS} onUpload={vi.fn()} onDelete={vi.fn()} onReorder={vi.fn()} maxPhotos={6} />
    )
    expect(addInput()).toBeInTheDocument()
  })

  it('hides add slot when at maxPhotos', () => {
    const sixPhotos = Array.from({ length: 6 }, (_, i) => ({
      id: `p${i}`, url: `https://example.com/p${i}.jpg`, position: i,
    }))
    render(
      <PhotoGrid photos={sixPhotos} onUpload={vi.fn()} onDelete={vi.fn()} onReorder={vi.fn()} maxPhotos={6} />
    )
    expect(addInput()).not.toBeInTheDocument()
  })

  it('calls onDelete when the delete button is clicked', async () => {
    const onDelete = vi.fn().mockResolvedValue(undefined)
    render(
      <PhotoGrid photos={PHOTOS} onUpload={vi.fn()} onDelete={onDelete} onReorder={vi.fn()} />
    )
    fireEvent.click(deleteButtons()[0])
    await waitFor(() => expect(onDelete).toHaveBeenCalledWith('p1'))
  })

  it('shows a spinner and disables the button on the photo being deleted', async () => {
    let resolveDelete: () => void
    const onDelete = vi.fn(() => new Promise<void>((resolve) => { resolveDelete = resolve }))
    render(
      <PhotoGrid photos={PHOTOS} onUpload={vi.fn()} onDelete={onDelete} onReorder={vi.fn()} />
    )
    const buttons = deleteButtons()
    expect(buttons).toHaveLength(2)
    fireEvent.click(buttons[0])

    await waitFor(() => expect(buttons[0]).toBeDisabled())
    expect(onDelete).toHaveBeenCalledWith('p1')
    expect(buttons[0].querySelector('.animate-spin')).toBeInTheDocument()
    expect(buttons[1]).not.toBeDisabled()
    expect(xIcons()).toHaveLength(1) // only p2's button still shows the x icon

    resolveDelete!()
    await waitFor(() => expect(buttons[0]).not.toBeDisabled())
    expect(buttons[0].querySelector('.animate-spin')).not.toBeInTheDocument()
    expect(xIcons()).toHaveLength(2)
  })

  it('shows error banner for non-image file type', async () => {
    const onUpload = vi.fn()
    render(
      <PhotoGrid photos={[]} onUpload={onUpload} onDelete={vi.fn()} onReorder={vi.fn()} />
    )
    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    const badFile = new File(['x'], 'doc.pdf', { type: 'application/pdf' })
    fireEvent.change(input, { target: { files: [badFile] } })
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument())
    expect(onUpload).not.toHaveBeenCalled()
  })

  it('shows error banner for file over 20MB', async () => {
    const onUpload = vi.fn()
    render(
      <PhotoGrid photos={[]} onUpload={onUpload} onDelete={vi.fn()} onReorder={vi.fn()} />
    )
    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    const bigFile = new File([new ArrayBuffer(21 * 1024 * 1024)], 'big.jpg', { type: 'image/jpeg' })
    fireEvent.change(input, { target: { files: [bigFile] } })
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument())
    expect(onUpload).not.toHaveBeenCalled()
  })

  it('swaps photos on tap-select then tap-place and calls onReorder', async () => {
    const onReorder = vi.fn().mockResolvedValue(undefined)
    render(
      <PhotoGrid photos={PHOTOS} onUpload={vi.fn()} onDelete={vi.fn()} onReorder={onReorder} />
    )
    const imgs = photoImgs()
    fireEvent.click(imgs[0])  // select p1
    fireEvent.click(imgs[1])  // place on p2 → swap → [p2, p1]
    await waitFor(() => expect(onReorder).toHaveBeenCalledWith(['p2', 'p1']))
  })

  it('deselects photo when tapped again', () => {
    const onReorder = vi.fn()
    render(
      <PhotoGrid photos={PHOTOS} onUpload={vi.fn()} onDelete={vi.fn()} onReorder={onReorder} />
    )
    const imgs = photoImgs()
    fireEvent.click(imgs[0])  // select
    fireEvent.click(imgs[0])  // deselect
    expect(onReorder).not.toHaveBeenCalled()
  })
})
