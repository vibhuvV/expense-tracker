import { useEffect, useId, useMemo, useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { z } from 'zod'
import type { ReactNode } from 'react'

import { PageHeader } from './page-header'
import { formatDay } from './format'
import { useFlash } from '../hooks/use-flash'
import { useTheme } from '../hooks/use-theme'
import type { ThemePreference } from '../hooks/use-theme'
import { DATE_FORMATS } from '../features/auth/contracts'
import type { DateFormat } from '../features/auth/contracts'
import type {
  ProfileDto,
  UpdateProfileInput,
} from '../features/auth/server/functions'

/** A fixed sample day for the live date-format preview — deterministic on
 * both sides, and never a browser-derived "today" (ADR-0006). */
const PREVIEW_DATE = '2026-12-11'

/** Labels the Settings select shows for each DATE_FORMATS member. */
const DATE_FORMAT_LABELS: Record<DateFormat, string> = {
  DD_MMM_YYYY: '11 Dec 2026',
  'DD/MM/YYYY': '11/12/2026',
  'MM/DD/YYYY': '12/11/2026',
  'YYYY-MM-DD': '2026-12-11',
}

const THEME_OPTIONS: ReadonlyArray<{
  value: ThemePreference
  label: string
  hint: string
}> = [
  { value: 'light', label: 'Light', hint: 'Always the light theme.' },
  { value: 'dark', label: 'Dark', hint: 'Always the dark theme.' },
  { value: 'system', label: 'System', hint: 'Follows your device setting.' },
]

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
  /** Extra settings entries (e.g. the Categories management link). */
  categoriesSlot?: ReactNode
}

/**
 * Settings (AC17.1–AC17.2): profile name, time zone (default Asia/Kolkata),
 * theme (light/dark/system — the app-wide persisted mechanism), and the
 * INR-only currency note. Presentational on purpose: the route wires the
 * session and the updateProfile server function, so this file stays free
 * of server imports and renders in component tests.
 */
export function SettingsPage({
  profile,
  onSave,
  categoriesSlot,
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

  return (
    <>
      <PageHeader
        title="Settings"
        description="Your profile, preferences and appearance."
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

      <div className="space-y-5">
        <SectionCard title="Profile & preferences" titleId={`${id}-profile`}>
          <form
            className="mt-3 space-y-4"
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
                <fieldset disabled={submitting} className="min-w-0 space-y-4">
                  <form.Field
                    name="name"
                    validators={{ onBlur: profileSchema.shape.name }}
                  >
                    {(field) => {
                      const error =
                        fields.name || fieldErrorText(field.state.meta.errors)
                      return (
                        <div className="space-y-1">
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

                  <div className="space-y-1">
                    <p className="text-sm">
                      Email:{' '}
                      <span className="text-base-content/70">
                        {profile.email}
                      </span>
                    </p>
                  </div>

                  <form.Field
                    name="timeZone"
                    validators={{ onBlur: profileSchema.shape.timeZone }}
                  >
                    {(field) => {
                      const error =
                        fields.timeZone ||
                        fieldErrorText(field.state.meta.errors)
                      return (
                        <div className="space-y-1">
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
                            className="text-sm text-base-content/60"
                          >
                            Used to compute your local day for recurring rules
                            and "today" everywhere.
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
                        <div className="space-y-1">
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
                              field.handleChange(
                                event.target.value as DateFormat,
                              )
                            }}
                          >
                            {DATE_FORMATS.map((format) => (
                              <option key={format} value={format}>
                                {format} — {DATE_FORMAT_LABELS[format]}
                              </option>
                            ))}
                          </select>
                          <p
                            id={`${id}-date-format-hint`}
                            className="text-sm text-base-content/60"
                          >
                            How calendar days read everywhere — lists, the
                            transactions history, the recurring rules.
                          </p>
                          <p className="text-sm text-base-content/60 tabular-nums">
                            Preview:{' '}
                            {formatDay(PREVIEW_DATE, field.state.value)}
                          </p>
                          <FieldError
                            id={`${id}-date-format-error`}
                            message={error}
                          />
                        </div>
                      )
                    }}
                  </form.Field>

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      className="btn btn-primary"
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
          <fieldset className="mt-3 space-y-2">
            <legend className="sr-only">Theme</legend>
            {THEME_OPTIONS.map((option) => (
              <label
                key={option.value}
                className="flex cursor-pointer items-center gap-3 rounded-field px-2 py-1.5 hover:bg-base-200"
              >
                <input
                  type="radio"
                  name={`${id}-theme`}
                  value={option.value}
                  className="radio radio-primary radio-sm"
                  checked={preference === option.value}
                  onChange={() => setTheme(option.value)}
                />
                <span>
                  <span className="block text-sm font-medium">
                    {option.label}
                  </span>
                  <span className="block text-xs text-base-content/60">
                    {option.hint}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
          <p className="mt-2 text-xs text-base-content/60">
            Applies immediately and persists on this device.
          </p>
        </SectionCard>

        <SectionCard title="Currency" titleId={`${id}-currency`}>
          <p className="mt-3 text-sm">
            INR — Indian rupee
            <span className="ml-2 badge badge-outline badge-sm">Default</span>
          </p>
          <p className="mt-1 text-sm text-base-content/60">
            More currencies come later; for now every amount is recorded in
            rupees.
          </p>
        </SectionCard>

        {categoriesSlot}
      </div>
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
