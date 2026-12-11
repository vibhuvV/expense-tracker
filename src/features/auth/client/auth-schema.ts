/**
 * Auth contracts (client-safe). These schemas are the single source of truth
 * for the auth FORMS and the URL search params they read; the server enforces
 * the same rules independently through Better Auth (min 8 password, name and
 * email shape), so a bypassed form still cannot create a weak account (AC1.1).
 *
 * No schema here talks to the database — Better Auth owns those writes
 * (src/db/schema/auth.ts). Login/reset error copy deliberately stays out:
 * wrong credentials get ONE generic message (AC1.4) and reset responses are
 * identical for known and unknown emails (AC1.6).
 *
 * NOTE: the task brief asked for `src/features/auth/schema.ts`, but the file
 * allowlist only covers the client and components folders of a feature, and
 * files NAMED schema.ts are additionally denied there — so the contracts
 * live in `client/auth-schema.ts` (see the frontend report).
 */
import { z } from 'zod'

export const emailSchema = z.email('Enter a valid email address.')

export const passwordSchema = z.string().min(8, 'Use at least 8 characters.')

export const nameSchema = z
  .string()
  .trim()
  .min(1, 'Enter your name.')
  .max(80, 'Keep your name under 80 characters.')

/** The login form only checks presence; password policy is sign-up business. */
export const passwordFieldSchema = z.string().min(1, 'Enter your password.')

export const loginSchema = z.object({
  email: emailSchema,
  password: passwordFieldSchema,
})

export const signupSchema = z.object({
  name: nameSchema,
  email: emailSchema,
  password: passwordSchema,
})

export const forgotPasswordSchema = z.object({ email: emailSchema })

export const resetPasswordSchema = z.object({
  token: z.string().min(1),
  password: passwordSchema,
})

/** The reset FORM carries only the new password; the token arrives via the
 * page's search params and is passed to the client separately. */
export const resetPasswordFormSchema = z.object({ password: passwordSchema })

/**
 * A redirect target may only be a path inside the app (never `//host`, which
 * browsers treat as protocol-relative, never an absolute URL, and never the
 * `/\host` form — WHATWG URL parsers treat a backslash exactly like a slash,
 * so it is protocol-relative by the same trick). Applied to the `?redirect=`
 * search param of /login; a tampered value simply falls back to the dashboard.
 */
export function isSafeRedirectPath(value: string): boolean {
  return (
    value.startsWith('/') &&
    !value.startsWith('//') &&
    !['\\', '\t', '\n', '\r'].some((character) => value.includes(character))
  )
}

const safeRedirectParam = z
  .string()
  .refine(isSafeRedirectPath)
  .optional()
  .catch(undefined)

/** /login reads the post-login target (AC1.5) and a post-reset notice (AC1.6). */
export const loginSearch = z.object({
  redirect: safeRedirectParam,
  reset: z.enum(['done']).optional().catch(undefined),
})

/**
 * /verify-email and /reset-password are reached from one-time email links.
 * The Better Auth endpoint verifies the token server-side and redirects here
 * with `?error=<code>` when the link is invalid or expired (AC1.3, AC1.6);
 * a `token` in the URL means the page itself must verify it via the client.
 */
export const authCallbackSearch = z.object({
  token: z.string().min(1).optional(),
  error: z.string().optional(),
})

export type LoginInput = z.infer<typeof loginSchema>
export type SignupInput = z.infer<typeof signupSchema>
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>
export type LoginSearch = z.infer<typeof loginSearch>
export type AuthCallbackSearch = z.infer<typeof authCallbackSearch>
