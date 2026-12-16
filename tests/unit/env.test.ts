/**
 * Tests for src/lib/env.ts (plan task 0.5 "Tests required": valid, missing,
 * malformed). env.ts validates at MODULE LOAD, so every case re-imports it
 * with `vi.resetModules` after manipulating `process.env`. Node's built-in
 * `.env` loader is stubbed out: the tests must exercise the real environment
 * values, not whatever the developer's .env happens to contain.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Env } from '../../src/lib/env'

const ENV_KEYS = [
  'DATABASE_URL',
  'TEST_DATABASE_URL',
  'APP_ORIGIN',
  'BETTER_AUTH_SECRET',
  'BETTER_AUTH_URL',
  'SIGNUPS_ENABLED',
  'EMAIL_PROVIDER',
  'RESEND_API_KEY',
  'RESEND_FROM',
  'VERCEL_PROJECT_PRODUCTION_URL',
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'CRON_SECRET',
] as const

const savedEnv = new Map<string, string | undefined>()

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv.set(key, process.env[key])
  for (const key of ENV_KEYS) delete process.env[key]
  // Keep the repo's .env out of the test: parse only what we set here.
  vi.spyOn(process, 'loadEnvFile').mockImplementation(() => {})
  vi.resetModules()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

async function importEnv(): Promise<Env> {
  return (await import('../../src/lib/env')).env
}

describe('env validation', () => {
  it('accepts a valid .env-shaped environment', async () => {
    process.env.DATABASE_URL =
      'postgres://postgres:postgres@localhost:5432/expense_tracker'
    // Required since task 1.2 (Phase 1): auth refuses to start without it.
    process.env.BETTER_AUTH_SECRET = 'a'.repeat(32)
    process.env.APP_ORIGIN = 'https://app.example.com'
    process.env.SIGNUPS_ENABLED = 'false'
    process.env.EMAIL_PROVIDER = 'file'

    const env = await importEnv()
    expect(env.databaseUrl).toBe(
      'postgres://postgres:postgres@localhost:5432/expense_tracker',
    )
    expect(env.betterAuthSecret).toBe('a'.repeat(32))
    // BETTER_AUTH_URL unset falls back to APP_ORIGIN (task 1.2).
    expect(env.betterAuthUrl).toBe('https://app.example.com')
    // MAIL_OUTBOX_FILE unset falls back to the .mail-outbox.jsonl default.
    expect(env.mailOutboxFile).toBe('.mail-outbox.jsonl')
    expect(env.appOrigin).toBe('https://app.example.com')
    expect(env.signupsEnabled).toBe(false)
    expect(env.emailProvider).toBe('file')
    // Defaults hold for unset optionals.
    expect(env.cronSecret).toBeUndefined()
  })

  it('rejects a missing BETTER_AUTH_SECRET, naming the variable', async () => {
    process.env.DATABASE_URL =
      'postgres://postgres:postgres@localhost:5432/expense_tracker'
    await expect(importEnv()).rejects.toThrow(/BETTER_AUTH_SECRET/)
  })

  it('rejects a short BETTER_AUTH_SECRET', async () => {
    process.env.DATABASE_URL =
      'postgres://postgres:postgres@localhost:5432/expense_tracker'
    process.env.BETTER_AUTH_SECRET = 'too-short'
    await expect(importEnv()).rejects.toThrow(/BETTER_AUTH_SECRET/)
  })

  it('rejects a missing DATABASE_URL, naming the variable', async () => {
    await expect(importEnv()).rejects.toThrow(/DATABASE_URL/)
  })

  it('treats an empty-string variable as missing', async () => {
    process.env.DATABASE_URL = '   '
    await expect(importEnv()).rejects.toThrow(/DATABASE_URL/)
  })

  it.each(['mysql://user:pass@localhost:3306/db', 'not a url at all'])(
    'rejects a malformed DATABASE_URL (%s)',
    async (value) => {
      process.env.DATABASE_URL = value
      await expect(importEnv()).rejects.toThrow(/postgres/)
    },
  )

  it('uses the Vercel production domain when APP_ORIGIN is unset', async () => {
    process.env.DATABASE_URL = 'postgres://localhost/expense_tracker'
    process.env.BETTER_AUTH_SECRET = 'a'.repeat(32)
    process.env.VERCEL_PROJECT_PRODUCTION_URL = 'expense-tracker.vercel.app'

    const env = await importEnv()
    expect(env.appOrigin).toBe('https://expense-tracker.vercel.app')
    expect(env.betterAuthUrl).toBe(env.appOrigin)
  })

  it('requires Resend credentials only when Resend is selected', async () => {
    process.env.DATABASE_URL = 'postgres://localhost/expense_tracker'
    process.env.BETTER_AUTH_SECRET = 'a'.repeat(32)
    process.env.EMAIL_PROVIDER = 'resend'

    await expect(importEnv()).rejects.toThrow(
      /RESEND_API_KEY[\s\S]*RESEND_FROM/,
    )
  })

  describe('CRON_SECRET (optional, but min 32 chars when set)', () => {
    beforeEach(() => {
      // The two required variables every case below needs.
      process.env.DATABASE_URL =
        'postgres://postgres:postgres@localhost:5432/expense_tracker'
      process.env.BETTER_AUTH_SECRET = 'a'.repeat(32)
    })

    it('accepts a 32-character secret', async () => {
      process.env.CRON_SECRET = 'c'.repeat(32)
      const env = await importEnv()
      expect(env.cronSecret).toBe('c'.repeat(32))
    })

    it('rejects a 31-character secret, naming the variable and the rule', async () => {
      process.env.CRON_SECRET = 'c'.repeat(31)
      await expect(importEnv()).rejects.toThrow(/CRON_SECRET/)
      await expect(importEnv()).rejects.toThrow(/at least 32 characters/)
    })

    it('still treats an empty string as unset (route disabled)', async () => {
      process.env.CRON_SECRET = ''
      const env = await importEnv()
      expect(env.cronSecret).toBeUndefined()
    })
  })
})
