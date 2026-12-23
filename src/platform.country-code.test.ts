import { describe, expect, it, vi } from 'vitest'

import { EcovacsPlatform } from './platform.js'

function startWith(countryCode: string) {
  const log: any = Object.assign(vi.fn(), {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  })
  const api: any = {
    versionGreaterOrEqual: () => true,
    serverVersion: '2.0.0',
    hap: {
      HAPLibraryVersion: () => '2.0.0',
    },
    on: vi.fn(),
  }
  const config: any = {
    platform: 'Deebot',
    username: 'user',
    password: 'pass',
    countryCode,
  }
  const platform: any = new EcovacsPlatform(log, config, api)
  const warnings = log.warn.mock.calls.map(([format, ...args]: string[]) =>
    args.reduce((line, arg) => line.replace('%s', arg), format))
  return { api, platform, warnings }
}

// Someone in the USA only saw "Invalid country code" in the log, and could not
// tell what the plugin wanted instead (#342)
describe('the country code', () => {
  it.each(['USA', 'United States', '1'])('says what to enter instead of %s', (countryCode) => {
    const { api, warnings } = startWith(countryCode)

    expect(warnings).toContain('***** Disabling plugin. *****')
    expect(warnings).toContain(
      '***** Invalid country code, use the two letters for your country, for example US. *****',
    )
    expect(api.on).not.toHaveBeenCalled()
  })

  it.each(['US', 'us', ' US '])('accepts "%s"', (countryCode) => {
    const { api, platform, warnings } = startWith(countryCode)

    expect(warnings).toEqual([])
    expect(platform.config.countryCode).toBe('US')
    expect(api.on).toHaveBeenCalledWith('didFinishLaunching', expect.any(Function))
  })
})
