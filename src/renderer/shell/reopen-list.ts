// SPDX-License-Identifier: MIT

/**
 * The repositories the reopen menu offers, most recently opened first.
 *
 * `recent` is the persisted order and holds every repository opened in this
 * session, so it decides where a repository appears even when it was closed
 * afterwards. `closed` keeps the ones closed here in case one was also removed
 * from the recent list, and it fills the gaps at the end. Open tabs are left
 * out because they are already a tab.
 */
export function reopenRepositories(
  recent: readonly string[],
  closed: readonly string[],
  open: readonly string[]
): string[] {
  const openSet = new Set(open)
  const seen = new Set<string>()
  const result: string[] = []
  for (const repo of [...recent, ...closed]) {
    if (openSet.has(repo) || seen.has(repo)) continue
    seen.add(repo)
    result.push(repo)
  }
  return result
}
