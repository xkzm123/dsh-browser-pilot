/**
 * Playwright config for the real-Chromium acceptance suite.
 *
 * The suite drives the actual MV3 extension through the actual bridge server:
 * nothing here is mocked, which is the whole point (tests/ fakes `chrome.*`).
 *
 * Channels:
 *   E2E_CHANNEL=msedge (default) | chrome | chromium | <any Playwright channel>
 *   When E2E_CHANNEL is unset, fixtures.js tries msedge first and chrome second.
 *
 * Headless:
 *   E2E_HEADLESS=1 runs the new headless mode. Unpacked extensions do load
 *   there (verified on Edge 158), but headed stays the default because a
 *   developer debugging a failure needs to see the window.
 *
 * No webServer: the bridge server is started in-process by fixtures.js so the
 * suite owns its port, its token and its teardown.
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'playwright/test'

const here = path.dirname(fileURLToPath(import.meta.url))

/** Channel requested on the command line, if any. */
const requestedChannel = process.env.E2E_CHANNEL || ''
/** What `use.channel` advertises; fixtures.js does the launch + fallback. */
const channel = requestedChannel || 'msedge'
/** Opt-in headless. */
const headless = process.env.E2E_HEADLESS === '1'

export default defineConfig({
  testDir: here,
  // Only *.spec.js is a test; fixtures.js and this config are not.
  testMatch: /.*\.spec\.m?js$/,
  testIgnore: /[\\/]\.artifacts[\\/]/,

  // The extension is a singleton per profile: one profile, one worker, one
  // bridge server. Parallel workers would fight over the same extension id.
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: Boolean(process.env.CI),

  // A chain of 5-6 bridge round trips per test; the slow MV3 test raises its
  // own budget with test.slow().
  timeout: 90_000,
  expect: { timeout: 15_000 },

  reporter: [['list']],
  outputDir: path.join(here, '.artifacts'),

  use: {
    channel,
    headless,
    // The tests barely use Playwright's page API, but failure screenshots of
    // the fixture page are cheap and make a red run readable.
    screenshot: 'only-on-failure',
    trace: 'off',
  },

  metadata: {
    channel,
    headless,
    slowTestSkipped: process.env.E2E_SKIP_SLOW === '1',
  },
})
