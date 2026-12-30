import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { EcovacsPlatform } from './platform.js'
import platformLang from './utils/lang-en.js'
import { isNetworkError, setupRetryMinutes } from './utils/setup-retry.js'

/**
 * After a power cut Homebridge can be ready long before the router. The plugin
 * tried three times and then stayed off until somebody restarted Homebridge.
 */

const cloud = vi.hoisted(() => ({
  connect: vi.fn(),
  devices: vi.fn(),
}))

vi.mock('@homebridge-plugins/ecovacs-deebot', () => ({
  countries: {
    GB: { continent: 'EU' },
  },
  EcoVacsAPI: class {
    static getDeviceId() { return 'device' }
    static md5(text: string) { return `md5-${text}` }
    getVersion() { return '1' }
    connect(...args: unknown[]) { return cloud.connect(...args) }
    devices() { return cloud.devices() }
  },
}))

vi.mock('./utils/custom-chars.js', () => ({
  default: class {},
}))

vi.mock('./utils/functions.js', async importOriginal => ({
  ...await importOriginal<typeof import('./utils/functions.js')>(),
  sleep: vi.fn(async () => {}),
}))

// The fake clock does not wait for the disk: on a slow one, an hour went by while
// the plugin was still reading its saved session. So the session is kept in memory
vi.mock('node-persist', () => ({
  default: {
    create: () => {
      const items = new Map<string, unknown>()
      return {
        init: async () => {},
        getItem: async (key: string) => items.get(key),
        setItem: async (key: string, value: unknown) => {
          items.set(key, value)
        },
      }
    },
  },
}))

const MINUTE = 60 * 1000
const offline = () => Promise.reject(Object.assign(new Error('getaddrinfo ENOTFOUND gl-gb-api.ecovacs.com'), { code: 'ENOTFOUND' }))
const refuse = (message: string) => () => Promise.reject(new Error(message))

let storagePath: string

function makePlatform(): any {
  const platform: any = Object.create(EcovacsPlatform.prototype)
  platform.log = Object.assign(vi.fn(), {
    debug: vi.fn(),
    warn: vi.fn(),
  })
  platform.api = {
    user: {
      storagePath: () => storagePath,
    },
    hap: {
      uuid: {
        generate: () => 'uuid',
      },
    },
  }
  platform.config = { username: 'a@b.c', password: 'pw', countryCode: 'GB' }
  platform.matterVacuumMap = new Map()
  platform.initialiseDevice = vi.fn()
  return platform
}

function said(platform: any, text: string) {
  return [
    ...platform.log.mock.calls,
    ...platform.log.warn.mock.calls,
  ].some(args => args.includes(text))
}

describe('starting without a connection to Ecovacs', () => {
  beforeEach(async () => {
    storagePath = await mkdtemp(join(tmpdir(), 'ecovacs-'))
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'Date'],
    })
    cloud.connect.mockReset().mockResolvedValue('ready')
    cloud.devices.mockReset().mockResolvedValue([
      { did: 'robot-1' },
    ])
  })

  afterEach(async () => {
    vi.useRealTimers()
    await rm(storagePath, { recursive: true, force: true })
  })

  it('sets the robots up by itself once the internet is back', async () => {
    const platform = makePlatform()
    cloud.connect.mockImplementation(offline)

    await platform.pluginSetup()
    await vi.advanceTimersByTimeAsync(60 * MINUTE)
    expect(platform.initialiseDevice).not.toHaveBeenCalled()
    expect(said(platform, platformLang.disabling)).toBe(false)

    cloud.connect.mockResolvedValue('ready')
    await vi.advanceTimersByTimeAsync(15 * MINUTE)
    expect(platform.initialiseDevice).toHaveBeenCalledExactlyOnceWith({ did: 'robot-1' })
    expect(said(platform, platformLang.complete)).toBe(true)

    // and then it is done
    await vi.advanceTimersByTimeAsync(24 * 60 * MINUTE)
    expect(platform.initialiseDevice).toHaveBeenCalledTimes(1)
  })

  it.each([
    'Incorrect account id or password',
    'Failure code 1005: wrong',
    platformLang.verifyCodeSent,
    platformLang.verifyCodeInvalid,
    platformLang.verifyStableFail,
  ])('does not try again when the owner has to do something: %s', async (message) => {
    const platform = makePlatform()
    cloud.connect.mockImplementation(refuse(message))

    await platform.pluginSetup()
    expect(said(platform, platformLang.disabling)).toBe(true)
    const attempts = cloud.connect.mock.calls.length

    await vi.advanceTimersByTimeAsync(24 * 60 * MINUTE)
    expect(cloud.connect).toHaveBeenCalledTimes(attempts)
  })

  it('sends a wrong password once, not three times', async () => {
    cloud.connect.mockImplementation(refuse('Incorrect account id or password'))
    await makePlatform().pluginSetup()
    expect(cloud.connect).toHaveBeenCalledTimes(1)
  })

  it('asks for few logins when Ecovacs answers with an error', async () => {
    cloud.connect.mockImplementation(refuse('Failure code 1300: connect to it server error'))
    await makePlatform().pluginSetup()
    await vi.advanceTimersByTimeAsync(24 * 60 * MINUTE)
    // three at the start, then 5, 10, 15 and 30 minutes apart, and then hourly
    expect(cloud.connect.mock.calls.length).toBeLessThanOrEqual(3 + 4 + 24)
  })

  it('does not log in again when only the device list failed', async () => {
    const platform = makePlatform()
    cloud.devices.mockImplementation(offline)
    await platform.pluginSetup()
    await vi.advanceTimersByTimeAsync(60 * MINUTE)

    cloud.devices.mockResolvedValue([
      { did: 'robot-1' },
    ])
    await vi.advanceTimersByTimeAsync(15 * MINUTE)

    expect(platform.initialiseDevice).toHaveBeenCalledTimes(1)
    expect(cloud.connect).toHaveBeenCalledTimes(1)
  })

  it('stops trying when Homebridge stops', async () => {
    const platform = makePlatform()
    cloud.connect.mockImplementation(offline)
    await platform.pluginSetup()
    const attempts = cloud.connect.mock.calls.length

    platform.pluginShutdown()
    await vi.advanceTimersByTimeAsync(60 * MINUTE)

    expect(cloud.connect).toHaveBeenCalledTimes(attempts)
  })
})

describe('how long to wait', () => {
  it('waits longer each time, and longest when Ecovacs did answer', () => {
    const down = { code: 'ENOTFOUND' }
    expect([0, 1, 2, 3, 4, 5, 99].map(n => setupRetryMinutes(n, down))).toEqual([1, 2, 5, 10, 15, 15, 15])
    expect([0, 1, 2, 3, 4, 5, 99].map(n => setupRetryMinutes(n, new Error('no')))).toEqual([5, 10, 15, 30, 60, 60, 60])
  })

  it('knows a missing network in the errors of axios and of fetch', () => {
    expect(isNetworkError(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }))).toBe(true)
    expect(isNetworkError(new TypeError('fetch failed', {
      cause: { code: 'EAI_AGAIN' },
    }))).toBe(true)
    expect(isNetworkError(Object.assign(new Error('x'), {
      code: 'ERR_BAD_RESPONSE',
      response: { status: 503 },
    }))).toBe(false)
    expect(isNetworkError(new Error('Failure code 1300'))).toBe(false)
    expect(isNetworkError(undefined)).toBe(false)
  })
})
