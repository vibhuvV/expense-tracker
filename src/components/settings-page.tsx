import {
  CreditCard,
  IndianRupee,
  LockKeyhole,
  Monitor,
  Moon,
  Plug,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { z } from 'zod'
import type { ReactNode } from 'react'

import { PageHeader } from './page-header'
import { formatDay } from './format'
import { ConfirmDialog } from './confirm-dialog'
import { useFlash } from '../hooks/use-flash'
import { useTheme } from '../hooks/use-theme'
import type { ThemePreference } from '../hooks/use-theme'
import { DATE_FORMATS } from '../features/auth/contracts'
import type { DateFormat } from '../features/auth/contracts'
import { passwordSchema } from '../features/auth/client/auth-schema'
import type {
  ProfileDto,
  UpdateProfileInput,
} from '../features/auth/server/functions'

/** A fixed sample day for the live date-format preview — deterministic on
 * both sides, and never a browser-derived "today" (ADR-0006). */
const PREVIEW_DATE = '2026-12-11'

const THEME_OPTIONS: ReadonlyArray<{
  value: ThemePreference
  label: string
  icon: LucideIcon
}> = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'system', label: 'System', icon: Monitor },
]

const SECTIONS = [
  { label: 'General', icon: SlidersHorizontal },
  { label: 'Payment methods', icon: CreditCard },
  { label: 'Investments', icon: IndianRupee },
  { label: 'Security', icon: ShieldCheck },
  { label: 'Integrations', icon: Plug },
] as const

type Section = (typeof SECTIONS)[number]['label']

function SettingsTabs({ panels }: { panels: Record<Section, ReactNode> }) {
  const id = useId()
  const [selected, setSelected] = useState<Section>('General')
  const tabs = useRef<Partial<Record<Section, HTMLButtonElement | null>>>({})
  const sections = SECTIONS.filter(({ label }) => panels[label])
  const active = panels[selected] ? selected : 'General'

  return (
    <>
      <div
        role="tablist"
        aria-label="Settings"
        className={`tabs tabs-box mb-5 w-full flex-nowrap sm:w-fit ${sections.length >= 4 ? 'max-sm:grid max-sm:grid-cols-2' : ''}`}
      >
        {sections.map(({ label, icon: Icon }, index) => (
          <button
            key={label}
            type="button"
            role="tab"
            ref={(element) => {
              tabs.current[label] = element
            }}
            id={`${id}-tab-${label}`}
            aria-controls={`${id}-panel-${label}`}
            aria-selected={active === label}
            tabIndex={active === label ? 0 : -1}
            className={`tab flex-auto gap-2 px-1.5 font-medium sm:px-4 ${active === label ? 'tab-active text-primary' : 'text-base-content/70'}`}
            onClick={() => setSelected(label)}
            onKeyDown={(event) => {
              const count = sections.length
              const targets: Record<string, number> = {
                ArrowLeft: (index + count - 1) % count,
                ArrowRight: (index + 1) % count,
                Home: 0,
                End: count - 1,
              }
              const target = targets[event.key]
              if (target === undefined) return
              const next = sections[target]
              if (!next) return
              event.preventDefault()
              tabs.current[next.label]?.focus()
              setSelected(next.label)
            }}
          >
            <Icon aria-hidden="true" className="hidden size-4 sm:block" />
            {label}
          </button>
        ))}
      </div>
      {/* Keep both forms mounted so switching tabs preserves drafts and validation. */}
      {sections.map(({ label }) => (
        <div
          key={label}
          role="tabpanel"
          id={`${id}-panel-${label}`}
          aria-labelledby={`${id}-tab-${label}`}
          hidden={label !== active}
          className="space-y-5"
        >
          {panels[label]}
        </div>
      ))}
    </>
  )
}

/**
 * The profile form's draft validation. The auth feature keeps its Zod
 * contracts under server/ (Better Auth owns that feature's model), so the
 * messages are mirrored here; the server remains the authority on trim,
 * length and time-zone validity (it accepts every runtime-valid IANA zone,
 * not just this runtime's supportedValuesOf list).
 */
const profileSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Enter a name.')
    .max(80, 'Use 80 characters or fewer.'),
  timeZone: z.string().min(1, 'Choose a time zone.'),
  dateFormat: z.enum(DATE_FORMATS, 'Choose a supported date format.'),
})

