// SPDX-License-Identifier: MIT

/**
 * How long a fetch counts as recent. The Pull badge reads the commits behind
 * the upstream, which only a fetch can update, so Seam fetches on its own; this
 * interval keeps switching windows and tabs from hammering the remote.
 */
export const AUTO_FETCH_INTERVAL_MS = 5 * 60 * 1000

/** When each repository was last fetched, in milliseconds since the epoch. */
export type FetchHistory = ReadonlyMap<string, number>

/**
 * Whether the open repository should be fetched without being asked. A
 * repository that has just been opened has no fetch on record, so it is due at
 * once; after that, only once the interval since its own last fetch has passed.
 * The record is per repository, so moving between tabs does not fetch the same
 * remote again just because another tab was shown in between.
 */
export function autoFetchDue(fetched: FetchHistory, repo: string, now: number): boolean {
  const at = fetched.get(repo)
  return at === undefined || now - at >= AUTO_FETCH_INTERVAL_MS
}
