import { useEffect, useRef, useState } from 'react'
import { api } from '../api.js'
import { useAuthStore, useReferralStore, useVerifyStore } from '../store.js'
import type { UserProfile } from '../types.js'
import { SettingsSheet } from '../components/SettingsSheet.js'
import { PhotoEditor } from '../components/PhotoEditor.js'
import { PhotoUploadProgress } from '../components/PhotoUploadProgress.js'
import { PremiumCard } from '../components/premium/PremiumCard.js'
import { VerifiedInfoSheet } from '../components/verified/VerifiedInfoSheet.js'
import { VERIFIED_COLOR } from '../components/verified/colors.js'
import { Card, IconButton, Icon, Sheet } from '../components/ui/index.js'
import type { IconName } from '../components/ui/index.js'
import { haptic } from '../telegram.js'
import { t, useLocaleStore } from '../i18n.js'
import { autoLookingFor } from '../utils/autoLookingFor.js'
import { isValidName, nameHasDigit } from '../utils/validateName.js'
import { cityError } from '../utils/validateCity.js'
import { icebreakerPromptIndex } from '../utils/icebreaker.js'
import { profileTextError, profileTextMessage, type ProfileTextField } from '../utils/profileTextError.js'
import { photoRejectCode, photoRejectMessage } from '../utils/photoRejectError.js'

// Icebreaker prompts shown in the picker. `prompt` is stored verbatim on the
// profile (free-text column), `icon` is the glyph tile, and `hint` is the
// one-line coaching nudge the picker shows under each option. Copy lives in
// t.icebreakers; the icon list here pairs with it 1:1 by index.
interface Icebreaker {
  prompt: string
  icon: IconName
  hint: string
}

const ICEBREAKER_ICONS: IconName[] = [
  'sun', 'help-circle', 'heart', 'zap', 'coffee', 'flag',
  'sparkles', 'star', 'flame', 'map-pin', 'message-dots', 'verified',
]

// Built on demand (not at module scope): the locale store may switch to the
// user's saved language after this module has loaded in the launch locale.
const icebreakers = (): Icebreaker[] =>
  t.icebreakers.map((ib, i) => ({
    prompt: ib.prompt,
    hint: ib.hint,
    icon: ICEBREAKER_ICONS[i] ?? 'sparkle',
  }))

// Resolve a stored prompt string to its metadata. Falls back gracefully for
// legacy/custom prompts that aren't in the current list.
function icebreakerFor(prompt: string | null | undefined): Icebreaker {
  const list = icebreakers()
  const match = list.find((i) => i.prompt === prompt)
  if (match) return match
  return { prompt: prompt || list[0].prompt, icon: 'sparkle', hint: '' }
}

const SLOT_IDS = ['p', 'a', 'b', 'c', 'd', 'e'] as const

function InfoCard({ children }: { children: React.ReactNode }) {
  return (
    <Card variant="filled" className="rounded-m3-lg">
      {children}
    </Card>
  )
}

