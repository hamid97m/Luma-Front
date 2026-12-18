import { useEffect, useState } from 'react'
import { api } from '../api.js'
import { t } from '../i18n.js'
import { Button } from '../components/ui'
import { FaceCheckFlow, FaceMessage, type FaceCheckOutcome } from '../components/faceVerify/FaceCheckFlow.js'

type View = 'loading' | 'check' | 'review'
const REVIEW_POLL_MS = 5000

// Shown while an admin requires a face check (selfie KYC). Like PhotoRequired
// it locks the app. Passed → reload into the app; otherwise the attempt
// waits for an admin ("review"), who approves or rejects (→ retry here).
export function FaceVerify() {
  const [view, setView] = useState<View>('loading')
  const [rejectedBefore, setRejectedBefore] = useState(false)

  useEffect(() => {
    let alive = true
    api.faceVerification.status()
      .then((s) => {
        if (!alive) return
        setRejectedBefore(s.state === 'rejected')
        setView(s.state === 'review' ? 'review' : 'check')
      })
      .catch(() => { if (alive) setView('check') })
    return () => { alive = false }
  }, [])

  // While waiting, ask again every few seconds: the comparison with a new
  // profile photo finishes on its own, and an admin may decide meanwhile.
  // Requirement gone (passed / approved), a retry is open (rejected), or the
  // new photo wasn't the user either (paused again) → reload onto the right screen.
  useEffect(() => {
    if (view !== 'review') return
    const timer = setInterval(() => {
      api.faceVerification.status()
        .then((s) => { if (!s.required || s.state !== 'review' || s.photoMismatch) window.location.reload() })
        .catch(() => {})
    }, REVIEW_POLL_MS)
    return () => clearInterval(timer)
  }, [view])

  const onOutcome = (outcome: FaceCheckOutcome) => {
    if (outcome === 'review' || outcome === 'inReview') setView('review')
    // passed / not required anymore (/ captured, signup only): re-run auth into the app.
    // photo_required (the profile photos are someone else): the account is
    // paused now, so the same reload lands on the "upload your own photo" screen.
    else window.location.reload()
  }

  if (view === 'loading') return <div className="h-full bg-bg" data-testid="face-loading" />

  if (view === 'review') {
    return (
      <FaceMessage icon="clock" title={t.faceVerify.reviewTitle} body={t.faceVerify.reviewBody}>
        <Button variant="tonal" icon="refresh" onClick={() => window.location.reload()}>
          {t.faceVerify.reviewRefresh}
        </Button>
      </FaceMessage>
    )
  }

  return <FaceCheckFlow mode="gate" rejectedBefore={rejectedBefore} onOutcome={onOutcome} />
}
