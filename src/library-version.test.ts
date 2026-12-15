import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)

/**
 * Issue #161: the yeedi vac 2 pro (class aaxesz) only starts cleaning when it
 * is sent the newer V2 commands (clean_V2). The ecovacs-deebot library decides
 * this per model, and only its 0.9.6 betas list this model as V2. The older
 * 0.9.5 lists it as a V1 model, so the robot is sent the old 'clean' command,
 * which it ignores. The plugin's own fallback for unknown models does not help
 * here, because 0.9.5 does know the model - it just has the wrong command style.
 */
describe('ecovacs-deebot model list', () => {
  const tools = require('ecovacs-deebot/library/tools.js')

  it('treats the yeedi vac 2 pro (aaxesz) as a V2 model', () => {
    expect(tools.isKnownDevice('aaxesz')).toBe(true)
    expect(tools.getDeviceProperty('aaxesz', '950type_V2', false)).toBe(true)
  })
})

/**
 * The library's npm `latest` tag points at 0.9.5, a 2023 release. The betas
 * (0.9.6-beta.x) are newer, and are the ones with the current model list. So
 * an "update everything to latest" step moves this dependency backwards, which
 * is exactly how #161 came back in v8.2.4. Pinning the exact beta, with no ^ or
 * ~ in front, stops that from happening again without anyone noticing.
 */
describe('ecovacs-deebot dependency', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const range: string = pkg.dependencies['ecovacs-deebot']

  it('is pinned to an exact version, not a range', () => {
    expect(range).toMatch(/^\d+\.\d+\.\d+(?:-[\w.]+)?$/)
  })

  it('matches the version that is installed', () => {
    expect(require('ecovacs-deebot/package.json').version).toBe(range)
  })
})