/**
 * The change-password form's draft validation (AC17.3). The length rule
 * is the auth feature's own schema (the same message as sign-up); the
 * server — Better Auth's change-password endpoint — re-checks everything
 * and is the authority on the current password.
 */
const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Enter your current password.'),
    newPassword: passwordSchema,
    confirmPassword: z.string().min(1, 'Re-enter the new password.'),
  })
  .refine((value) => value.newPassword !== value.currentPassword, {
    path: ['newPassword'],
    message: 'The new password must be different from the current one.',
  })
  .refine((value) => value.newPassword === value.confirmPassword, {
    path: ['confirmPassword'],
    message: 'The two passwords do not match.',
  })

const publicError = z.object({
  code: z.string(),
  message: z.string(),
  requestId: z.string(),
})

/** Start throws the mapped Response. Do not display arbitrary transport errors. */
async function readProfileError(error: unknown, fallback: string) {
  if (error instanceof Response) {
    try {
      const parsed = publicError.safeParse(await error.json())
      if (parsed.success) return parsed.data.message
    } catch {
      // Non-JSON responses and network failures use the same safe fallback.
    }
  }
  return fallback
}

/** The runtime's zone list, grouped by IANA area (Asia, Europe, …). */
function timeZoneGroups(): Array<{ area: string; zones: string[] }> {
  const groups = new Map<string, string[]>()
  for (const zone of Intl.supportedValuesOf('timeZone')) {
    const slash = zone.indexOf('/')
    const area = slash === -1 ? 'Other' : zone.slice(0, slash)
    const list = groups.get(area) ?? []
    list.push(zone)
    groups.set(area, list)
  }
  return [...groups.entries()]
    .map(([area, zones]) => ({ area, zones: zones.sort() }))
    .sort((a, b) => (a.area < b.area ? -1 : a.area > b.area ? 1 : 0))
}

function SectionCard({
  title,
  titleId,
  children,
}: {
  title: string
  titleId: string
  children: ReactNode
}) {
  return (
    <section
      aria-labelledby={titleId}
      className="rounded-box border border-base-300 bg-base-100 p-4 sm:p-5"
    >
      <h2 id={titleId} className="text-lg font-semibold">
        {title}
      </h2>
      {children}
    </section>
  )
}

function FieldError({ id, message }: { id: string; message?: string }) {
  return (
    <p
      id={message ? id : undefined}
      role={message ? 'alert' : undefined}
      className="min-h-5 text-sm text-error"
    >
      {message}
    </p>
  )
}

interface SettingsPageProps {
  /** Current values (the session's user row), supplied by the route. */
  profile: {
    name: string
    email: string
    timeZone: string
    dateFormat: DateFormat
  }
  /** Persists via the auth feature's updateProfile, then refreshes the session. */
  onSave: (input: UpdateProfileInput) => Promise<ProfileDto | void>
  /**
   * Persists via Better Auth's changePassword (AC17.3). Rejects with a
   * user-readable Error (e.g. the current password did not match).
   * Absent in tests that don't exercise it — the sections hide then.
   */
  onChangePassword?: (input: {
    currentPassword: string
    newPassword: string
  }) => Promise<void>
  /** Revokes every session (this device included); the route redirects to /login. */
  onSignOutEverywhere?: () => Promise<void | string>
  /** Extra settings entries (e.g. the Categories management link). */
  categoriesSlot?: ReactNode
  paymentMethodsSlot?: ReactNode
  investmentSlot?: ReactNode
  /** Content of the optional Integrations tab. */
  integrationsSlot?: ReactNode
}

/**
 * Settings (AC17.1–AC17.3): profile name, time zone (default Asia/Kolkata),
 * theme (light/dark/system — the app-wide persisted mechanism), the INR-only
 * currency note, change password and sign out everywhere. Presentational on
 * purpose: the route wires the session, updateProfile and Better Auth's
 * changePassword/revokeSessions, so this file stays free of auth-client
 * imports and renders in component tests.
 */
