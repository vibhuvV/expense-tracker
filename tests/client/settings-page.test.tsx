import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'

import { SettingsPage } from '../../src/components/settings-page'
import type {
  ProfileDto,
  UpdateProfileInput,
} from '../../src/features/auth/server/functions'

afterEach(cleanup)

function renderSettings(profile?: Partial<ProfileDto>) {
  const saved: ProfileDto = {
    id: 'u1',
    name: 'Ada Lovelace',
    email: 'ada@example.com',
    timeZone: 'Asia/Kolkata',
    // The profile contract gained a display format (concurrent 4.6 work);
    // these tests do not exercise it, so a valid fixed value suffices.
    dateFormat: 'YYYY-MM-DD',
    ...profile,
  }
  const onSave = vi
    .fn<(input: UpdateProfileInput) => Promise<ProfileDto>>()
    .mockResolvedValue(saved)
  render(<SettingsPage profile={saved} onSave={onSave} />)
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

test('changing the date format saves only it and previews live', async () => {
  const { onSave } = renderSettings({ dateFormat: 'DD_MMM_YYYY' })

  const select = page.getByRole('combobox', { name: 'Date format' })
  await expect.element(select).toHaveValue('DD_MMM_YYYY')
  // Live preview of the CURRENT style on the fixed sample day.
  await expect.element(page.getByText('Preview: 11 Dec 2026')).toBeVisible()

  await select.selectOptions('MM/DD/YYYY')
  await expect.element(page.getByText('Preview: 12/11/2026')).toBeVisible()

  await page.getByRole('button', { name: 'Save profile' }).click()
  await expect.element(page.getByText('Profile saved.').first()).toBeVisible()
  expect(onSave).toHaveBeenCalledTimes(1)
  expect(onSave).toHaveBeenCalledWith({ dateFormat: 'MM/DD/YYYY' })
})
