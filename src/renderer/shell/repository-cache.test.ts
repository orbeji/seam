// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest'
import { RepositoryCache } from './repository-cache'

describe('repository cache', () => {
  it('has nothing for a repository that was never read', () => {
    const cache = new RepositoryCache<string>()
    expect(cache.recall('/one')).toBeUndefined()
  })

  it('keeps each repository apart', () => {
    const cache = new RepositoryCache<string>()
    cache.remember('/one', 'first')
    cache.remember('/two', 'second')
    expect(cache.recall('/one')).toBe('first')
    expect(cache.recall('/two')).toBe('second')
    expect(cache.size).toBe(2)
  })

  it('replaces the state when the same repository is read again', () => {
    const cache = new RepositoryCache<string>()
    cache.remember('/one', 'old')
    cache.remember('/one', 'new')
    expect(cache.recall('/one')).toBe('new')
    expect(cache.size).toBe(1)
  })

  it('forgets a closed tab without touching the others', () => {
    const cache = new RepositoryCache<string>()
    cache.remember('/one', 'first')
    cache.remember('/two', 'second')
    cache.forget('/one')
    expect(cache.recall('/one')).toBeUndefined()
    expect(cache.recall('/two')).toBe('second')
    expect(cache.size).toBe(1)
  })
})