function FieldLabel({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return (
    <p className={`text-[11px] font-medium text-txt2 tracking-wide mb-1.5 flex items-center gap-1.5 ${className}`}>{children}</p>
  )
}

export function MyProfile({ onOpenSupport }: { onOpenSupport: () => void }) {
  const { user: storeUser, setUser } = useAuthStore()
  const referralEnabled = useReferralStore((s) => s.status?.enabled) === true
  const likesReward = useReferralStore((s) => s.status?.likesReward)
  const [profile, setProfile] = useState<UserProfile | null>(storeUser)

  // Editable field states
  const [name, setName] = useState(storeUser?.name ?? '')
  const [nameError, setNameError] = useState('')
  const [age, setAge] = useState(String(storeUser?.age ?? ''))
  const [ageError, setAgeError] = useState('')
  const [location, setLocation] = useState(storeUser?.location ?? '')
  const [locationError, setLocationError] = useState('')
  const [bio, setBio] = useState(storeUser?.bio ?? '')
  const [bioError, setBioError] = useState('')
  const [gender, setGender] = useState<UserProfile['gender']>(storeUser?.gender ?? 'man')
  const [lookingFor, setLookingFor] = useState<UserProfile['looking_for']>(storeUser?.looking_for ?? 'women')
  const [tags, setTags] = useState<string[]>(storeUser?.interests ?? [])
  const [tagPicker, setTagPicker] = useState(false)
  const ICEBREAKERS = icebreakers()
  const [prompt, setPrompt] = useState(storeUser?.icebreaker_prompt ?? ICEBREAKERS[0].prompt)
  const [answer, setAnswer] = useState(storeUser?.icebreaker_answer ?? '')
  const [answerError, setAnswerError] = useState('')
  const [promptPicker, setPromptPicker] = useState(false)
  const [uploading, setUploading] = useState<{ slotId: string; phase: 'processing' | 'uploading' | 'finalizing'; progress: number } | null>(null)
  // A cropped photo whose upload failed, kept so it can be retried as-is.
  const [failedUpload, setFailedUpload] = useState<{ file: File; slotId: string; replaceId?: string; preview: string } | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [verifiedInfoOpen, setVerifiedInfoOpen] = useState(false)
  const [editing, setEditing] = useState<{ file: File; slotId: string; replaceId?: string } | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  // The photo whose action sheet (change / set-main / delete) is open.
  const [sheetPhoto, setSheetPhoto] = useState<{ id: string; slotId: string; isPrimary: boolean } | null>(null)
  const changeInputRef = useRef<HTMLInputElement>(null)
  // Which photo a pending "change" file pick targets (read in the input's onChange).
  const replaceTargetRef = useRef<{ id: string; slotId: string } | null>(null)

  useEffect(() => {
    api.profile.get().then((p) => {
      setProfile(p)
      setUser(p)
      setName(p.name)
      setAge(String(p.age))
      setLocation(p.location ?? '')
      setBio(p.bio ?? '')
      setGender(p.gender)
      setLookingFor(p.looking_for)
      setTags(p.interests)
      setPrompt(p.icebreaker_prompt ?? ICEBREAKERS[0].prompt)
      setAnswer(p.icebreaker_answer ?? '')
    })
  }, [])

  const save = (updates: Partial<Parameters<typeof api.profile.update>[0]>) =>
    api.profile.update(updates).catch(() => {})

  // Saves of user-written text go through the server's profile-text review. A
  // rejection (422) or check cap (429) saves nothing: show why under the field
  // and keep what they typed so they can fix it. Other errors stay silent.
  const textErrorSetters: Record<ProfileTextField, (msg: string) => void> = {
    name: setNameError,
    bio: setBioError,
    icebreaker_answer: setAnswerError,
  }
  const saveText = (field: ProfileTextField, updates: Partial<Parameters<typeof api.profile.update>[0]>) =>
    api.profile.update(updates).catch((err) => {
      const pe = profileTextError(err)
      if (!pe) return
      haptic.notification('error')
      textErrorSetters[pe.kind === 'rejected' ? pe.field : field](profileTextMessage(pe))
    })

  const removeTag = (tag: string) => {
    const next = tags.filter((x) => x !== tag)
    setTags(next)
    save({ interests: next })
  }

  const addTag = (tag: string) => {
    if (tags.includes(tag)) return
    const next = [...tags, tag]
    setTags(next)
    save({ interests: next })
  }

  // Persian-language men and women are not asked who they are interested in
  // (it follows from their gender), so the row is not shown to them.
  const locale = useLocaleStore((s) => s.locale)
  const showLookingFor = autoLookingFor(locale, gender) === null

  const pickLookingFor = (l: UserProfile['looking_for']) => {
    if (l === lookingFor) return
    setLookingFor(l)
    haptic.selection()
    save({ looking_for: l })
  }

  // Upload (or, with replaceId, replace) the cropped photo. Any failure that
  // isn't the file itself being refused keeps the cropped file on its slot
  // with a retry button — no picking and cropping the same photo again.
  const runPhotoUpload = async (file: File, slotId: string, replaceId?: string) => {
    setFailedUpload((prev) => {
      if (prev) URL.revokeObjectURL(prev.preview)
      return null
    })
    setUploading({ slotId, phase: 'processing', progress: 0 })
    const onProgress = (progress: number, phase: 'uploading' | 'finalizing' = 'uploading') => setUploading({
      slotId,
      phase: phase === 'finalizing' || progress >= 100 ? 'finalizing' : 'uploading',
      progress,
    })
    try {
      if (replaceId) await api.photos.replace(replaceId, file, onProgress)
      else await api.photos.upload(file, onProgress)
      const p = await api.profile.get()
      setProfile(p)
      setUser(p)
    } catch (err) {
      const code = photoRejectCode(err)
      if (code) window.Telegram?.WebApp?.showAlert?.(photoRejectMessage(code))
      else setFailedUpload({ file, slotId, replaceId, preview: URL.createObjectURL(file) })
    } finally {
      setUploading(null)
    }
  }

  const discardFailedUpload = () => {
    if (failedUpload) URL.revokeObjectURL(failedUpload.preview)
    setFailedUpload(null)
  }

  const handlePhotoDelete = async (photoId: string) => {
    if (deletingId) return
    setDeletingId(photoId)
    try {
      await api.photos.delete(photoId)
      const p = await api.profile.get()
      setProfile(p)
      setUser(p)
    } finally {
      setDeletingId(null)
    }
  }

  const setPrimaryPhoto = async (photoId: string) => {
    if (!profile) return
    const order = [...profile.photos].sort((a, b) => a.position - b.position).map((p) => p.id)
    if (order[0] === photoId) return
    const nextOrder = [photoId, ...order.filter((id) => id !== photoId)]

    const byId = new Map(profile.photos.map((p) => [p.id, p]))
    const reordered = { ...profile, photos: nextOrder.map((id, i) => ({ ...byId.get(id)!, position: i })) }
    setProfile(reordered)
    setUser(reordered)

    try {
      await api.photos.reorder(nextOrder)
    } catch {
      const p = await api.profile.get()
      setProfile(p)
      setUser(p)
    }
  }

  const handlePauseChange = (nextIsActive: boolean) => {
    if (!profile) return
    const updated = { ...profile, is_active: nextIsActive }
    setProfile(updated)
    setUser(updated)
  }

  if (!profile) {
    return (
      <div className="flex items-center justify-center h-full">
        <img src="/luma-icon.png" alt="" className="w-14 h-14 rounded-2xl animate-pulse-heart select-none" />
      </div>
    )
  }

  const photos = profile.photos.sort((a, b) => a.position - b.position)
  // Verified-badge state. The verify flow (mounted in App) refreshes the store
  // user, so the store wins over this screen's own copy. Absent = older backend.
  const faceVerification = storeUser?.faceVerification ?? profile.faceVerification

  return (
    <div className="flex flex-col h-full overflow-y-auto pb-6">
      <div className="flex items-center justify-between px-5 pt-12 pb-4">
        <h1 className="text-2xl font-medium text-txt">{t.profile.title}</h1>
        <IconButton
          icon="settings"
          onClick={() => setSettingsOpen(true)}
          aria-label={t.aria.settings}
          tone="surface"
          iconSize={18}
        />
      </div>

      <div className="flex flex-col gap-3 px-4">

        {/* Photo grid */}
        <div className="photo-grid">
          {SLOT_IDS.map((slotId, i) => {
            const photo = photos[i]
            return (
              <div key={slotId} className={`slot-${slotId} relative rounded-m3-md overflow-hidden`}>
                {failedUpload?.slotId === slotId && !uploading ? (
                  <div className="relative w-full h-full">
                    <img src={failedUpload.preview} alt="" className="w-full h-full object-cover" />
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-1" style={{ background: 'rgba(0,0,0,.55)' }} role="alert">
                      <span className="text-[11px] text-white font-medium text-center leading-tight">{t.photoGrid.notUploaded}</span>
                      <button
                        type="button"
                        onClick={() => {
                          haptic.selection()
                          void runPhotoUpload(failedUpload.file, failedUpload.slotId, failedUpload.replaceId)
                        }}
                        className="inline-flex items-center gap-1 rounded-full bg-primary text-white text-[11px] font-medium h-7 px-2.5"
                      >
                        <Icon name="refresh" size={13} />
                        {t.photoGrid.retry}
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={discardFailedUpload}
                      aria-label={t.photoGrid.discard}
                      className="absolute top-1 end-1 w-6 h-6 rounded-full flex items-center justify-center text-white"
                      style={{ background: 'rgba(0,0,0,.5)' }}
                    >
                      <Icon name="x" size={13} />
                    </button>
                  </div>
                ) : photo ? (
                  <>
                    <img
                      src={photo.url}
                      alt=""
                      onClick={() => {
                        if (deletingId || uploading) return
                        haptic.selection()
                        setSheetPhoto({ id: photo.id, slotId, isPrimary: slotId === 'p' })
                      }}
                      className="w-full h-full object-cover cursor-pointer"
                    />
                    {slotId === 'p' && (
                      <span className="absolute bottom-2 start-2 text-white text-[10px] font-medium px-2.5 py-0.5 rounded-full" style={{ background: 'rgba(0,0,0,.45)', backdropFilter: 'blur(6px)' }}>
                        {t.myProfile.primary}
                      </span>
                    )}
                    {(deletingId === photo.id || uploading?.slotId === slotId) && (
                      <div className="absolute inset-0 flex items-center justify-center" style={{ background: 'rgba(0,0,0,.45)' }}>
                        <div className="w-6 h-6 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      </div>
                    )}
                  </>
                ) : uploading?.slotId === slotId ? (
                  <div className="w-full h-full bg-surface rounded-m3-md flex flex-col items-center justify-center gap-2 px-4">
                    {uploading.phase === 'processing' ? (
                      <span className="text-[11px] text-primary font-medium animate-pulse">{t.onboarding.resizing}</span>
                    ) : (
                      <PhotoUploadProgress
                        phase={uploading.phase === 'finalizing' ? 'finalizing' : 'uploading'}
                        progress={uploading.progress}
                      />
                    )}
                  </div>
                ) : (
                  <label className={`w-full h-full border-2 border-dashed border-outline rounded-m3-md bg-bg flex items-center justify-center text-primary ${uploading ? 'opacity-40' : 'cursor-pointer'}`}>
                    <Icon name="plus" size={22} />
                    <input
                      type="file"
                      accept="image/*"
                      disabled={!!uploading}
                      className="sr-only"
                      onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) setEditing({ file: f, slotId }) }}
                    />
                  </label>
                )}
              </div>
            )
          })}
        </div>

        {faceVerification === 'none' && (
          <button
            type="button"
            data-testid="verify-cta"
            onClick={() => { haptic.selection(); useVerifyStore.getState().start() }}
            className="w-full text-start bg-primary-container rounded-m3-lg p-3.5 flex items-center gap-3.5 transition-colors"
          >
            <span className="w-11 h-11 rounded-[15px] bg-bg flex-none flex items-center justify-center">
              <Icon name="verified" size={24} style={{ color: VERIFIED_COLOR }} />
            </span>
            <span className="flex-1 min-w-0">
              <span className="block text-[15px] font-semibold text-on-primary-container">{t.verified.ctaTitle}</span>
              <span className="block text-[12px] text-on-primary-container/70">{t.verified.ctaSub}</span>
            </span>
            <Icon name="chevron-right" size={18} className="rtl:-scale-x-100 text-primary flex-none" />
          </button>
        )}

        {faceVerification === 'review' && (
          <div data-testid="verify-review" className="w-full bg-surface rounded-m3-lg p-3.5 flex items-center gap-3.5">
            <span className="w-11 h-11 rounded-[15px] bg-bg text-txt2 flex-none flex items-center justify-center">
              <Icon name="clock" size={20} />
            </span>
            <span className="flex-1 min-w-0">
              <span className="block text-[15px] font-medium text-txt">{t.verified.reviewRowTitle}</span>
              <span className="block text-[12px] text-txt2">{t.verified.reviewRowSub}</span>
            </span>
          </div>
        )}

        {faceVerification === 'verified' && (
          <button
            type="button"
            data-testid="verify-own"
            onClick={() => { haptic.selection(); setVerifiedInfoOpen(true) }}
            className="w-full text-start bg-surface rounded-m3-lg p-3.5 flex items-center gap-3.5 transition-colors hover:bg-surface-high"
          >
            <span className="w-11 h-11 rounded-[15px] bg-bg flex-none flex items-center justify-center">
              <Icon name="verified" size={24} style={{ color: VERIFIED_COLOR }} />
            </span>
            <span className="flex-1 min-w-0">
              <span className="block text-[15px] font-medium text-txt">{t.verified.ownTitle}</span>
              <span className="block text-[12px] text-txt2">{t.verified.ownSub}</span>
            </span>
            <Icon name="chevron-right" size={18} className="rtl:-scale-x-100 text-txt2 flex-none" />
          </button>
        )}

        <PremiumCard />

        {referralEnabled && (
          <button
            type="button"
            onClick={() => { haptic.selection(); useReferralStore.getState().openSheet() }}
            className="w-full text-start bg-primary-container rounded-m3-lg p-3.5 flex items-center gap-3.5 transition-colors"
          >
            <span className="w-11 h-11 rounded-[15px] bg-bg text-primary flex-none flex items-center justify-center">
              <Icon name="gift" size={20} />
            </span>
            <span className="flex-1 min-w-0">
              <span className="block text-[15px] font-semibold text-on-primary-container">{likesReward ? t.referral.women.entryTitle : t.referral.entryTitle}</span>
              <span className="block text-[12px] text-on-primary-container/70">{likesReward ? t.referral.women.entrySub(likesReward.daysPerFriend) : t.referral.entrySub}</span>
            </span>
            <Icon name="chevron-right" size={18} className="rtl:-scale-x-100 text-primary flex-none" />
          </button>
        )}

        {/* Name */}
        <InfoCard>
          <FieldLabel>{t.profile.nameLabel}{faceVerification === 'verified' && <Icon name="verified" size={13} style={{ color: VERIFIED_COLOR }} />}</FieldLabel>
          <input
            value={name}
            onChange={(e) => {
              setName(e.target.value)
              setNameError(nameHasDigit(e.target.value) ? t.onboarding.nameNoDigits : '')
            }}
            onBlur={() => {
              if (!name.trim()) setNameError(t.myProfile.nameRequired)
              else if (nameHasDigit(name)) setNameError(t.onboarding.nameNoDigits)
              else if (isValidName(name)) { setNameError(''); saveText('name', { name: name.trim() }) }
              else setNameError(t.myProfile.nameRequired)
            }}
            className="w-full text-[18px] font-medium bg-transparent text-txt border-b border-outline focus:border-primary outline-none pb-1.5 transition-colors"
          />
          {nameError && (
            <p className="text-error text-sm mt-1">{nameError}</p>
          )}
        </InfoCard>

        {/* Age + Location */}
        <InfoCard>
          <div className="flex gap-4">
            <div className="flex-1">
              <FieldLabel>{t.profile.ageLabel}</FieldLabel>
              <input
                type="number"
                value={age}
                onChange={(e) => { setAge(e.target.value); if (e.target.value.trim()) setAgeError('') }}
                onBlur={() => {
                  if (!age.trim()) { setAgeError(t.myProfile.ageRequired); return }
                  const n = Number(age)
                  if (n >= 18 && n <= 99) { setAgeError(''); save({ age: n }) }
                  else setAgeError(t.onboarding.ageMin)
                }}
                className="w-full text-[18px] font-medium bg-transparent text-txt border-b border-outline focus:border-primary outline-none pb-1.5 transition-colors"
              />
              {ageError && (
                <p className="text-error text-sm mt-1">{ageError}</p>
              )}
            </div>
            <div className="flex-1">
              <FieldLabel>{t.profile.locationLabel}</FieldLabel>
              <input
                value={location}
                onChange={(e) => {
                  setLocation(e.target.value)
                  const err = cityError(e.target.value)
                  if (err === 'digits') setLocationError(t.onboarding.cityNoDigits)
                  else if (err === 'too_long') setLocationError(t.onboarding.cityTooLong)
                  else setLocationError('')
                }}
                onBlur={() => {
                  const err = cityError(location)
                  if (err === 'empty') { setLocationError(t.myProfile.locationRequired); return }
                  if (err === 'digits') { setLocationError(t.onboarding.cityNoDigits); return }
                  if (err === 'too_long') { setLocationError(t.onboarding.cityTooLong); return }
                  if (err === 'invalid') { setLocationError(t.onboarding.cityInvalid); return }
                  setLocationError('')
                  save({ location: location.trim() })
                }}
                placeholder={t.myProfile.locationPlaceholder}
                className="w-full text-[18px] font-medium bg-transparent text-txt placeholder:text-txt3 border-b border-outline focus:border-primary outline-none pb-1.5 transition-colors"
              />
              {locationError && (
                <p className="text-error text-sm mt-1">{locationError}</p>
              )}
            </div>
          </div>
        </InfoCard>

        {/* Gender + Looking for */}
        <InfoCard>
          <FieldLabel>{t.myProfile.genderLabel}</FieldLabel>
          <div className="flex gap-1.5">
            {/* «غیره» is no longer offered at signup; it shows only for a member who already has it. */}
            {([['woman', t.onboarding.genders[0]], ['man', t.onboarding.genders[1]], ['nonbinary', t.onboarding.genders[2]]] as const).filter(([val]) => val !== 'nonbinary' || gender === 'nonbinary').map(([val, label]) => {
              const selected = gender === val
              return (
                <button
                  key={val}
                  disabled
                  aria-pressed={selected}
                  className={`flex-1 rounded-m3-md py-2.5 text-[13px] font-semibold ${selected ? 'bg-primary text-white' : 'bg-bg text-txt border border-outline opacity-40'}`}
                >
                  {label}
                </button>
              )
            })}
          </div>
          <p className="text-txt2 text-xs mt-1.5">{t.myProfile.genderLocked}</p>
          {showLookingFor && (
            <>
              <FieldLabel className="mt-4">{t.myProfile.lookingForLabel}</FieldLabel>
              <div className="flex gap-1.5">
                {([['men', t.onboarding.prefOptions[0]], ['women', t.onboarding.prefOptions[1]], ['everyone', t.onboarding.prefOptions[2]]] as const).map(([val, label]) => {
                  const selected = lookingFor === val
                  return (
                    <button
                      key={val}
                      onClick={() => pickLookingFor(val)}
                      className={`flex-1 rounded-m3-md py-2.5 text-[13px] font-semibold transition-colors cursor-pointer ${selected ? 'bg-primary text-white' : 'bg-bg text-txt border border-outline'}`}
                    >
                      {label}
                    </button>
                  )
                })}
              </div>
            </>
          )}
        </InfoCard>

        {/* Interests */}
        <InfoCard>
          <FieldLabel>{t.myProfile.interestsLabel}</FieldLabel>
          <div className="flex flex-wrap gap-1.5 mt-2.5">
            {tags.map((tag) => (
              <span key={tag} className="bg-primary-container text-on-primary-container rounded-m3-sm px-2.5 py-[7px] text-[13px] font-medium flex items-center gap-1.5">
                {tag}
                <button
                  onClick={() => removeTag(tag)}
                  aria-label={t.aria.remove}
                  className="text-on-primary-container opacity-60 hover:opacity-100 leading-none flex"
                >
                  <Icon name="x" size={11} strokeWidth={2.5} />
                </button>
              </span>
            ))}
            {tagPicker && t.interests.filter((tag) => !tags.includes(tag)).map((tag) => (
              <button
                key={tag}
                onClick={() => addTag(tag)}
                className="border border-outline rounded-m3-sm px-2.5 py-[7px] text-[13px] text-txt2 transition-colors hover:bg-primary-container hover:text-on-primary-container hover:border-transparent"
              >
                {tag}
              </button>
            ))}
            <button
              onClick={() => {
                if (tagPicker) save({ interests: tags })
                setTagPicker((v) => !v)
              }}
              className="border border-dashed border-primary text-primary rounded-m3-sm px-2.5 py-[7px] text-[13px] font-medium"
            >
              {tagPicker ? t.myProfile.tagDone : t.profile.addInterest}
            </button>
          </div>
        </InfoCard>

        {/* About me */}
        <InfoCard>
          <FieldLabel>{t.profile.bioLabel}</FieldLabel>
          <textarea
            rows={4}
            maxLength={200}
            value={bio}
            onChange={(e) => { setBio(e.target.value); setBioError('') }}
            onBlur={() => saveText('bio', { bio: bio.trim() || null })}
            placeholder={t.profile.aboutPlaceholder}
            className="w-full resize-none outline-none bg-transparent text-[14px] text-txt placeholder:text-txt3 mt-1.5 leading-relaxed"
          />
          {bioError && (
            <p className="text-error text-sm mt-1" role="alert">{bioError}</p>
          )}
          <p className="text-end text-[11px] text-txt3 mt-1">{bio.length}/200</p>
        </InfoCard>

        {/* Icebreaker */}
        <div className="rounded-m3-lg p-4 bg-primary-container text-on-primary-container">
          <p className="text-[11px] font-bold uppercase tracking-wider text-on-primary-container">{t.profile.icebreakerLabel}</p>
          {/* Tappable prompt row → opens the picker bottom sheet */}
          <button
            type="button"
            onClick={() => { haptic.selection(); setPromptPicker(true) }}
            className="w-full flex items-center gap-3 mt-2.5 mb-2.5 text-start"
          >
            <span className="w-10 h-10 rounded-m3-sm bg-[color-mix(in_srgb,var(--onpc)_12%,transparent)] flex items-center justify-center flex-none">
              <Icon name={icebreakerFor(prompt).icon} size={20} />
            </span>
            <span className="flex-1 min-w-0 text-[15px] font-medium text-on-primary-container truncate">{prompt}</span>
            <span className="flex items-center gap-0.5 text-[13px] font-medium opacity-80 flex-none">
              {t.myProfile.change}
              <Icon name="chevron-right" size={16} className="rtl:-scale-x-100" />
            </span>
          </button>
          <textarea
            rows={3}
            maxLength={140}
            value={answer}
            onChange={(e) => { setAnswer(e.target.value); setAnswerError('') }}
            onBlur={() => saveText('icebreaker_answer', {
              // The server rejects non-catalog prompts, so a legacy one stays as stored.
              ...(icebreakerPromptIndex(prompt) !== null && { icebreaker_prompt: prompt }),
              icebreaker_answer: answer.trim() || null,
            })}
            placeholder={t.myProfile.answerPlaceholder}
            className="w-full resize-none outline-none bg-transparent text-[13px] text-on-primary-container placeholder:text-[color-mix(in_srgb,var(--onpc)_50%,transparent)] border-t border-[color-mix(in_srgb,var(--onpc)_20%,transparent)] pt-2.5 leading-relaxed"
          />
          {answerError && (
            <p className="text-error text-sm mt-1" role="alert">{answerError}</p>
          )}
          <p className="text-end text-[11px] text-on-primary-container opacity-50 mt-1">{answer.length}/140</p>
        </div>

        {/* Support */}
        <button
          type="button"
          onClick={onOpenSupport}
          className="w-full text-start bg-surface rounded-m3-lg p-3.5 flex items-center gap-3.5 transition-colors hover:bg-surface-high"
        >
          <span className="w-11 h-11 rounded-full bg-primary-container text-primary flex items-center justify-center flex-none">
            <Icon name="life-buoy" size={20} />
          </span>
          <span className="flex-1 min-w-0">
            <span className="block font-medium text-[15px] text-txt">{t.support.title}</span>
            <span className="block text-[12px] text-txt2">{t.myProfile.supportSub}</span>
          </span>
          <Icon name="chevron-right" size={18} className="rtl:-scale-x-100 text-txt2 flex-none" />
        </button>

      </div>

      <Sheet open={promptPicker} onClose={() => setPromptPicker(false)} title={t.myProfile.pickerTitle}>
        <div className="flex flex-col gap-2 pb-2">
          {ICEBREAKERS.map((ib) => {
            const active = ib.prompt === prompt
            return (
              <button
                key={ib.prompt}
                type="button"
                onClick={() => {
                  haptic.selection()
                  setPrompt(ib.prompt)
                  save({ icebreaker_prompt: ib.prompt })
                  setPromptPicker(false)
                }}
                className={`w-full flex items-center gap-3 rounded-m3-lg p-3 text-start transition-colors ${active ? 'bg-primary-container' : 'bg-surface hover:bg-surface-high'}`}
              >
                <span
                  className={`w-11 h-11 rounded-m3-sm flex items-center justify-center flex-none ${active ? 'bg-primary text-white' : 'bg-primary-container text-primary'}`}
                >
                  <Icon name={ib.icon} size={20} />
                </span>
                <span className="flex-1 min-w-0">
                  <span className={`block text-[15px] font-medium ${active ? 'text-on-primary-container' : 'text-txt'}`}>{ib.prompt}</span>
                  <span className={`block text-[12px] leading-snug ${active ? 'text-on-primary-container opacity-70' : 'text-txt2'}`}>{ib.hint}</span>
                </span>
                {active && (
                  <span className="w-6 h-6 rounded-full bg-primary text-white flex items-center justify-center flex-none">
                    <Icon name="check" size={15} />
                  </span>
                )}
              </button>
            )
          })}
        </div>
      </Sheet>

      <VerifiedInfoSheet own open={verifiedInfoOpen} onClose={() => setVerifiedInfoOpen(false)} />

      {settingsOpen && (
        <SettingsSheet
          isActive={profile.is_active}
          onPauseChange={handlePauseChange}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {editing && (
        <PhotoEditor
          file={editing.file}
          onCancel={() => setEditing(null)}
          onConfirm={async (edited) => {
            const { slotId, replaceId } = editing
            setEditing(null)
            await runPhotoUpload(edited, slotId, replaceId)
          }}
        />
      )}

      {/* Hidden picker for the "change photo" action; the target photo lives in
          replaceTargetRef so the edit routes through PhotoEditor as a replace. */}
      <input
        ref={changeInputRef}
        type="file"
        accept="image/*"
        className="sr-only"
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          const target = replaceTargetRef.current
          replaceTargetRef.current = null
          if (f && target) setEditing({ file: f, slotId: target.slotId, replaceId: target.id })
        }}
      />

      <Sheet open={!!sheetPhoto} onClose={() => setSheetPhoto(null)} title={t.myProfile.photoSheetTitle}>
        {sheetPhoto && (
          <div className="flex flex-col gap-2 pb-2">
            <button
              type="button"
              onClick={() => {
                haptic.selection()
                replaceTargetRef.current = { id: sheetPhoto.id, slotId: sheetPhoto.slotId }
                setSheetPhoto(null)
                changeInputRef.current?.click()
              }}
              className="w-full flex items-center gap-3 rounded-m3-lg p-3.5 text-start bg-surface hover:bg-surface-high transition-colors"
            >
              <span className="w-10 h-10 rounded-m3-sm bg-primary-container text-primary flex items-center justify-center flex-none">
                <Icon name="image" size={20} />
              </span>
              <span className="text-[15px] font-medium text-txt">{t.myProfile.changePhoto}</span>
            </button>

            {!sheetPhoto.isPrimary && (
              <button
                type="button"
                onClick={() => {
                  haptic.selection()
                  const id = sheetPhoto.id
                  setSheetPhoto(null)
                  setPrimaryPhoto(id)
                }}
                className="w-full flex items-center gap-3 rounded-m3-lg p-3.5 text-start bg-surface hover:bg-surface-high transition-colors"
              >
                <span className="w-10 h-10 rounded-m3-sm bg-primary-container text-primary flex items-center justify-center flex-none">
                  <Icon name="star" size={20} />
                </span>
                <span className="text-[15px] font-medium text-txt">{t.myProfile.setPrimary}</span>
              </button>
            )}

            <button
              type="button"
              disabled={photos.length <= 1}
              onClick={() => {
                haptic.selection()
                const id = sheetPhoto.id
                setSheetPhoto(null)
                handlePhotoDelete(id)
              }}
              className="w-full flex items-center gap-3 rounded-m3-lg p-3.5 text-start bg-surface hover:bg-surface-high transition-colors disabled:opacity-40 disabled:hover:bg-surface"
            >
              <span className="w-10 h-10 rounded-m3-sm bg-error-container text-error flex items-center justify-center flex-none">
                <Icon name="trash" size={20} />
              </span>
              <span className="text-[15px] font-medium text-error">{t.myProfile.deletePhotoAction}</span>
            </button>

            {photos.length <= 1 && (
              <p className="text-[12px] text-txt2 px-1 pt-0.5">{t.myProfile.lastPhotoHint}</p>
            )}
          </div>
        )}
      </Sheet>
    </div>
  )
}
