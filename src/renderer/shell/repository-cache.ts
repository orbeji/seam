// SPDX-License-Identifier: MIT

/**
 * The screen Seam last showed for each open repository. Moving back to a tab
 * shows its cached state at once, while a fresh read and a silent fetch run
 * behind it, so switching never flashes the loading skeleton again. Closing a
 * tab forgets its entry, so reopening it reads the repository from scratch.
 */
export class RepositoryCache<T> {
  private readonly entries = new Map<string, T>()

  /** The state remembered for `repo`, or undefined when it has never loaded. */
  recall(repo: string): T | undefined {
    return this.entries.get(repo)
  }

  /** Stores the state of `repo`, replacing any earlier one. */
  remember(repo: string, value: T): void {
    this.entries.set(repo, value)
  }

  /** Drops a repository's state, so opening it again reads it from scratch. */
  forget(repo: string): void {
    this.entries.delete(repo)
  }

  /** How many repositories are remembered, for tests and diagnostics. */
  get size(): number {
    return this.entries.size
  }
}
