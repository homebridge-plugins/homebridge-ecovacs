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
describe('model list of the library', () => {
  const tools = require('@homebridge-plugins/ecovacs-deebot/stable/library/tools.js')

  it('treats the yeedi vac 2 pro (aaxesz) as a V2 model', () => {
    expect(tools.isKnownDevice('aaxesz')).toBe(true)
    expect(tools.getDeviceProperty('aaxesz', '950type_V2', false)).toBe(true)
  })

  it('knows the DEEBOT T9+ and T9 Power (dj8zpr)', () => {
    expect(tools.isKnownDevice('dj8zpr')).toBe(true)
    expect(tools.getDeviceProperty('dj8zpr', '950type_V2', false)).toBe(true)
  })
})

/**
 * The library is our own copy of two versions of ecovacs-deebot. The copy in
 * `stable` has to stay at 0.9.6-beta.12 or newer: 0.9.5, which npm calls
 * `latest`, is from 2023 and has the wrong command style for some robots. That
 * is how #161 came back in v8.2.4. The exact version, with no ^ or ~ in front,
 * makes sure that a new copy is only used after a test with the plugin.
 */
describe('library dependency', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const range: string = pkg.dependencies['@homebridge-plugins/ecovacs-deebot']

  it('is pinned to an exact version, not a range', () => {
    expect(range).toMatch(/^\d+\.\d+\.\d+(?:-[\w.]+)?$/)
  })

  it('matches the version that is installed', () => {
    expect(require('@homebridge-plugins/ecovacs-deebot/package.json').version).toBe(range)
  })

  it('has the two versions of ecovacs-deebot that the plugin was made for', () => {
    expect(require('@homebridge-plugins/ecovacs-deebot/stable/package.json').version).toBe('0.9.6-beta.12')
    expect(require('@homebridge-plugins/ecovacs-deebot/alpha/package.json').version).toBe('1.0.0-alpha.26')
  })
})
