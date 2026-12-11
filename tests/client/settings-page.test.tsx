import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'

import { SettingsPage } from '../../src/components/settings-page'
import type {
  ProfileDto,
  UpdateProfileInput,
} from '../../src/features/auth/server/functions'

afterEach(cleanup)

function renderSettings(
  profile = {
    name: 'Ada Lovelace',
    email: 'ada@example.com',
    timeZone: 'Asia/Kolkata',
  },
) {
  const onSave = vi
    .fn<(input: UpdateProfileInput) => Promise<ProfileDto>>()
    .mockResolvedValue({ id: 'u1', ...profile })
  render(<SettingsPage profile={profile} onSave={onSave} />)
  return { onSave }
}

test('saving sends only the changed fields and refreshes nothing else', async () => {
  const { onSave } = renderSettings()

  const name = page.getByRole('textbox', { name: 'Name' })
  await name.fill('Ada King')
  await page.getByRole('button', { name: 'Save profile' }).click()

  await expect.element(page.getByText('Profile saved.').first()).toBeVisible()
  expect(onSave).toHaveBeenCalledTimes(1)
  expect(onSave).toHaveBeenCalledWith({ name: 'Ada King' })
})

test('a no-op save sends nothing', async () => {
  const { onSave } = renderSettings()

  const name = page.getByRole('textbox', { name: 'Name' })
  await name.fill('Ada Lovelace')
  await page.getByRole('button', { name: 'Save profile' }).click()

  expect(onSave).not.toHaveBeenCalled()
})

test('name validation mirrors the 1–80 contract', async () => {
  renderSettings()

  const name = page.getByRole('textbox', { name: 'Name' })
  await name.fill('')
  await page.getByRole('button', { name: 'Save profile' }).click()

  await expect.element(page.getByText('Enter a name.')).toBeVisible()
})

test('the time zone select keeps the current value selectable and offers groups', async () => {
  renderSettings({
    name: 'Ada Lovelace',
    email: 'ada@example.com',
    // A valid IANA alias this runtime's supportedValuesOf list may omit.
    timeZone: 'Asia/Calcutta',
  })

  const select = page.getByRole('combobox', { name: 'Time zone' })
  await expect.element(select).toHaveValue('Asia/Calcutta')
  // The IANA areas arrive as labelled groups.
  const groups = [
    ...(select.element() as HTMLSelectElement).querySelectorAll('optgroup'),
  ].map((group) => group.label)
  expect(groups.length).toBeGreaterThan(3)
  expect(groups).toContain('Asia')
})
