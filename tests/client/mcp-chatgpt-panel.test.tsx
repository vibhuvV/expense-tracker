import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'

import {
  ChatGptPanel,
  type ChatGptPanelStatus,
} from '../../src/features/mcp/components/chatgpt-panel'

// The browser-mode tests run without the app stylesheet: keep dialogs
// statically positioned so growing content never shifts under the pointer
// (the same approximation the other dialog tests use).
document.head.insertAdjacentHTML(
  'beforeend',
  '<style>dialog[open] { position: static !important; margin: 0 !important; }</style>',
)

afterEach(cleanup)

const CONNECTED: ChatGptPanelStatus = {
  writesEnabled: true,
  consents: [
    {
      id: 'consent-1',
      clientId: 'https://chatgpt.com/.well-known/oauth-client-metadata',
      scopes: ['transactions:create', 'transactions:read'],
      createdAt: '2026-12-10T09:30:00.000Z',
    },
  ],
}

function renderPanel(
  status: ChatGptPanelStatus,
  onDisconnect = vi.fn<(id: string) => Promise<void>>(() => Promise.resolve()),
) {
  render(
    <ChatGptPanel
      status={status}
      dateFormat="DD_MMM_YYYY"
      onDisconnect={onDisconnect}
    />,
  )
  return { onDisconnect }
}

test('not connected: shows the endpoint URL and the connect recipe', async () => {
  renderPanel({ writesEnabled: false, consents: [] })

  await expect.element(page.getByText('Not connected').first()).toBeVisible()
  await expect.element(page.getByText(/\/mcp$/).first()).toBeVisible()
  await expect
    .element(page.getByText(/Plugins → Add custom MCP server/).first())
    .toBeVisible()
  await page.getByRole('button', { name: 'Copy endpoint URL' }).click()
  // Clipboard permissions vary in the test browser; both outcomes are fine,
  // the URL itself stays selectable either way.
  await expect
    .element(page.getByText(/^(Copied\.|Copy failed)/).first())
    .toBeVisible()
})

test('connected: shows permission labels, the connected day and Disconnect', async () => {
  renderPanel(CONNECTED)

  await expect.element(page.getByText('Connected').first()).toBeVisible()
  await expect.element(page.getByText('Add transactions').first()).toBeVisible()
  await expect
    .element(page.getByText('Read transactions and summaries').first())
    .toBeVisible()
  await expect.element(page.getByText('Connected 10 Dec 2026')).toBeVisible()
  await expect
    .element(page.getByRole('button', { name: 'Disconnect' }).first())
    .toBeVisible()
})

test('writes disabled: the temporary-off notice is clearly worded', async () => {
  renderPanel({ ...CONNECTED, writesEnabled: false })

  await expect
    .element(page.getByText('Connected — saving off').first())
    .toBeVisible()
  await expect
    .element(page.getByText(/Saving from ChatGPT is temporarily off\./))
    .toBeVisible()
})

test('disconnect asks for confirmation, then revokes that consent', async () => {
  const { onDisconnect } = renderPanel(CONNECTED)

  await page.getByRole('button', { name: 'Disconnect' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Disconnect ChatGPT' })
  await expect.element(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  expect(onDisconnect).not.toHaveBeenCalled()

  await page.getByRole('button', { name: 'Disconnect' }).first().click()
  await expect
    .element(page.getByRole('dialog', { name: 'Disconnect ChatGPT' }))
    .toBeVisible()
  // The destructive confirm reuses the visible label, not an icon action.
  await page
    .getByRole('dialog', { name: 'Disconnect ChatGPT' })
    .getByRole('button', { name: 'Disconnect' })
    .click()
  expect(onDisconnect).toHaveBeenCalledTimes(1)
  expect(onDisconnect).toHaveBeenCalledWith('consent-1')
})

test('the FAQ covers the key entries, including reading data in chat', async () => {
  renderPanel({ writesEnabled: false, consents: [] })

  await expect
    .element(page.getByText('Who can connect ChatGPT?'))
    .not.toBeVisible()
  await page.getByText('Frequently asked questions').click()
  for (const question of [
    'Who can connect ChatGPT?',
    'How do I add this to ChatGPT?',
    'How do I use it in chat?',
    'What data is shared in chat?',
    'How do I revoke access?',
  ]) {
    await expect
      .element(page.getByText(question, { exact: true }).first())
      .toBeVisible()
  }

  await page
    .getByText('What data is shared in chat?', { exact: true })
    .first()
    .click()
  await expect
    .element(page.getByText(/including notes and tags/).first())
    .toBeVisible()
  await expect
    .element(page.getByText(/How much did I spend last week\?/).first())
    .toBeVisible()

  await page
    .getByText('How do I use it in chat?', { exact: true })
    .first()
    .click()
  await expect
    .element(page.getByText(/Add ₹450 for groceries yesterday/).first())
    .toBeVisible()
})

test('keeps unfamiliar permissions visible', async () => {
  renderPanel({
    ...CONNECTED,
    consents: CONNECTED.consents.map((consent) => ({
      ...consent,
      scopes: ['other:read'],
    })),
  })
  await expect.element(page.getByText('other:read')).toBeVisible()
})
