// SPDX-License-Identifier: MIT

import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { cherryPickCommit } from './cherry-pick'
import type { GitRunOptions, GitRunResult } from './runner'

const MISSING = join(tmpdir(), 'seam-cherry-pick-test-missing')
const EXISTING = fileURLToPath(import.meta.url)

function result(stdout: string, code = 0): GitRunResult {
  return { stdout: Buffer.from(stdout, 'utf8'), stderr: code === 0 ? '' : 'boom', code }
}

interface FakeOptions {
  readonly status?: string
  readonly pickResult?: GitRunResult
  readonly operationMarker?: string
  /** The marker Git leaves behind once the cherry-pick has run. */
  readonly operationAfterMarker?: string
}

function fakeRunner(options: FakeOptions = {}) {
  const calls: Array<{ args: readonly string[]; options: GitRunOptions }> = []
  const status = options.status ?? '# branch.oid aaa\0# branch.head main\0'
  const pickResult = options.pickResult ?? result('')
  let picked = false

  function reply(args: readonly string[]): GitRunResult {
    if (args[0] === 'status') return result(status)
    if (args[0] === 'rev-parse' && args[1] === '--git-path') {
      const marker = args[2] ?? ''
      const expected = picked
        ? (options.operationAfterMarker ?? options.operationMarker)
        : options.operationMarker
      return result(expected === marker ? EXISTING : `${MISSING}-none`)
    }
    if (args[0] === 'cherry-pick') {
      picked = true
      return pickResult
    }
    return result('')
  }

  return {
    calls,
    run(args: readonly string[], runOptions: GitRunOptions): Promise<GitRunResult> {
      calls.push({ args, options: runOptions })
      return Promise.resolve(reply(args))
    },
    runOrThrow(args: readonly string[], runOptions: GitRunOptions): Promise<GitRunResult> {
      calls.push({ args, options: runOptions })
      const value = reply(args)
      if (value.code !== 0) return Promise.reject(new Error(value.stderr))
      return Promise.resolve(value)
    }
  }
}

describe('cherryPickCommit', () => {
  it('replays the commit without an editor', async () => {
    const runner = fakeRunner()
    const outcome = await cherryPickCommit(runner as never, '/repo', 'abc123')

    expect(outcome.ok).toBe(true)
    expect(runner.calls.find((call) => call.args[0] === 'cherry-pick')?.args).toEqual([
      'cherry-pick',
      '--no-edit',
      'abc123'
    ])
  })

  it('refuses to start while another operation is in progress', async () => {
    const runner = fakeRunner({ operationMarker: 'MERGE_HEAD' })

    await expect(cherryPickCommit(runner as never, '/repo', 'abc123')).rejects.toThrow(
      'merge is already in progress'
    )

    expect(runner.calls.some((call) => call.args[0] === 'cherry-pick')).toBe(false)
  })

  it('keeps a conflicted cherry-pick in progress and counts the files', async () => {
    const runner = fakeRunner({
      status:
        '# branch.oid aaa\0# branch.head main\0' +
        'u UU N... 100644 100644 100644 100644 aaa bbb ccc conflict.txt\0',
      pickResult: { stdout: Buffer.from(''), stderr: 'conflict', code: 1 },
      operationAfterMarker: 'CHERRY_PICK_HEAD'
    })
    const outcome = await cherryPickCommit(runner as never, '/repo', 'abc123')

    expect(outcome.ok).toBe(false)
    expect(outcome.conflicts).toBe(1)
    expect(outcome.operation).toBe('cherry-pick')
    expect(outcome.output).toBe('conflict')
  })

  it('rejects a value that is not a commit id', async () => {
    const runner = fakeRunner()

    await expect(cherryPickCommit(runner as never, '/repo', '--help')).rejects.toThrow(
      'A commit id is needed'
    )
  })
})
