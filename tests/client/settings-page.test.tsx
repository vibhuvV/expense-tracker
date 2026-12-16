import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'

import { SettingsPage } from '../../src/components/settings-page'
import type {
  ProfileDto,
  UpdateProfileInput,
} from '../../src/features/auth/server/functions'

// The browser-mode tests run without the app stylesheet: keep dialogs
// statically positioned so growing content never shifts under the pointer
// (the same approximation the other dialog tests use).
document.head.insertAdjacentHTML(
  'beforeend',
  '<style>dialog[open] { position: static !important; margin: 0 !important; }</style>',
)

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

/*
 * AC17.3 — change password and sign out everywhere. The page stays
 * presentational: the handlers are props the route wires to Better Auth's
 * client, so these tests drive the UI against plain vi.fn() handlers.
 */
function renderSettingsWithSecurity(handlers: {
  onChangePassword: (input: {
    currentPassword: string
    newPassword: string
  }) => Promise<void>
  onSignOutEverywhere: () => Promise<void | string>
}) {
  const profile: ProfileDto = {
    id: 'u1',
    name: 'Ada Lovelace',
    email: 'ada@example.com',
    timeZone: 'Asia/Kolkata',
    dateFormat: 'YYYY-MM-DD',
  }
  const onSave = vi.fn<(input: UpdateProfileInput) => Promise<ProfileDto>>(() =>
    Promise.resolve(profile),
  )
  render(
    <SettingsPage
      profile={profile}
      onSave={onSave}
      integrationsSlot={<p>Connected apps</p>}
      onChangePassword={handlers.onChangePassword}
      onSignOutEverywhere={handlers.onSignOutEverywhere}
    />,
  )
}

test('tabs show one section at a time and preserve the profile draft', async () => {
  renderSettingsWithSecurity({
    onChangePassword: () => Promise.resolve(),
    onSignOutEverywhere: () => Promise.resolve(),
  })

  const name = page.getByRole('textbox', { name: 'Name' })
  await name.fill('Ada King')
  const general = page.getByRole('tab', { name: 'General' })
  await general.click()
  await userEvent.keyboard('{ArrowLeft}')
  await expect
    .element(page.getByRole('tab', { name: 'Integrations' }))
    .toHaveFocus()
  await expect.element(page.getByText('Connected apps')).toBeVisible()
  await expect
    .element(page.getByText('Profile & preferences'))
    .not.toBeVisible()
  await expect.element(page.getByText('Change password')).not.toBeVisible()
  await userEvent.keyboard('{Home}')
  await expect.element(general).toHaveAttribute('aria-selected', 'true')
  await expect.element(name).toHaveValue('Ada King')
})

test('a successful password change sends current + new and confirms', async () => {
  const onChangePassword = vi.fn<() => Promise<void>>(() => Promise.resolve())
  renderSettingsWithSecurity({
    onChangePassword,
    onSignOutEverywhere: () => Promise.resolve(),
  })

  await page.getByRole('tab', { name: 'Security' }).click()
  await page.getByLabelText('Current password').fill('old-pass-123')
  await page.getByLabelText('New password').fill('new-pass-456')
  await page.getByLabelText('Confirm new password').fill('new-pass-456')
  await page.getByRole('button', { name: 'Update password' }).click()

  await expect
    .element(page.getByText('Password changed.').first())
    .toBeVisible()
  expect(onChangePassword).toHaveBeenCalledTimes(1)
  // Exactly the two secrets Better Auth needs — never the confirmation.
  expect(onChangePassword).toHaveBeenCalledWith({
    currentPassword: 'old-pass-123',
    newPassword: 'new-pass-456',
  })
  // Success clears the form: no secrets linger in the DOM.
  await expect.element(page.getByLabelText('Current password')).toHaveValue('')
  await expect.element(page.getByLabelText('New password')).toHaveValue('')
})

test('a rejected change (wrong current password) shows the friendly error and keeps the values', async () => {
  const onChangePassword = vi.fn<() => Promise<void>>(() =>
    Promise.reject(
      new Error('That current password does not match — try again.'),
    ),
  )
  renderSettingsWithSecurity({
    onChangePassword,
    onSignOutEverywhere: () => Promise.resolve(),
  })

  await page.getByRole('tab', { name: 'Security' }).click()
  await page.getByLabelText('Current password').fill('wrong-pass')
  await page.getByLabelText('New password').fill('new-pass-456')
  await page.getByLabelText('Confirm new password').fill('new-pass-456')
  await page.getByRole('button', { name: 'Update password' }).click()

  const alert = page
    .getByRole('alert')
    .filter({ hasText: 'That current password does not match' })
  await expect.element(alert).toBeVisible()
  await expect
    .element(page.getByLabelText('New password'))
    .toHaveValue('new-pass-456')
  expect(page.getByText('Password changed.').elements().length).toBe(0)
})

test('the change-password form validates shape before sending anything', async () => {
  const onChangePassword = vi.fn<() => Promise<void>>(() => Promise.resolve())
  renderSettingsWithSecurity({
    onChangePassword,
    onSignOutEverywhere: () => Promise.resolve(),
  })

  await page.getByRole('tab', { name: 'Security' }).click()
  await page.getByLabelText('Current password').fill('old-pass-123')
  await page.getByLabelText('New password').fill('short')
  await page.getByLabelText('Confirm new password').fill('short')
  await page.getByRole('button', { name: 'Update password' }).click()

  await expect
    .element(page.getByText('Use at least 8 characters.').first())
    .toBeVisible()
  expect(onChangePassword).not.toHaveBeenCalled()

  await page.getByLabelText('New password').fill('long-enough-pass')
  await page.getByLabelText('Confirm new password').fill('different-pass')
  await page.getByRole('button', { name: 'Update password' }).click()

  await expect
    .element(page.getByText('The two passwords do not match.'))
    .toBeVisible()
  expect(onChangePassword).not.toHaveBeenCalled()
})

test('sign out everywhere asks for confirmation, then calls the handler', async () => {
  const onSignOutEverywhere = vi.fn<() => Promise<void>>(() =>
    Promise.resolve(),
  )
  renderSettingsWithSecurity({
    onChangePassword: () => Promise.resolve(),
    onSignOutEverywhere,
  })

  await page.getByRole('tab', { name: 'Security' }).click()
  // Cancel first: nothing is sent.
  await page
    .getByRole('button', { name: 'Sign out everywhere' })
    .first()
    .click()
  const dialog = page.getByRole('dialog', { name: 'Sign out everywhere' })
  await expect.element(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  expect(onSignOutEverywhere).not.toHaveBeenCalled()

  // Confirm: the handler fires (the route then redirects to /login).
  await page
    .getByRole('button', { name: 'Sign out everywhere' })
    .first()
    .click()
  await expect
    .element(page.getByRole('dialog', { name: 'Sign out everywhere' }))
    .toBeVisible()
  await page
    .getByRole('dialog', { name: 'Sign out everywhere' })
    .getByRole('button', { name: 'Sign out everywhere' })
    .click()
  expect(onSignOutEverywhere).toHaveBeenCalledTimes(1)
})