export function SettingsPage({
  profile,
  onSave,
  onChangePassword,
  onSignOutEverywhere,
  categoriesSlot,
  paymentMethodsSlot,
  investmentSlot,
  integrationsSlot,
}: SettingsPageProps) {
  const id = useId()
  const [message, setMessage] = useState<string>()
  const [fields, setFields] = useState<Record<string, string>>({})
  const [flashMessage, flash] = useFlash()
  const { preference, setTheme } = useTheme()

  // The runtime's zone list can omit valid IANA aliases (V8 lists
  // 'Asia/Calcutta', not the app default 'Asia/Kolkata') — keep the current
  // value selectable even when the list disagrees with it.
  const groups = useMemo(timeZoneGroups, [])
  const currentListed = groups.some((group) =>
    group.zones.includes(profile.timeZone),
  )

  const form = useForm({
    defaultValues: {
      name: profile.name,
      timeZone: profile.timeZone,
      dateFormat: profile.dateFormat,
    },
    validators: { onSubmit: profileSchema },
    onSubmit: async ({ value }) => {
      setMessage(undefined)
      setFields({})
      const changes: UpdateProfileInput = {}
      if (value.name !== profile.name) changes.name = value.name
      if (value.timeZone !== profile.timeZone) changes.timeZone = value.timeZone
      if (value.dateFormat !== profile.dateFormat)
        changes.dateFormat = value.dateFormat
      if (
        changes.name === undefined &&
        changes.timeZone === undefined &&
        changes.dateFormat === undefined
      ) {
        return // A no-op save just confirms.
      }
      try {
        await onSave(changes)
        flash('Profile saved.')
      } catch (error) {
        setMessage(
          await readProfileError(
            error,
            'Could not save your profile. Try again.',
          ),
        )
      }
    },
  })

  // The route re-reads the session after a save; keep the draft in sync.
  useEffect(() => {
    form.reset({
      name: profile.name,
      timeZone: profile.timeZone,
      dateFormat: profile.dateFormat,
    })
  }, [form, profile.name, profile.timeZone, profile.dateFormat])

  // AC17.3: the change-password form. The typed values live only in this
  // form's state — never echoed anywhere, never logged; on success the
  // fields clear, on failure they stay for correction.
  const [passwordMessage, setPasswordMessage] = useState<string>()
  const passwordForm = useForm({
    defaultValues: {
      currentPassword: '',
      newPassword: '',
      confirmPassword: '',
    },
    validators: { onSubmit: changePasswordSchema },
    onSubmit: async ({ value }) => {
      setPasswordMessage(undefined)
      if (!onChangePassword) return
      try {
        await onChangePassword({
          currentPassword: value.currentPassword,
          newPassword: value.newPassword,
        })
        passwordForm.reset()
        flash('Password changed.')
      } catch (error) {
        setPasswordMessage(
          error instanceof Error && error.message
            ? error.message
            : 'Could not change the password. Try again.',
        )
      }
    },
  })

  const general = (
    <>
      <SectionCard title="Profile & preferences" titleId={`${id}-profile`}>
        <form
          className="@container mt-4 space-y-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            void form.handleSubmit()
          }}
        >
          {message && (
            <div role="alert" className="alert alert-error text-sm">
              {message}
            </div>
          )}
          <form.Subscribe selector={(state) => state.isSubmitting}>
            {(submitting) => (
              <fieldset
                disabled={submitting}
                className="grid min-w-0 grid-cols-1 gap-x-5 gap-y-1 @xl:grid-cols-2"
              >
                <form.Field
                  name="name"
                  validators={{ onBlur: profileSchema.shape.name }}
                >
                  {(field) => {
                    const error =
                      fields.name || fieldErrorText(field.state.meta.errors)
                    return (
                      <div className="min-w-0 space-y-1">
                        <label
                          htmlFor={`${id}-name`}
                          className="block text-sm font-medium"
                        >
                          Name
                        </label>
                        <input
                          id={`${id}-name`}
                          className="input w-full"
                          autoComplete="name"
                          maxLength={80}
                          value={field.state.value}
                          aria-invalid={!!error}
                          aria-describedby={
                            error ? `${id}-name-error` : undefined
                          }
                          onBlur={field.handleBlur}
                          onChange={(event) => {
                            if (fields.name)
                              setFields((previous) => ({
                                ...previous,
                                name: '',
                              }))
                            if (message) setMessage(undefined)
                            field.handleChange(event.target.value)
                          }}
                        />
                        <FieldError id={`${id}-name-error`} message={error} />
                      </div>
                    )
                  }}
                </form.Field>

                <div className="min-w-0 space-y-1 pb-6">
                  <p className="text-sm font-medium">Email</p>
                  <p className="flex min-h-10 items-center gap-2 rounded-field bg-base-200/60 px-3 py-2 text-sm text-base-content/75">
                    <LockKeyhole
                      aria-hidden="true"
                      className="size-4 shrink-0"
                    />
                    <span className="wrap-anywhere">{profile.email}</span>
                  </p>
                </div>

                <form.Field
                  name="timeZone"
                  validators={{ onBlur: profileSchema.shape.timeZone }}
                >
                  {(field) => {
                    const error =
                      fields.timeZone || fieldErrorText(field.state.meta.errors)
                    return (
                      <div className="min-w-0 space-y-1">
                        <label
                          htmlFor={`${id}-time-zone`}
                          className="block text-sm font-medium"
                        >
                          Time zone
                        </label>
                        <select
                          id={`${id}-time-zone`}
                          className="select w-full min-w-0"
                          value={field.state.value}
                          aria-invalid={!!error}
                          aria-describedby={
                            error
                              ? `${id}-time-zone-error ${id}-time-zone-hint`
                              : `${id}-time-zone-hint`
                          }
                          onBlur={field.handleBlur}
                          onChange={(event) => {
                            if (fields.timeZone)
                              setFields((previous) => ({
                                ...previous,
                                timeZone: '',
                              }))
                            if (message) setMessage(undefined)
                            field.handleChange(event.target.value)
                          }}
                        >
                          {!currentListed && (
                            <option value={profile.timeZone}>
                              {profile.timeZone} (current)
                            </option>
                          )}
                          {groups.map((group) => (
                            <optgroup key={group.area} label={group.area}>
                              {group.zones.map((zone) => (
                                <option key={zone} value={zone}>
                                  {zone}
                                </option>
                              ))}
                            </optgroup>
                          ))}
                        </select>
                        <p
                          id={`${id}-time-zone-hint`}
                          className="text-xs text-base-content/70"
                        >
                          Used for today’s date and recurring entries.
                        </p>
                        <FieldError
                          id={`${id}-time-zone-error`}
                          message={error}
                        />
                      </div>
                    )
                  }}
                </form.Field>

                <form.Field
                  name="dateFormat"
                  validators={{ onBlur: profileSchema.shape.dateFormat }}
                >
                  {(field) => {
                    const error =
                      fields.dateFormat ||
                      fieldErrorText(field.state.meta.errors)
                    return (
                      <div className="min-w-0 space-y-1">
                        <label
                          htmlFor={`${id}-date-format`}
                          className="block text-sm font-medium"
                        >
                          Date format
                        </label>
                        <select
                          id={`${id}-date-format`}
                          className="select w-full min-w-0"
                          value={field.state.value}
                          aria-invalid={!!error}
                          aria-describedby={
                            error
                              ? `${id}-date-format-error ${id}-date-format-hint`
                              : `${id}-date-format-hint`
                          }
                          onBlur={field.handleBlur}
                          onChange={(event) => {
                            if (fields.dateFormat)
                              setFields((previous) => ({
                                ...previous,
                                dateFormat: '',
                              }))
                            if (message) setMessage(undefined)
                            field.handleChange(event.target.value as DateFormat)
                          }}
                        >
                          {DATE_FORMATS.map((format) => (
                            <option key={format} value={format}>
                              {format.replaceAll('_', ' ')}
                            </option>
                          ))}
                        </select>
                        <p
                          id={`${id}-date-format-hint`}
                          className="text-xs text-base-content/70"
                        >
                          Preview: {formatDay(PREVIEW_DATE, field.state.value)}
                        </p>
                        <FieldError
                          id={`${id}-date-format-error`}
                          message={error}
                        />
                      </div>
                    )
                  }}
                </form.Field>

                <div className="col-span-full flex flex-wrap items-center justify-between gap-4 border-t border-base-300 pt-4">
                  <div className="flex items-center gap-3">
                    <span className="grid size-9 shrink-0 place-items-center rounded-full bg-base-200 text-primary">
                      <IndianRupee aria-hidden="true" className="size-4" />
                    </span>
                    <div>
                      <p className="text-sm font-medium">INR · Indian rupee</p>
                      <p className="text-xs text-base-content/70">
                        Default currency. More options coming later.
                      </p>
                    </div>
                  </div>
                  <button
                    type="submit"
                    className="btn btn-primary w-full @xl:w-auto"
                    disabled={submitting}
                  >
                    {submitting && (
                      <span
                        className="loading loading-spinner size-4"
                        aria-hidden="true"
                      />
                    )}
                    Save profile
                  </button>
                </div>
              </fieldset>
            )}
          </form.Subscribe>
        </form>
      </SectionCard>

      <SectionCard title="Appearance" titleId={`${id}-appearance`}>
        <fieldset className="@container mt-3 grid min-w-0 grid-cols-3 gap-2 sm:gap-3">
          <legend className="sr-only">Theme</legend>
          {THEME_OPTIONS.map(({ value, label, icon: Icon }) => (
            <label
              key={value}
              className="flex cursor-pointer flex-col items-center gap-2 rounded-field border border-base-300 px-2 py-3 hover:bg-base-200/60 has-checked:border-primary has-checked:bg-primary/5 has-checked:text-primary @lg:flex-row @lg:gap-3 @lg:p-4"
            >
              <Icon className="size-5" aria-hidden="true" />
              <span className="text-sm font-medium">{label}</span>
              <input
                type="radio"
                name={`${id}-theme`}
                value={value}
                className="radio radio-primary radio-sm @lg:ml-auto"
                checked={preference === value}
                onChange={() => setTheme(value)}
              />
            </label>
          ))}
        </fieldset>
        <p className="mt-3 text-xs text-base-content/70">
          Saved on this device. System follows your device’s theme.
        </p>
      </SectionCard>
    </>
  )

  const security = (onChangePassword || onSignOutEverywhere) && (
    <>
      {onChangePassword && (
        <SectionCard title="Change password" titleId={`${id}-password`}>
          <form
            className="@container mt-4 space-y-4"
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              void passwordForm.handleSubmit()
            }}
          >
            {passwordMessage && (
              <div role="alert" className="alert alert-error text-sm">
                {passwordMessage}
              </div>
            )}
            <passwordForm.Subscribe selector={(state) => state.isSubmitting}>
              {(submitting) => (
                <fieldset
                  disabled={submitting}
                  className="grid min-w-0 grid-cols-1 gap-x-5 gap-y-1 @xl:grid-cols-2"
                >
                  <passwordForm.Field
                    name="currentPassword"
                    validators={{
                      onBlur: changePasswordSchema.shape.currentPassword,
                    }}
                  >
                    {(field) => (
                      <div className="col-span-full min-w-0 space-y-1">
                        <label
                          htmlFor={`${id}-current-password`}
                          className="block text-sm font-medium"
                        >
                          Current password
                        </label>
                        <input
                          id={`${id}-current-password`}
                          type="password"
                          className="input w-full"
                          autoComplete="current-password"
                          value={field.state.value}
                          aria-invalid={
                            fieldErrorText(field.state.meta.errors)
                              ? true
                              : undefined
                          }
                          aria-describedby={
                            fieldErrorText(field.state.meta.errors)
                              ? `${id}-current-password-error`
                              : undefined
                          }
                          onBlur={field.handleBlur}
                          onChange={(event) => {
                            if (passwordMessage) setPasswordMessage(undefined)
                            field.handleChange(event.target.value)
                          }}
                        />
                        <FieldError
                          id={`${id}-current-password-error`}
                          message={fieldErrorText(field.state.meta.errors)}
                        />
                      </div>
                    )}
                  </passwordForm.Field>

                  <passwordForm.Field
                    name="newPassword"
                    validators={{
                      onBlur: changePasswordSchema.shape.newPassword,
                    }}
                  >
                    {(field) => (
                      <div className="min-w-0 space-y-1">
                        <label
                          htmlFor={`${id}-new-password`}
                          className="block text-sm font-medium"
                        >
                          New password
                        </label>
                        <input
                          id={`${id}-new-password`}
                          type="password"
                          className="input w-full"
                          autoComplete="new-password"
                          value={field.state.value}
                          aria-invalid={
                            fieldErrorText(field.state.meta.errors)
                              ? true
                              : undefined
                          }
                          aria-describedby={
                            fieldErrorText(field.state.meta.errors)
                              ? `${id}-new-password-error ${id}-new-password-hint`
                              : `${id}-new-password-hint`
                          }
                          onBlur={field.handleBlur}
                          onChange={(event) => {
                            if (passwordMessage) setPasswordMessage(undefined)
                            field.handleChange(event.target.value)
                          }}
                        />
                        <p
                          id={`${id}-new-password-hint`}
                          className="text-xs text-base-content/70"
                        >
                          At least 8 characters.
                        </p>
                        <FieldError
                          id={`${id}-new-password-error`}
                          message={fieldErrorText(field.state.meta.errors)}
                        />
                      </div>
                    )}
                  </passwordForm.Field>

                  <passwordForm.Field
                    name="confirmPassword"
                    validators={{
                      onBlur: changePasswordSchema.shape.confirmPassword,
                    }}
                  >
                    {(field) => (
                      <div className="min-w-0 space-y-1">
                        <label
                          htmlFor={`${id}-confirm-password`}
                          className="block text-sm font-medium"
                        >
                          Confirm new password
                        </label>
                        <input
                          id={`${id}-confirm-password`}
                          type="password"
                          className="input w-full"
                          autoComplete="new-password"
                          value={field.state.value}
                          aria-invalid={
                            fieldErrorText(field.state.meta.errors)
                              ? true
                              : undefined
                          }
                          aria-describedby={
                            fieldErrorText(field.state.meta.errors)
                              ? `${id}-confirm-password-error`
                              : undefined
                          }
                          onBlur={field.handleBlur}
                          onChange={(event) => {
                            if (passwordMessage) setPasswordMessage(undefined)
                            field.handleChange(event.target.value)
                          }}
                        />
                        <FieldError
                          id={`${id}-confirm-password-error`}
                          message={fieldErrorText(field.state.meta.errors)}
                        />
                      </div>
                    )}
                  </passwordForm.Field>

                  <div className="col-span-full flex justify-end">
                    <button
                      type="submit"
                      className="btn btn-primary w-full @xl:w-auto"
                      disabled={submitting}
                    >
                      {submitting && (
                        <span
                          className="loading loading-spinner size-4"
                          aria-hidden="true"
                        />
                      )}
                      Update password
                    </button>
                  </div>
                </fieldset>
              )}
            </passwordForm.Subscribe>
          </form>
        </SectionCard>
      )}

      {onSignOutEverywhere && (
        <SectionCard title="Sessions" titleId={`${id}-sessions`}>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-base-content/70">
              You’ll need to sign in again on every device, including this one.
            </p>
            <ConfirmDialog
              trigger={
                <button
                  type="button"
                  aria-haspopup="dialog"
                  className="btn btn-outline btn-error btn-sm"
                >
                  Sign out everywhere
                </button>
              }
              title="Sign out everywhere"
              body="Sign out on all devices, including this one? Your saved data will stay in your account."
              confirmLabel="Sign out everywhere"
              destructive
              onConfirm={onSignOutEverywhere}
              onConfirmed={() => flash('Signed out everywhere.')}
            />
          </div>
        </SectionCard>
      )}
    </>
  )

  return (
    <>
      <PageHeader
        title="Settings"
        description="Your account and app preferences."
        actions={categoriesSlot}
      />

      <p role="status" className="sr-only" aria-live="polite">
        {flashMessage}
      </p>
      {flashMessage && (
        <div
          aria-hidden="true"
          className="alert alert-success fixed bottom-24 left-1/2 z-40 w-fit max-w-[calc(100dvw-2rem)] -translate-x-1/2 px-4 py-2 text-sm shadow-lg md:bottom-10"
        >
          {flashMessage}
        </div>
      )}

      <SettingsTabs
        panels={{
          General: general,
          'Payment methods': paymentMethodsSlot,
          Investments: investmentSlot,
          Security: security,
          Integrations: integrationsSlot,
        }}
      />
    </>
  )
}

/** Extracts a readable message from TanStack Form's error entries. */
function fieldErrorText(errors: readonly unknown[]): string | undefined {
  for (const error of errors) {
    if (typeof error === 'string') return error
    if (
      error &&
      typeof error === 'object' &&
      'message' in error &&
      typeof error.message === 'string'
    ) {
      return error.message
    }
  }
}
