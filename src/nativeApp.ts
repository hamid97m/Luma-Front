// Android app: what the shell needs from a signed-in session — this phone's
// push token on the server, and store purchases the server hasn't seen yet.
import { useEffect } from 'react'
import { api } from './api.js'
import { isNative, nativeCall, nativeStore, onNativeEvent } from './native.js'
import { recoverStorePurchases } from './nativeStore.js'

let sentToken: string | null = null

function registerPushToken(token: string | null | undefined): void {
  if (!token || token === sentToken) return
  // Only logged: the app works without push, and the next launch tries again.
  api.devices.setPushToken(token).then(() => { sentToken = token }).catch(() => {})
}

/** Ask the shell for the push token again (e.g. right after notifications were allowed). */
export function refreshPushToken(): void {
  if (!isNative()) return
  nativeCall<{ token: string | null }>('pushToken').then((r) => registerPushToken(r?.token)).catch(() => {})
}

/** Runs while the signed-in app is on screen. Does nothing outside the Android app. */
export function useNativeApp(active: boolean): void {
  useEffect(() => {
    if (!active || !isNative()) return
    // A new sign-in may be another account: the token goes to the server again.
    sentToken = null
    refreshPushToken()
    const offToken = onNativeEvent<{ token?: string }>('pushToken', (p) => registerPushToken(p?.token))

    if (!nativeStore()) return offToken
    recoverStorePurchases()
    const onVisible = () => {
      if (document.visibilityState === 'visible') recoverStorePurchases()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      offToken()
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [active])
}

/** The chat is open: its notification has done its job. */
export function clearChatNotification(chatId: string): void {
  if (!isNative()) return
  nativeCall('clearChatNotification', { chatId }).catch(() => {})
}
