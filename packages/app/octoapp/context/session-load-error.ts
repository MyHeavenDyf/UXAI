// M10-0-6: the load failure a consumer sees for one session key, kept out of
// `sync.tsx` so its test never loads the provider's `.tsx` graph.
/** Per-session load failures the provider records (M10-0-6). */
export type SessionLoadErrors = {
  /** The message page of one session failed. */
  error: Record<string, string | undefined>
  /** `session.get` of one session failed; a successful message page must not clear it. */
  metaError: Record<string, string | undefined>
}

/**
 * The load failure a consumer sees for one session key (M10-0-6 / AT-18).
 *
 * A failed message page wins over a failed `session.get`; both must stay visible,
 * and a session nobody failed has none. Kept pure so the merge is testable
 * without rendering the provider.
 */
export function sessionLoadError(meta: SessionLoadErrors, key: string) {
  return meta.error[key] ?? meta.metaError[key]
}
