import { useEffect, useState } from 'react'
import type { ChangeEvent } from 'react'
import { api } from '../api.js'
import { t } from '../i18n.js'
import { Icon } from '../components/ui'
import { PhotoEditor } from '../components/PhotoEditor.js'
import { photoRejectCode, photoRejectMessage } from '../utils/photoRejectError.js'

// Shown when the account is paused for photo re-verification. Non-terminal:
// uploading a new profile photo (not one that was removed) lifts the pause server-side (see photos
// confirm), so we just reload afterwards to re-run auth and land in the app.
// The picked file goes through the same crop editor as a profile photo.
export function PhotoRequired() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [editingFile, setEditingFile] = useState<File | null>(null)
  // The cropped photo whose upload failed, kept so it can be sent again as-is.
  const [failedFile, setFailedFile] = useState<File | null>(null)
  // Paused by the face check (the photos are not the selfie's face): say so.
  // Unknown / failed → the general wording.
  const [notYou, setNotYou] = useState(false)

  useEffect(() => {
    let alive = true
    api.faceVerification.status()
      .then((s) => { if (alive) setNotYou(s.photoMismatch === true) })
      .catch(() => {})
    return () => { alive = false }
  }, [])

  function onPick(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setError(null)
    setFailedFile(null)
    setEditingFile(file)
  }

  async function onConfirm(file: File) {
    setEditingFile(null)
    setError(null)
    setFailedFile(null)
    setBusy(true)
    try {
      await api.photos.upload(file)
      window.location.reload()
    } catch (err) {
      const code = photoRejectCode(err)
      setError(code ? photoRejectMessage(code) : t.photoRequired.error)
      // A refused file needs another photo; anything else can be retried as-is.
      if (!code) setFailedFile(file)
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col items-center justify-center h-full gap-4 px-8 text-center bg-bg text-txt">
      <div className="w-[72px] h-[72px] rounded-m3-lg bg-primary-container flex items-center justify-center">
        <Icon name="camera" size={32} className="text-primary" />
      </div>
      <h1 className="text-[24px] font-medium">{notYou ? t.photoRequired.notYouTitle : t.photoRequired.title}</h1>
      <p className="text-[14px] text-txt2 leading-relaxed">{notYou ? t.photoRequired.notYouBody : t.photoRequired.body}</p>
      {error && <p className="text-[13px] text-error" role="alert">{error}</p>}
      {failedFile && !busy && (
        <button
          type="button"
          onClick={() => { void onConfirm(failedFile) }}
          className="mt-2 inline-flex items-center gap-2 rounded-full bg-primary text-white h-11 px-6 text-[14px] font-medium shadow-m3-1"
        >
          <Icon name="refresh" size={18} />
          {t.photoGrid.retry}
        </button>
      )}
      <label
        className={[
          'inline-flex items-center gap-2 rounded-full h-11 px-6 text-[14px] font-medium',
          failedFile && !busy ? 'text-primary' : 'mt-2 bg-primary text-white shadow-m3-1',
          busy ? 'opacity-60 pointer-events-none' : 'cursor-pointer',
        ].join(' ')}
      >
        <Icon name="camera" size={18} />
        {busy ? t.photoRequired.uploading : failedFile ? t.photoEditor.pickAnother : t.photoRequired.upload}
        <input type="file" accept="image/*" className="sr-only" disabled={busy} onChange={onPick} />
      </label>
      {editingFile && (
        <PhotoEditor
          file={editingFile}
          onCancel={() => setEditingFile(null)}
          onConfirm={onConfirm}
        />
      )}
    </div>
  )
}
