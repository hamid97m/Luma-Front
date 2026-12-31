import { useEffect, useRef, useState } from 'react'
import { api } from '../api.js'
import { mainButtonSupported, useMainButton, telegramFirstName, telegramHasPhoto, haptic } from '../telegram.js'
import { PhotoEditor } from '../components/PhotoEditor.js'
import { PhotoUploadProgress } from '../components/PhotoUploadProgress.js'
import { t, useLocaleStore } from '../i18n.js'
import { Button, IconButton, Input, Textarea, Chip, Icon, Sheet } from '../components/ui/index.js'
import { isValidName, nameHasDigit } from '../utils/validateName.js'
import { cityError, isValidCity } from '../utils/validateCity.js'
import { signupErrorDetail, track, type SignupStep } from '../signupTrack.js'
import { profileTextError, profileTextMessage } from '../utils/profileTextError.js'
import { photoRejectCode, photoRejectMessage } from '../utils/photoRejectError.js'
import { autoLookingFor } from '../utils/autoLookingFor.js'
import { FaceCheckFlow, type FaceCheckOutcome } from '../components/faceVerify/FaceCheckFlow.js'

interface State {
  name: string
  city: string
  age: string
  gender: 'woman' | 'man' | 'nonbinary' | ''
  pref: 'men' | 'women' | 'everyone' | ''
  interests: string[]
  bio: string
}

interface Props {
  onComplete: () => Promise<void>
  /** Auth said the face check is a signup step (`faceVerificationSignup`). */
  faceCheck?: boolean
}

type StepName = Exclude<SignupStep, 'picker'>

// Step order; also each step's funnel name. The face check (when on) sits
// right before the photo.
const BASE_STEPS: readonly StepName[] = ['name', 'city', 'age', 'gender', 'pref', 'interests', 'photo']
const FACE_STEPS: readonly StepName[] = ['name', 'city', 'age', 'gender', 'pref', 'interests', 'face', 'photo']

/** No HTTP answer at all: offline, dropped, or the upload stalled. */
function isConnectionError(err: unknown): boolean {
  const e = err as { status?: unknown; code?: unknown } | null | undefined
  if (typeof e?.status === 'number' && e.status > 0) return false
  return e?.code !== 'compress'
}

/** What the alert says. The server answers with bare codes
 *  (`{"error":"photo_confirm_failed"}`), which used to be shown as-is. */
function photoUploadErrorMessage(err: unknown): string {
  if ((err as { code?: unknown } | null | undefined)?.code === 'compress') return t.photoEditor.error
  const code = photoRejectCode(err)
  return code ? photoRejectMessage(code) : t.photoGrid.uploadFailed
}

function cityMessage(city: string): string | null {
  const err = cityError(city)
  if (err === 'digits') return t.onboarding.cityNoDigits
  if (err === 'too_long') return t.onboarding.cityTooLong
  if (err === 'invalid' && city.trim().length >= 2) return t.onboarding.cityInvalid
  return null
}

function genderLabel(gender: State['gender']): string {
  if (gender === 'woman') return t.onboarding.genders[0]
  if (gender === 'man') return t.onboarding.genders[1]
  if (gender === 'nonbinary') return t.onboarding.genders[2]
  return ''
}

function isValid(step: StepName, state: State, photoUploaded: boolean, faceDone: boolean): boolean {
  if (step === 'name') return isValidName(state.name)
  if (step === 'city') return isValidCity(state.city)
  if (step === 'age') { const n = Number(state.age); return n >= 18 && n <= 99 }
  if (step === 'gender') return state.gender !== ''
  if (step === 'pref') return state.pref !== ''
  if (step === 'interests') return state.interests.length >= 3
  if (step === 'face') return faceDone
  if (step === 'photo') return photoUploaded
  return false
}

