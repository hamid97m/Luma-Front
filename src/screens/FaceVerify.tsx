import { useEffect, useState } from 'react'
import { api } from '../api.js'
import { t } from '../i18n.js'
import { Button } from '../components/ui'
import { FaceCheckFlow, FaceMessage, type FaceCheckOutcome } from '../components/faceVerify/FaceCheckFlow.js'

type View = 'loading' | 'check' | 'review'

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

  const onOutcome = (outcome: FaceCheckOutcome) => {
    if (outcome === 'review' || outcome === 'inReview') setView('review')
    // passed / not required anymore (/ captured, signup only): re-run auth into the app.
    // rejected (clear mismatch with the profile photos): the same reload lands
    // back here, now saying the last attempt wasn't accepted.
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
