import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { autoLookingFor } from '../src/utils/autoLookingFor'

import { api } from '../src/api.js'
import { Onboarding } from '../src/screens/Onboarding'
import { useLocaleStore } from '../src/i18n'
import { t } from '../src/i18n'

const clickContinue = () => fireEvent.click(screen.getByRole('button', { name: t.onboarding.continue }))

async function goToGenderStep() {
  fireEvent.change(screen.getByPlaceholderText(t.onboarding.namePlaceholder), { target: { value: 'Ali' } })
  clickContinue()
  await screen.findByPlaceholderText(t.onboarding.cityPlaceholder)
  fireEvent.change(screen.getByPlaceholderText(t.onboarding.cityPlaceholder), { target: { value: 'Shiraz' } })
  clickContinue()
  fireEvent.change(screen.getByPlaceholderText('25'), { target: { value: '25' } })
  clickContinue()
}

describe('autoLookingFor', () => {
  it('fixes the answer for Persian men and women only', () => {
    expect(autoLookingFor('fa', 'man')).toBe('women')
    expect(autoLookingFor('fa', 'woman')).toBe('men')
    expect(autoLookingFor('fa', 'nonbinary')).toBeNull()
    expect(autoLookingFor('en', 'man')).toBeNull()
    expect(autoLookingFor('ar', 'woman')).toBeNull()
  })
})

describe('Onboarding "interested in" step by language', () => {
  const initial = useLocaleStore.getState().locale
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(api.profile.checkText).mockResolvedValue({ ok: true })
  })
  afterEach(() => useLocaleStore.setState({ locale: initial }))

  it('Persian + non-binary is still asked', async () => {
    useLocaleStore.setState({ locale: 'fa' })
    render(<Onboarding onComplete={vi.fn()} />)
    await goToGenderStep()
    fireEvent.click(screen.getByText(t.onboarding.genders[2]))
    clickContinue()
    fireEvent.click(screen.getByRole('button', { name: t.onboarding.genderConfirmYes }))
    await waitFor(() => expect(screen.getByText(t.onboarding.prefOptions[2])).toBeTruthy())
  })

  it('English is still asked', async () => {
    useLocaleStore.setState({ locale: 'en' })
    render(<Onboarding onComplete={vi.fn()} />)
    await goToGenderStep()
    fireEvent.click(screen.getByText(t.onboarding.genders[1]))
    clickContinue()
    fireEvent.click(screen.getByRole('button', { name: t.onboarding.genderConfirmYes }))
    await waitFor(() => expect(screen.getByText(t.onboarding.prefOptions[2])).toBeTruthy())
  })
})