export function Onboarding({ onComplete, faceCheck = false }: Props) {
  const [step, setStep] = useState(0)
  // Face check step: on when auth asked for it, unless /status says it's off now.
  const [faceStep, setFaceStep] = useState(faceCheck)
  const [faceDone, setFaceDone] = useState(false)
  const [state, setState] = useState<State>({
    name: '', city: '', age: '', gender: '', pref: '', interests: [], bio: '',
  })
  // Persian-language members are only asked their gender; who they are
  // interested in follows from it (man → women, woman → men), so the "pref"
  // step is left out. It stays for other languages and for non-binary.
  const locale = useLocaleStore((s) => s.locale)
  const skipPref = locale === 'fa' && state.gender !== 'nonbinary'
  const allSteps = faceStep ? FACE_STEPS : BASE_STEPS
  const steps = skipPref ? allSteps.filter((s) => s !== 'pref') : allSteps
  const cur = steps[Math.min(step, steps.length - 1)]
  const [photoUploaded, setPhotoUploaded] = useState(false)
  const [photoPreview, setPhotoPreview] = useState<string | null>(null)
  // The cropped photo whose upload failed (+ why), kept so it can be sent again as-is.
  const [failedPhoto, setFailedPhoto] = useState<{ file: File; message: string } | null>(null)
  const [uploadPhase, setUploadPhase] = useState<{ phase: 'processing' | 'uploading' | 'finalizing'; progress: number } | null>(null)
  const [saving, setSaving] = useState(false)
  // Server-side review of the name (POST /profile/me/check-text) in flight.
  const [checkingName, setCheckingName] = useState(false)
  // Rejection messages from the profile-text review (name step / bio on the last step).
  const [nameError, setNameError] = useState('')
  const [bioError, setBioError] = useState('')
  // Gender is locked after signup, so Continue on the gender step asks first.
  const [genderConfirmOpen, setGenderConfirmOpen] = useState(false)
  const [ageError, setAgeError] = useState(false)
  const [interestsError, setInterestsError] = useState(false)
  const [editingFile, setEditingFile] = useState<File | null>(null)
  const [tgPhotoLoading, setTgPhotoLoading] = useState(false)
  const [tgPhotoFailed, setTgPhotoFailed] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => { track('step_view', { step: cur }) }, [cur])

  useEffect(() => {
    if (!faceCheck) return
    let alive = true
    api.faceVerification.status()
      .then((s) => { if (alive && s.signupStep === false) setFaceStep(false) })
      .catch(() => { /* keep the step; a 409 not_required on submit moves on anyway */ })
    return () => { alive = false }
  }, [faceCheck])

  const valid = isValid(cur, state, photoUploaded, faceDone)
  const cityHint = cur === 'city' ? cityMessage(state.city) : null
  const onPhotoStep = cur === 'photo'
  const onFaceStep = cur === 'face'
  const photoBusy = !!editingFile || !!uploadPhase || tgPhotoLoading

  // A face check already captured isn't shown again when stepping back/forward.
  const stepFrom = (from: number, dir: 1 | -1) => {
    let n = from + dir
    if (steps[n] === 'face' && faceDone) n += dir
    return Math.max(0, Math.min(steps.length - 1, n))
  }
  const back = () => setStep((s) => stepFrom(s, -1))

  const onFaceOutcome = (outcome: FaceCheckOutcome) => {
    // captured (or passed / in review / no longer required): on to the photo.
    track('face_captured', { step: 'face', detail: outcome === 'captured' ? undefined : outcome.toLowerCase() })
    setFaceDone(true)
    setStep(steps.indexOf('photo'))
  }

  const next = async (genderConfirmed = false) => {
    if (editingFile || uploadPhase || tgPhotoLoading || checkingName || saving) return
    // The interests step keeps its button clickable even below the minimum so the
    // tap can surface *why* it's blocked, instead of silently doing nothing.
    if (cur === 'interests' && state.interests.length < 3) {
      setInterestsError(true)
      haptic.notification('error')
      return
    }
    if (!valid) return
    if (cur === 'gender' && !genderConfirmed) {
      haptic.selection()
      setGenderConfirmOpen(true)
      return
    }
    if (cur === 'name') {
      // Let the server review the name before moving on. Only an explicit
      // rejection / limit blocks; a network or server error fails open (the
      // final save re-checks it anyway).
      setCheckingName(true)
      try {
        await api.profile.checkText('name', state.name.trim())
      } catch (err) {
        const pe = profileTextError(err)
        if (pe) {
          setNameError(profileTextMessage(pe))
          haptic.notification('error')
          return
        }
      } finally {
        setCheckingName(false)
      }
    }
    if (step < steps.length - 1) {
      setStep((s) => stepFrom(s, 1))
    } else {
      setSaving(true)
      try {
        await api.profile.update({
          name: state.name.trim(),
          location: state.city.trim(),
          age: Number(state.age),
          gender: state.gender as 'man' | 'woman' | 'nonbinary',
          looking_for: autoLookingFor(locale, state.gender) ?? (state.pref as 'men' | 'women' | 'everyone'),
          bio: state.bio.trim() || null,
          interests: state.interests,
          // The language chosen on first open (or the Telegram-mapped default).
          locale: useLocaleStore.getState().locale,
        })
        await onComplete()
      } catch (err) {
        track('submit_failed', { step: 'photo', detail: signupErrorDetail(err) })
        const pe = profileTextError(err)
        if (pe) {
          haptic.notification('error')
          const text = profileTextMessage(pe)
          if (pe.kind === 'rejected' && pe.field === 'name') {
            // Nothing was saved — send them back to fix the name.
            setNameError(text)
            setStep(0)
          } else if (pe.kind === 'rejected' && pe.field === 'bio') {
            setBioError(text)
          } else {
            window.Telegram?.WebApp?.showAlert?.(text)
          }
          return
        }
        const msg = err instanceof Error ? err.message : t.errors.unknown
        window.Telegram?.WebApp?.showAlert?.(t.onboarding.error(msg))
      } finally {
        setSaving(false)
      }
    }
  }

  // Native Telegram button drives earlier steps. The photo step uses the in-app
  // button instead: the docked MainButton stays visible over the cropper and
  // uses Telegram's own accent.
  useMainButton({
    text: onPhotoStep ? t.onboarding.enter : t.onboarding.continue,
    visible: !onPhotoStep && !onFaceStep && !photoBusy && !genderConfirmOpen,
    // Step 4 stays enabled below the minimum so the tap can explain the block.
    enabled: (valid || cur === 'interests') && !saving && !checkingName && !photoBusy,
    loading: saving || checkingName,
    onClick: () => { void next() },
  })

  const toggleInterest = (tag: string) => {
    setState((s) => {
      if (s.interests.includes(tag)) {
        return { ...s, interests: s.interests.filter((x) => x !== tag) }
      }
      if (s.interests.length >= 5) return s
      return { ...s, interests: [...s.interests, tag] }
    })
    setInterestsError(false)
  }

  const handlePhotoFile = async (file: File) => {
    if (photoPreview) URL.revokeObjectURL(photoPreview)
    const preview = URL.createObjectURL(file)
    setPhotoPreview(preview)
    setFailedPhoto(null)
    setUploadPhase({ phase: 'processing', progress: 0 })
    const upload = () => api.photos.upload(file, (progress, phase = 'uploading') => setUploadPhase({
      phase: phase === 'finalizing' || progress >= 100 ? 'finalizing' : 'uploading',
      progress,
    }))
    try {
      try {
        await upload()
      } catch (err) {
        // A dropped or stalled connection (no HTTP answer): one quiet retry
        // before bothering the user — signup's last step, worth keeping.
        if (!isConnectionError(err)) throw err
        track('photo_failed', { step: 'photo', detail: signupErrorDetail(err, 'file') })
        setUploadPhase({ phase: 'processing', progress: 0 })
        await upload()
      }
      setPhotoUploaded(true)
      track('photo_ok', { step: 'photo', detail: 'file' })
    } catch (err) {
      // Already on the profile: an earlier try landed and only its answer was lost.
      if (photoRejectCode(err) === 'duplicate_photo') {
        setPhotoUploaded(true)
        track('photo_ok', { step: 'photo', detail: 'file' })
        return
      }
      track('photo_failed', { step: 'photo', detail: signupErrorDetail(err, 'file') })
      if (photoRejectCode(err)) {
        // This file is refused: another photo is needed.
        setPhotoPreview(null)
        window.Telegram?.WebApp?.showAlert?.(photoUploadErrorMessage(err))
      } else {
        // Keep the cropped photo on the tile, with a retry button under it.
        setFailedPhoto({ file, message: photoUploadErrorMessage(err) })
      }
    } finally {
      setUploadPhase(null)
    }
  }

  // Pull the launching user's Telegram profile photo straight into their starter
  // photo — no crop step. The file-picker path stays fully usable alongside it.
  const handleTelegramPhoto = async () => {
    setTgPhotoLoading(true)
    try {
      const { photo } = await api.photos.fromTelegram()
      if (photoPreview) URL.revokeObjectURL(photoPreview)
      setPhotoPreview(photo.url)
      setPhotoUploaded(true)
      track('photo_ok', { step: 'photo', detail: 'telegram' })
    } catch (err) {
      track('photo_failed', { step: 'photo', detail: signupErrorDetail(err, 'telegram') })
      // Telegram often won't hand us the photo (privacy settings, or the user never
      // started the bot). Drop the button and go straight to the file picker
      // instead of a dead-end alert — the browser may block the programmatic
      // open, so the inline hint still points at the photo tile.
      setTgPhotoFailed(true)
      fileInputRef.current?.click()
    } finally {
      setTgPhotoLoading(false)
    }
  }

  return (
    <div
      className="flex flex-col h-full relative overflow-hidden bg-bg text-txt"
      style={{ paddingTop: 'var(--tg-safe-top)' }}
    >
      {/* Top bar */}
      <div className="relative z-10 flex items-center gap-2 px-4 pt-12 pb-4">
        <IconButton
          icon="arrow-right"
          onClick={back}
          aria-label={t.aria.back}
          tone="ghost"
          iconSize={22}
          className={`text-txt transition-opacity ${step === 0 ? 'opacity-0 pointer-events-none' : 'opacity-100'}`}
        />
        <div className="flex-1 flex gap-1 pe-2">
          {Array.from({ length: steps.length }).map((_, i) => (
            <div
              key={i}
              className={`h-1 flex-1 rounded-full transition-colors duration-500 ${i <= step ? 'bg-primary' : 'bg-surface-high'}`}
            />
          ))}
        </div>
      </div>

      {/* Step content */}
      <div className="relative z-10 flex-1 overflow-y-auto px-6 py-2">
        <div key={step} className="animate-fade-up flex flex-col gap-5">

          {/* Step 0: Name */}
          {cur === 'name' && (
            <>
              <h2 className="text-[28px] font-medium leading-tight text-txt">{t.onboarding.nameQ}</h2>
              <Input
                autoFocus
                type="text"
                value={state.name}
                onChange={(e) => { setState((s) => ({ ...s, name: e.target.value })); setNameError('') }}
                placeholder={t.onboarding.namePlaceholder}
                className="text-[18px] font-normal"
              />
              {nameHasDigit(state.name) ? (
                <p className="text-error text-sm">{t.onboarding.nameNoDigits}</p>
              ) : nameError && (
                <p className="text-error text-sm" role="alert">{nameError}</p>
              )}
              {state.name.trim() === '' && telegramFirstName() && (
                <Button
                  variant="text"
                  size="sm"
                  className="self-start"
                  onClick={() => {
                    setState((s) => ({ ...s, name: telegramFirstName() ?? '' }))
                    haptic.selection()
                  }}
                >
                  {t.onboarding.useTelegramName}
                </Button>
              )}
            </>
          )}

          {/* Step 1: City */}
          {cur === 'city' && (
            <>
              <h2 className="text-[28px] font-medium leading-tight text-txt">{t.onboarding.cityQ}</h2>
              <Input
                autoFocus
                type="text"
                value={state.city}
                onChange={(e) => setState((s) => ({ ...s, city: e.target.value }))}
                placeholder={t.onboarding.cityPlaceholder}
                className="text-[18px] font-normal"
              />
              {cityHint && (
                <p className="text-error text-sm">{cityHint}</p>
              )}
            </>
          )}

          {/* Step 2: Age */}
          {cur === 'age' && (
            <>
              <h2 className="text-[28px] font-medium leading-tight text-txt">{t.onboarding.ageQ}</h2>
              <Input
                autoFocus
                type="number"
                min={18}
                max={99}
                value={state.age}
                onChange={(e) => {
                  setState((s) => ({ ...s, age: e.target.value }))
                  setAgeError(e.target.value.length >= 2 && Number(e.target.value) < 18)
                }}
                placeholder="25"
                className="text-[44px] font-medium text-center rounded-m3-lg"
              />
              {ageError && (
                <p className="text-error text-sm text-center">{t.onboarding.ageMin}</p>
              )}
            </>
          )}

          {/* Step 3: Gender */}
          {cur === 'gender' && (
            <>
              <h2 className="text-[28px] font-medium leading-tight text-txt">{t.onboarding.iAm}</h2>
              <div className="flex flex-col gap-2.5">
                {/* Only woman and man are offered: «غیره» was picked by mistake (mostly by men). */}
                {([['woman', t.onboarding.genders[0]], ['man', t.onboarding.genders[1]]] as const).map(([val, label]) => {
                  const selected = state.gender === val
                  return (
                    <button
                      key={val}
                      onClick={() => setState((s) => ({ ...s, gender: val }))}
                      aria-pressed={selected}
                      className={`rounded-m3-md px-[17px] py-[15px] text-[15px] text-start flex items-center justify-between cursor-pointer transition-colors border-2 ${
                        selected
                          ? 'bg-primary-container text-on-primary-container border-primary font-medium'
                          : 'bg-surface text-txt border-transparent'
                      }`}
                    >
                      <span>{label}</span>
                      {selected && <Icon name="check" size={20} className="text-primary" strokeWidth={2.5} />}
                    </button>
                  )
                })}
              </div>
              <p className="text-txt2 text-[13px] flex items-center gap-1.5">
                <Icon name="alert-triangle" size={14} className="flex-none" />
                {t.onboarding.genderLockHint}
              </p>
            </>
          )}

          {/* Step 4: Preference */}
          {cur === 'pref' && (
            <>
              <h2 className="text-[28px] font-medium leading-tight text-txt">{t.onboarding.interestedIn}</h2>
              <div className="flex flex-col gap-2.5">
                {([['men', t.onboarding.prefOptions[0]], ['women', t.onboarding.prefOptions[1]], ['everyone', t.onboarding.prefOptions[2]]] as const).map(([val, label]) => {
                  const selected = state.pref === val
                  return (
                    <button
                      key={val}
                      onClick={() => setState((s) => ({ ...s, pref: val }))}
                      className={`rounded-m3-md px-[17px] py-[15px] text-[15px] text-start flex items-center justify-between cursor-pointer transition-colors border-2 ${
                        selected
                          ? 'bg-primary-container text-on-primary-container border-primary font-medium'
                          : 'bg-surface text-txt border-transparent'
                      }`}
                    >
                      <span>{label}</span>
                      {selected && <Icon name="check" size={20} className="text-primary" strokeWidth={2.5} />}
                    </button>
                  )
                })}
              </div>
            </>
          )}

          {/* Step 5: Interests */}
          {cur === 'interests' && (
            <>
              <div>
                <h2 className="text-[28px] font-medium leading-tight text-txt">{t.onboarding.pickInterests}</h2>
                <p className="text-[13px] text-txt2 mt-1.5">
                  {t.onboarding.tagCount(state.interests.length)}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {t.interests.map((tag) => (
                  <Chip
                    key={tag}
                    selected={state.interests.includes(tag)}
                    onClick={() => toggleInterest(tag)}
                  >
                    {tag}
                  </Chip>
                ))}
              </div>
              {interestsError && (
                <p className="text-error text-sm">{t.onboarding.interestsMin}</p>
              )}
            </>
          )}

          {/* Face check (signup mode) — its own start button and camera overlay. */}
          {cur === 'face' && (
            <FaceCheckFlow
              mode="signup"
              onOutcome={onFaceOutcome}
              onCameraError={(reason) => track('face_camera_error', { step: 'face', detail: reason })}
              onSubmit={() => track('face_submit', { step: 'face' })}
              onRejected={(code) => track('face_rejected', { step: 'face', detail: code })}
            />
          )}

          {/* Photo + Bio */}
          {cur === 'photo' && (
            <>
              <h2 className="text-[28px] font-medium leading-tight text-txt">{t.onboarding.photoBio}</h2>
              <div className="flex gap-4">
                <label className="relative cursor-pointer flex-shrink-0">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    className="sr-only"
                    onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) { track('photo_pick', { step: 'photo' }); setEditingFile(f) } }}
                  />
                  <div className={`relative w-32 h-32 rounded-m3-lg flex flex-col items-center justify-center overflow-hidden box-border ${
                    photoPreview ? '' : 'border-2 border-dashed border-outline bg-bg'
                  }`}>
                    {photoPreview
                      ? <img src={photoPreview} alt="" className="w-full h-full object-cover rounded-m3-lg" />
                      : <Icon name="camera" size={28} className="text-primary" />
                    }
                    {(uploadPhase || tgPhotoLoading) && (
                      <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-3" style={{ background: 'var(--scrim)' }}>
                        {tgPhotoLoading || uploadPhase?.phase === 'processing' ? (
                          <span className="text-[11px] text-white font-medium animate-pulse">{t.onboarding.resizing}</span>
                        ) : (
                          <PhotoUploadProgress phase={uploadPhase?.phase === 'finalizing' ? 'finalizing' : 'uploading'} progress={uploadPhase?.progress ?? 0} onDark />
                        )}
                      </div>
                    )}
                  </div>
                  {photoUploaded && (
                    <span className="absolute -top-2 -end-2 bg-primary text-white text-[10px] font-medium px-2.5 py-0.5 rounded-full">
                      {t.onboarding.added}
                    </span>
                  )}
                </label>

                <div className="flex-1 flex flex-col gap-1">
                  <Textarea
                    rows={5}
                    maxLength={150}
                    value={state.bio}
                    onChange={(e) => { setState((s) => ({ ...s, bio: e.target.value })); setBioError('') }}
                    placeholder={t.onboarding.bioPlaceholder}
                  />
                  <p className="text-end text-[11px] text-txt3">{state.bio.length}/150</p>
                  {bioError && (
                    <p className="text-error text-sm" role="alert">{bioError}</p>
                  )}
                </div>
              </div>
              {failedPhoto && !uploadPhase && !photoUploaded && (
                <div className="flex items-center gap-3 bg-surface rounded-m3-md px-3.5 py-3" role="alert">
                  <p className="flex-1 text-error text-[13px] leading-relaxed">{failedPhoto.message}</p>
                  <Button size="sm" className="flex-none" onClick={() => { void handlePhotoFile(failedPhoto.file) }}>
                    {t.photoGrid.retry}
                  </Button>
                </div>
              )}
              {!photoUploaded && !tgPhotoFailed && telegramHasPhoto() && (
                <Button
                  variant="tonal"
                  size="sm"
                  className="self-start"
                  disabled={tgPhotoLoading || !!uploadPhase}
                  onClick={handleTelegramPhoto}
                >
                  {t.onboarding.useTelegramPhoto}
                </Button>
              )}
              {!photoUploaded && tgPhotoFailed && (
                <p className="text-txt2 text-[13px]">{t.onboarding.telegramPhotoFailed}</p>
              )}
              <div className="flex gap-2.5 bg-surface rounded-m3-md px-3.5 py-3">
                <Icon name={state.gender === 'woman' ? 'shield' : 'alert-triangle'} size={16} className="text-primary flex-none mt-px" />
                <p className="text-txt2 text-[12px] leading-relaxed">
                  {state.gender === 'woman' ? t.onboarding.realPhotosWomen : t.onboarding.realPhotos}
                </p>
              </div>
              <p className="text-txt3 text-[12px] text-center">
                {t.onboarding.pauseNote}
              </p>
            </>
          )}
        </div>
      </div>

      {/* Photo step always uses the in-app button (Luma colors, hidden while a
          photo is being chosen or uploaded). Other steps fall back to it only
          when Telegram provides no MainButton. */}
      {!onFaceStep && (onPhotoStep ? photoUploaded && !photoBusy : !mainButtonSupported()) && (
        <div className="relative z-10 px-6 pt-4" style={{ paddingBottom: 'calc(2.5rem + var(--native-safe-bottom))' }}>
          <Button block size="lg" onClick={() => { void next() }} disabled={saving || checkingName || (!onPhotoStep && !valid && cur !== 'interests')}>
            {saving || checkingName ? '…' : onPhotoStep ? t.onboarding.enter : t.onboarding.continue}
          </Button>
        </div>
      )}

      <Sheet open={genderConfirmOpen} onClose={() => setGenderConfirmOpen(false)}>
        <div className="flex flex-col items-center text-center pb-2">
          <div className="w-14 h-14 rounded-m3-lg bg-primary-container flex items-center justify-center mb-3.5">
            <Icon name="alert-triangle" size={26} className="text-primary" />
          </div>
          <h2 className="text-[19px] font-semibold text-txt">{t.onboarding.genderConfirmTitle}</h2>
          <p className="mt-2.5 text-[13.5px] leading-[1.9] text-txt2">
            {t.onboarding.genderConfirmBody(genderLabel(state.gender))}
          </p>
          <Button
            block
            size="lg"
            className="mt-5"
            onClick={() => { setGenderConfirmOpen(false); void next(true) }}
          >
            {t.onboarding.genderConfirmYes}
          </Button>
          <Button variant="text" block className="mt-2" onClick={() => setGenderConfirmOpen(false)}>
            {t.onboarding.genderConfirmChange}
          </Button>
        </div>
      </Sheet>

      {editingFile && (
        <PhotoEditor
          file={editingFile}
          onCancel={() => {
            track('photo_failed', { step: 'photo', detail: 'editor:cancel' })
            setEditingFile(null)
          }}
          onError={(reason) => track('photo_failed', { step: 'photo', detail: `editor:${reason}` })}
          onConfirm={async (edited) => {
            setEditingFile(null)
            await handlePhotoFile(edited)
          }}
        />
      )}
    </div>
  )
}
