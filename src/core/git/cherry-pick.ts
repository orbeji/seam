// SPDX-License-Identifier: MIT

import type { CherryPickOutcome } from '../../shared/git'
import { COMMIT_TIMEOUT_MS } from './commit'
import { GitError } from './errors'
import { detectOperation } from './operation'
import type { GitRunner } from './runner'
import { readStatus } from './status'

function combine(stdout: string, stderr: string): string {
  return [stdout.trimEnd(), stderr.trimEnd()].filter((part) => part !== '').join('\n')
}

/**
 * Applies one commit from another branch on top of the checked-out branch.
 * A conflict is not an error: Git leaves the cherry-pick in progress and the
 * outcome says how many files are unmerged so the conflicts screen can take
 * over. The commit is replayed without opening an editor, keeping Git's own
 * subject as the new commit's message.
 */
export async function cherryPickCommit(
  runner: GitRunner,
  repo: string,
  oid: string
): Promise<CherryPickOutcome> {
  const commit = oid.trim()
  if (!/^[0-9a-f]{4,64}$/i.test(commit)) {
    throw new GitError('A commit id is needed to cherry-pick.')
  }

  const operation = await detectOperation(runner, repo)
  if (operation !== null) {
    throw new GitError(`A ${operation} is already in progress. Finish or abort it first.`)
  }

  const result = await runner.run(['cherry-pick', '--no-edit', commit], {
    cwd: repo,
    noEditor: true,
    timeoutMs: COMMIT_TIMEOUT_MS,
    env: { GIT_EDITOR: 'true' }
  })
  const [after, conflicts] = await Promise.all([
    detectOperation(runner, repo),
    readStatus(runner, repo)
  ])
  const unmerged = conflicts.entries.filter((entry) => entry.kind === 'unmerged').length
  return {
    ok: result.code === 0 && after === null && unmerged === 0,
    conflicts: unmerged,
    operation: after,
    output: combine(result.stdout.toString('utf8'), result.stderr)
  }
}
