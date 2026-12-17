// Mid-session "verify your face" gate: any API call answered with
// 403 face_verification_required switches the app to the FaceVerify screen.
// Kept out of api.ts so screens/tests that mock the api module still get a
// working subscription.
type Listener = () => void
const listeners = new Set<Listener>()

/** Subscribe to a mid-session face-verification requirement. Returns an unsubscribe. */
export function onFaceVerificationRequired(fn: Listener): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

export function notifyFaceVerificationRequired(): void {
  for (const fn of listeners) fn()
}
