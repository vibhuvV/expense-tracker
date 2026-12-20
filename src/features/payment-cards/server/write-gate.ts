import { env } from '../../../lib/env'
import { AppError } from '../../../lib/errors'

export function requireCardEntryEnabled() {
  if (!env.cardEntryEnabled) {
    throw new AppError('FORBIDDEN', 'Credit card entry is currently disabled.')
  }
}
