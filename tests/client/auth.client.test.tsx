import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { LoginForm } from '../../src/features/auth/components/login-form'

afterEach(cleanup)

test('the login form has visibly labelled inputs and a submit button', () => {
  render(<LoginForm onSignedIn={vi.fn()} />)

  expect(screen.getByLabelText('Email')).toBeTruthy()
  expect(screen.getByLabelText('Password')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy()
})

test('a bad email shows a validation message and the form never submits', async () => {
  const onSignedIn = vi.fn()
  const user = userEvent.setup()
  render(<LoginForm onSignedIn={onSignedIn} />)

  await user.type(screen.getByLabelText('Email'), 'not-an-email')
  await user.type(screen.getByLabelText('Password'), 'long-enough-password')
  // Leaving the email field runs its blur validation — no submit involved.
  await user.tab()

  expect(await screen.findByText('Enter a valid email address.')).toBeTruthy()

  await user.click(screen.getByRole('button', { name: 'Sign in' }))
  expect(onSignedIn).not.toHaveBeenCalled()
})

/**
 * Regression lock for the double-click report: the submit button used to be
 * disabled whenever `canSubmit` was false (e.g. while a blur validation was
 * in flight, or right after one failed), so a real user's click was silently
 * swallowed and had to be repeated. The button may only be disabled while
 * the form is actually submitting — validation feedback must never make it
 * unclickable.
 */
test('the submit button stays clickable while a field shows a validation error', async () => {
  const user = userEvent.setup()
  render(<LoginForm onSignedIn={vi.fn()} />)

  await user.type(screen.getByLabelText('Email'), 'not-an-email')
  await user.tab() // blur → the error message appears

  expect(await screen.findByText('Enter a valid email address.')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled()
})
