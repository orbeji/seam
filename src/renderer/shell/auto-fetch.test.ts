// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest'
import { AUTO_FETCH_INTERVAL_MS, autoFetchDue } from './auto-fetch'

describe('auto fetch', () => {
  it('is due for a repository that has never been fetched', () => {
    expect(autoFetchDue(new Map(), '/repo', 1_000)).toBe(true)
  })

  it('is due for another repository even right after one was fetched', () => {
    const fetched = new Map([['/one', 1_000]])
    expect(autoFetchDue(fetched, '/two', 1_001)).toBe(true)
  })

  it('waits out the interval for the same repository', () => {
    const fetched = new Map([['/repo', 1_000]])
    expect(autoFetchDue(fetched, '/repo', 1_001)).toBe(false)
    expect(autoFetchDue(fetched, '/repo', 1_000 + AUTO_FETCH_INTERVAL_MS - 1)).toBe(false)
    expect(autoFetchDue(fetched, '/repo', 1_000 + AUTO_FETCH_INTERVAL_MS)).toBe(true)
  })

  it('keeps the interval of each repository apart', () => {
    const fetched = new Map([
      ['/one', 1_000],
      ['/two', 2_000]
    ])
    expect(autoFetchDue(fetched, '/one', 1_001)).toBe(false)
    expect(autoFetchDue(fetched, '/two', 1_001)).toBe(false)
    expect(autoFetchDue(fetched, '/one', 1_000 + AUTO_FETCH_INTERVAL_MS)).toBe(true)
  })
})
