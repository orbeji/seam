// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest'
import { reopenRepositories } from './reopen-list'

describe('reopenRepositories', () => {
  it('keeps the recent order, which is the order they were last opened', () => {
    expect(reopenRepositories(['/c', '/a', '/b'], [], [])).toEqual(['/c', '/a', '/b'])
  })

  it('leaves out repositories that already have a tab', () => {
    expect(reopenRepositories(['/c', '/a', '/b'], [], ['/a'])).toEqual(['/c', '/b'])
  })

  it('does not repeat a closed repository that is still in the recent list', () => {
    expect(reopenRepositories(['/c', '/a'], ['/a'], [])).toEqual(['/c', '/a'])
  })

  it('appends a closed repository that was removed from the recent list', () => {
    expect(reopenRepositories(['/c'], ['/a'], [])).toEqual(['/c', '/a'])
  })

  it('keeps a closed repository that was removed from recents out of the open tabs', () => {
    expect(reopenRepositories(['/c'], ['/a'], ['/a'])).toEqual(['/c'])
  })
})
