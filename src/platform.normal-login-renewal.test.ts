import { EcoVacsAPI } from '@homebridge-plugins/ecovacs-deebot'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { EcovacsPlatform } from './platform.js'
import platformLang from './utils/lang-en.js'

/**
 * A login token lasts about seven days, and the stable library puts the one it
 * got into each robot and never asks for another. After a normal login nothing
 * renewed it, so commands stopped working after a week.
 *
 * These run the real stable library, with only the requests to Ecovacs replaced.
 */

const DAY = 24 * 60 * 60 * 1000

let logins: number
let answer: { login?: string, last?: number | string }

beforeEach(() => {
  vi.useFakeTimers()
  logins = 0
  answer = { last: 7 * DAY }
  const proto: any = EcoVacsAPI.prototype
  vi.spyOn(proto, 'callUserAuthApi').mockImplementation(async (path: any) => {
    if (!path.startsWith('user/login')) {
      return { authCode: 'auth-code' }
    }
    logins += 1
    if (answer.login) {
      throw new Error(answer.login)
    }
    return { uid: 'login-uid', accessToken: 'access-token' }
  })
  vi.spyOn(proto, 'callPortalApi').mockImplementation(async () => ({
    token: `token-${logins}`,
    userId: 'uid',
    last: answer.last,
  }))
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** A platform that has logged in the normal way, with one robot running */
async function startUp() {
  const platform: any = Object.create(EcovacsPlatform.prototype)
  platform.log = Object.assign(vi.fn(), {
    debug: vi.fn(),
    warn: vi.fn(),
  })
  platform.config = { username: 'a@b.c', password: 'pw', countryCode: 'GB' }
  platform.api = {
    hap: {
      uuid: {
        generate: () => 'uuid',
      },
    },
  }
  platform.ecovacsAPI = platform.createEcovacsAPI?.() ?? new EcoVacsAPI('d'.repeat(32), 'GB', 'eu', 'ecovacs.com')
  platform.matterVacuumMap = new Map()
  await platform.performLogin()

  const control: any = platform.ecovacsAPI.getVacBot('uid', EcoVacsAPI.REALM, platform.ecovacsAPI.resource, platform.ecovacsAPI.user_access_token, {
    did: 'robot-1',
    class: 'yna5xi',
    resource: 'abcd',
    company: 'eco-ng',
  }, 'eu')
  platform.configureAccessory({
    UUID: 'robot-1',
    displayName: 'Deebot',
    getService: () => undefined,
    control,
  })
  const tokenSent = () => control.ecovacs.getAuthObject().token
  return { platform, tokenSent }
}

describe('the login session after a normal login', () => {
  it('is renewed before it expires, for the running robots too', async () => {
    const { platform, tokenSent } = await startUp()
    expect(tokenSent()).toBe('token-1')

    await vi.advanceTimersByTimeAsync(7 * DAY)

    expect(tokenSent()).toBe('token-2')
    expect(platform.ecovacsAPI.user_access_token).toBe('token-2')
    expect(logins).toBe(2)
  })

  it('goes on being renewed, once every six days', async () => {
    const { tokenSent } = await startUp()

    await vi.advanceTimersByTimeAsync(30 * DAY)

    expect(tokenSent()).toBe('token-6')
    expect(logins).toBe(6)
  })

  it('counts on a week when Ecovacs does not say how long it lasts', async () => {
    answer.last = ''
    const { tokenSent } = await startUp()

    await vi.advanceTimersByTimeAsync(7 * DAY)

    expect(tokenSent()).toBe('token-2')
  })

  it('keeps the session and tries later when a renewal fails', async () => {
    const { platform, tokenSent } = await startUp()
    answer.login = 'getaddrinfo ENOTFOUND'
    await vi.advanceTimersByTimeAsync(6 * DAY)
    expect(tokenSent()).toBe('token-1')
    expect(platform.ecovacsAPI.uid).toBe('uid')

    answer.login = undefined
    await vi.advanceTimersByTimeAsync(DAY / 2)
    expect(tokenSent()).toBe('token-3')
  })

  it('sends a password that is wrong only once', async () => {
    const { platform } = await startUp()
    answer.login = 'Incorrect account id or password'

    await vi.advanceTimersByTimeAsync(30 * DAY)

    expect(logins).toBe(2)
    expect(platform.log.warn).toHaveBeenCalledExactlyOnceWith('%s.', platformLang.sessionRenewPassword)
  })

  it('stops being renewed when Homebridge stops', async () => {
    const { platform } = await startUp()
    platform.pluginShutdown()
    await vi.advanceTimersByTimeAsync(30 * DAY)
    expect(logins).toBe(1)
  })
})
