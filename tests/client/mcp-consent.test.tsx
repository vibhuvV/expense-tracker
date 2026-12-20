import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'

import {
  ConsentDecision,
  ConsentErrorState,
} from '../../src/features/mcp/components/consent-page'
import type { ConsentRequest } from '../../src/features/mcp/server/functions'
import { CREATE_SCOPE } from '../../src/features/mcp/components/scope-copy'

afterEach(cleanup)

function baseRequest(overrides?: Partial<ConsentRequest>): ConsentRequest {
  return {
    clientId: 'https://chatgpt.com/.well-known/oauth-client-metadata',
    clientName: 'ChatGPT',
    clientUri: 'https://chatgpt.com',
    tosUri: null,
    policyUri: null,
    clientIdIsHttpsUrl: true,
    redirectUri: 'https://chatgpt.com/connector_platform_oauth/callback',
    scopes: [CREATE_SCOPE, 'transactions:read'],
    ...overrides,
  }
}

function decision(request: ConsentRequest) {
  const onAllow = vi.fn<() => Promise<void>>(() => Promise.resolve())
  const onDeny = vi.fn<() => Promise<void>>(() => Promise.resolve())
  render(
    <ConsentDecision
      request={request}
      account={{ name: 'Ada Lovelace', email: 'ada@example.com' }}
      onAllow={onAllow}
      onDeny={onDeny}
    />,
  )
  return { onAllow, onDeny }
}

test('each requested scope renders its own plain-language description', async () => {
  decision(baseRequest())

  await expect
    .element(
      page.getByText(
        'Add expense and income transactions to your account (one entry per message).',
      ),
    )
    .toBeVisible()
  await expect
    .element(
      page.getByText(
        'Read your saved transactions and dashboard summaries — amounts, categories, dates, notes and tags — when you ask for them.',
      ),
    )
    .toBeVisible()
  // The category-matching rule travels with the write scope.
  await expect
    .element(
      page.getByText(
        'Entries must name one of your exact, active categories; nothing is saved when the category is unclear.',
      ),
    )
    .toBeVisible()
})

test('card discovery and payment corrections have distinct consent copy', async () => {
  decision(baseRequest({ scopes: ['cards:read', 'transactions:edit'] }))
  await expect
    .element(page.getByText('Read payment accounts', { exact: true }))
    .toBeVisible()
  await expect
    .element(page.getByText('Correct transaction payments', { exact: true }))
    .toBeVisible()
})

test('an unknown scope is shown raw, never skipped', async () => {
  decision(baseRequest({ scopes: ['transactions:export'] }))

  await expect
    .element(page.getByText('Requested access: transactions:export').first())
    .toBeVisible()
})

test('the client is presented as client-supplied text with the redirect and CIMD hosts', async () => {
  decision(baseRequest())

  await expect
    .element(page.getByText('The application says it is').first())
    .toBeVisible()
  await expect
    .element(page.getByText(/ChatGPT \(https:\/\/chatgpt\.com\)/).first())
    .toBeVisible()
  await expect.element(page.getByText('chatgpt.com').first()).toBeVisible()
  await expect.element(page.getByText('Client ID host').first()).toBeVisible()
  // The response target appears at least twice (redirect + CIMD host); the
  // client's own name must never read as verified.
  await expect
    .element(
      page
        .getByText(/This application is not verified by Expense Tracker/)
        .first(),
    )
    .toBeVisible()
  expect(document.querySelector('img')).toBeNull()
})

test('Allow records the choice', async () => {
  const { onAllow } = decision(baseRequest())

  await page.getByRole('button', { name: 'Allow' }).click()
  expect(onAllow).toHaveBeenCalledTimes(1)
})

test('Deny is destructive, calls the handler and says nothing was shared', async () => {
  const { onDeny } = decision(baseRequest())

  const deny = page.getByRole('button', { name: 'Deny' })
  await deny.click()
  expect(onDeny).toHaveBeenCalledTimes(1)
  await expect
    .element(page.getByText('Access denied — nothing was shared.'))
    .toBeVisible()
})

test('the error state never offers a consent form', () => {
  render(<ConsentErrorState />)

  expect(document.querySelector('button')).toBeNull()
  expect(document.querySelector('form')).toBeNull()
})
