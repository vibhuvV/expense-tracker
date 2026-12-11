/**
 * Auth-profile Zod contracts (ADR-0010) — client-safe input/output shapes
 * for the Settings page's profile form (task 4.6). The schemas live under
 * server/ (not a feature-root schema.ts) because Better Auth owns this
 * feature's data model; server/functions.ts re-exports the inferred types
 * for the UI, which may import functions.ts only (Architecture §3).
 *
 * Money/dates rules do not apply here; the one server-side canonical check
 * is the time zone membership (see isSupportedTimeZone for the IANA-alias
 * caveat that the literal supportedValuesOf list alone would break).
 */
import { z } from 'zod'

import { DATE_FORMATS } from '../contracts'

/**
 * The runtime's canonical zone list (server-side; the browser list can
 * differ between ICU builds, so membership is only ever judged HERE).
 */
const SUPPORTED_TIME_ZONES = new Set(Intl.supportedValuesOf('timeZone'))

/**
 * True when the ICU runtime itself accepts `zone`. V8's supportedValuesOf
 * list omits valid IANA ALIASES — notably the app's own default
 * 'Asia/Kolkata' (listed only as 'Asia/Calcutta') — while every formatter,
 * and Temporal's todayIn(), accepts the alias. A literal membership check
 * alone would reject the seeded default, so membership OR runtime validity
 * is the contract: garbage like 'Mars/Olympus_Mons' fails both.
 */
export function isSupportedTimeZone(zone: string): boolean {
  if (SUPPORTED_TIME_ZONES.has(zone)) return true
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone })
    return true
  } catch {
    return false
  }
}

const noNullByte = /^[^\0]*$/u

const name = z
  .string()
  .trim()
  .min(1, 'Enter a name.')
  .max(80, 'Use 80 characters or fewer.')
  .regex(noNullByte, 'Enter a valid name.')

const timeZone = z
  .string()
  .trim()
  .refine(isSupportedTimeZone, 'Choose a supported time zone.')

/** The date display format: a member of the shared DATE_FORMATS tuple. */
const dateFormat = z.enum(DATE_FORMATS, 'Choose a supported date format.')

/** Profile update (task 4.6): at least one field required; email is fixed. */
export const updateProfileInput = z
  .strictObject({
    name: name.optional(),
    timeZone: timeZone.optional(),
    dateFormat: dateFormat.optional(),
  })
  .superRefine((data, ctx) => {
    if (
      data.name === undefined &&
      data.timeZone === undefined &&
      data.dateFormat === undefined
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'Provide at least one change to make.',
      })
    }
  })
export type UpdateProfileInput = z.infer<typeof updateProfileInput>

/** What the client gets back after the update. */
export const profileDto = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  timeZone: z.string(),
  dateFormat: z.enum(DATE_FORMATS),
})
export type ProfileDto = z.infer<typeof profileDto>
