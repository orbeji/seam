// SPDX-License-Identifier: MIT

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createSampleRepositories, type SampleRepositories } from '../fixtures/sample-repositories'

/**
 * Moving between open repository tabs must not read the repository again from
 * scratch. The tab keeps the file the user had open, so switching away and back
 * shows that file at once while the fresh status read runs behind it.
 *
 * The recent list is seeded so the second repository can be opened from the
 * reopen menu; the native folder picker is out of Playwright's reach.
 */

const temporaries: string[] = []
let application: ElectronApplication
let page: Page
let samples: SampleRepositories

beforeAll(async () => {
  const base = mkdtempSync(join(tmpdir(), 'seam-e2e-tabs-'))
  temporaries.push(base)
  samples = await createSampleRepositories(base)

  const userData = mkdtempSync(join(tmpdir(), 'seam-e2e-tabs-user-'))
  temporaries.push(userData)
  writeFileSync(
    join(userData, 'recent-repositories.json'),
    `${JSON.stringify([samples.clean, samples.mixed])}\n`,
    'utf8'
  )

  application = await electron.launch({
    args: ['--no-sandbox', join(process.cwd(), 'out', 'main', 'index.js'), '--repo', samples.mixed],
    env: { ...process.env, SEAM_USER_DATA: userData, SEAM_HIDDEN_WINDOW: '1' } as Record<
      string,
      string
    >
  })
  page = await application.firstWindow()
  await page.waitForSelector('[data-testid=staged]')
})

afterAll(async () => {
  await application?.close()
  while (temporaries.length > 0) rmSync(temporaries.pop() ?? '', { recursive: true, force: true })
})

/** Polls a condition until it holds, so the test never races the renderer. */
async function waitFor(condition: () => Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    if (await condition()) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`Timed out waiting for ${what}`)
}

describe('switching repository tabs', () => {
  it('restores the open file and the lists from the cache', async () => {
    // Open one file of the first repository, so the tab has state worth keeping.
    const tracked = page
      .locator('[data-testid=unstaged] [data-testid=entry]')
      .filter({ hasText: 'tracked.txt' })
    await tracked.first().click()
    await page.waitForSelector('[data-testid=diff-path]')
    expect(await page.locator('[data-testid=diff-path]').innerText()).toBe('tracked.txt')

    // Open the second repository from the reopen menu, as a second tab.
    await page.click('[data-testid=repo-reopen]')
    await page.locator('[data-testid=repo-reopen-item]').first().click()
    await waitFor(
      async () => (await page.locator('[data-testid=repo-tab]').count()) === 2,
      'the second repository tab'
    )
    // The clean repository has no changes, so its work area is the empty state
    // once the read has finished.
    await page.waitForSelector('.workarea__empty')

    // Back to the first tab: its file and lists are on screen from the cache,
    // before the background read has had time to replace them.
    await page.locator('[data-testid=repo-tab]').filter({ hasText: 'mixed' }).click()
    const path = page.locator('[data-testid=diff-path]')
    await path.waitFor()
    expect(await path.innerText()).toBe('tracked.txt')
    expect(await page.locator('[data-testid=unstaged] [data-testid=entry]').count()).toBe(8)
  })
})
