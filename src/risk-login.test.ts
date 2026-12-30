import { Buffer } from 'node:buffer'
import { constants as cryptoConstants, generateKeyPairSync, privateDecrypt } from 'node:crypto'
import { createRequire } from 'node:module'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { EcovacsPlatform } from './platform.js'
import platformLang from './utils/lang-en.js'

/**
 * Ecovacs' new login and new-device check (#336).
 *
 * Since 2026-11-28 the old device-verification requests answer
 * `0003: Parameter error`, so an account Ecovacs wanted to verify could not
 * log in at all. These tests run the real alpha library with the old requests
 * answering the way Ecovacs answers them now, and a fake of the new `v2`
 * login, so they fail on the old flow and pass on the new one.
 */

const require = createRequire(import.meta.url)
const alphaLib = require('@homebridge-plugins/ecovacs-deebot/alpha')

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const publicKeyB64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64')

function decrypt(b64: string): string {
  return privateDecrypt(
    { key: privateKey, padding: cryptoConstants.RSA_PKCS1_PADDING },
    Buffer.from(b64, 'base64'),
  ).toString('utf8')
}

interface Seen { path: string, params: URLSearchParams }

/** A fake of the Ecovacs login server as it behaves since 2026-11-28. */
function fakeEcovacs(opts: { trusted?: boolean } = {}) {
  const seen: Seen[] = []
  let tickets = 0
  let verifyIds = 0
  const fetchFn = vi.fn(async (href: string) => {
    const url = new URL(href)
    const params = url.searchParams
    seen.push({ path: url.pathname, params })
    let body: any = { code: '0003', msg: 'Parameter error. Please try again later.' }
    if (url.pathname.endsWith('/common/getConfig')) {
      body = {
        code: '0000',
        data: [
          {
            key: 'PUBLIC.KEY.CONFIG',
            value: JSON.stringify({ publicKey: publicKeyB64 }),
          },
        ],
      }
    } else if (url.pathname.startsWith('/v2/') && url.pathname.endsWith('/user/login2')) {
      tickets += 1
      body = opts.trusted
        ? {
            code: '0000',
            data: { uid: 'uid-1', accessToken: 'login-token' },
          }
        : {
            code: '0000',
            data: { loginResult: 'HIGH_RISK', loginRiskScene: 'NEW_DEVICE', riskTicket: `ticket-${tickets}` },
          }
    } else if (url.pathname.endsWith('/user/sendEmailVerifyCode') && params.get('verifyType') === 'EMAIL_LOGIN_RISK_CHECK') {
      verifyIds += 1
      body = {
        code: '0000',
        data: { verifyId: `verify-${verifyIds}` },
      }
    } else if (url.pathname.startsWith('/v2/') && url.pathname.endsWith('/user/loginByRiskVerify')) {
      body = params.get('riskTicket') === 'ticket-1' && params.get('verifyId') === 'verify-1' && params.get('verifyCode') === '123456'
        ? {
            code: '0000',
            data: { loginResult: 'SUCCESS', uid: 'uid-1', accessToken: 'login-token' },
          }
        : { code: '1012', msg: 'Verification code error' }
    }
    return {
      json: async () => body,
    }
  })
  return { fetchFn, seen }
}

function makePlatform(): any {
  const platform: any = Object.create(EcovacsPlatform.prototype)
  platform.log = Object.assign(vi.fn(), {
    warn: vi.fn(),
    debug: vi.fn(),
    debugWarn: vi.fn(),
  })
  platform.config = {
    username: 'owner@example.com',
    password: 'plain pw',
    countryCode: 'DE',
    useYeedi: false,
  }
  platform.api = {
    hap: {
      uuid: {
        generate: () => 'uuid',
      },
    },
  }
  platform.ecovacsAPI = {}
  platform.storageClientData = true
  const store = new Map<string, any>()
  platform.store = store
  platform.storageData = {
    getItem: vi.fn(async (key: string) => store.get(key)),
    setItem: vi.fn(async (key: string, value: any) => {
      store.set(key, value)
    }),
  }
  vi.spyOn(platform, 'scheduleSessionRefresh').mockReturnValue(undefined)
  return platform
}

let fake: ReturnType<typeof fakeEcovacs>

beforeEach(() => {
  const proto = alphaLib.EcoVacsAPI.prototype
  // The old login and verification requests, answering as Ecovacs does now:
  // the password login wants the device verified, and the old verification
  // requests are refused with 0003
  vi.spyOn(proto, 'callUserAuthApi').mockImplementation(function (this: any) {
    return this.handleAuthResponse({ code: '1013', msg: 'Please verify this device' })
  })
  vi.spyOn(proto, 'callVerificationApi').mockImplementation(function (this: any, endpoint: any) {
    if (endpoint === 'common/getConfig') {
      return Promise.resolve([
        {
          key: 'PUBLIC.KEY.CONFIG',
          value: JSON.stringify({ publicKey: publicKeyB64 }),
        },
      ])
    }
    return Promise.resolve().then(() => this.handleAuthResponse({ code: '0003', msg: 'Parameter error. Please try again later.' }))
  })
  // The token exchange after the login is unchanged and not under test
  vi.spyOn(proto, 'completeLogin').mockImplementation(async function (this: any, token: any) {
    this.user_access_token = `session-for-${token}`
    this.tokenExpiresAt = Date.now() + 7 * 24 * 60 * 60 * 1000
    return 'ready'
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function stubServer(opts: { trusted?: boolean } = {}) {
  fake = fakeEcovacs(opts)
  vi.stubGlobal('fetch', fake.fetchFn)
}

const sentCodes = () => fake.seen.filter(s => s.path.endsWith('/user/sendEmailVerifyCode'))

describe('logging in when Ecovacs wants the device verified (#336)', () => {
  it('emails a code through the new check, then logs in with it after a restart', async () => {
    stubServer()
    const platform = makePlatform()

    await expect(platform.loginViaAlphaLibrary()).rejects.toThrow(platformLang.verifyCodeSent)

    const login = fake.seen.find(s => s.path.startsWith('/v2/') && s.path.endsWith('/user/login2'))!
    expect(decrypt(login.params.get('encryptAccount')!)).toBe('owner@example.com')
    // the new login takes the plain password, not its md5 hash
    expect(decrypt(login.params.get('encryptPwd')!)).toBe('plain pw')
    expect(sentCodes()).toHaveLength(1)
    expect(platform.store.get('ecovacs_session')).toMatchObject({ riskTicket: 'ticket-1', verifyId: 'verify-1' })

    // the owner enters the emailed code and restarts
    platform.config.verificationCode = '123456'
    await platform.loginViaAlphaLibrary()

    expect(platform.ecovacsAPI.uid).toBe('uid-1')
    expect(platform.ecovacsAPI.user_access_token).toBe('session-for-login-token')
    expect(sentCodes()).toHaveLength(1)
    const saved = platform.store.get('ecovacs_session')
    expect(saved).toMatchObject({ uid: 'uid-1', usedCode: '123456' })
    expect(saved.riskTicket).toBeUndefined()
  })

  it('logs a trusted device straight in, without emailing anyone', async () => {
    stubServer({ trusted: true })
    const platform = makePlatform()

    await platform.loginViaAlphaLibrary()

    expect(platform.ecovacsAPI.user_access_token).toBe('session-for-login-token')
    expect(sentCodes()).toHaveLength(0)
  })

  it('asks for a new code when the entered one is wrong', async () => {
    stubServer()
    const platform = makePlatform()
    await expect(platform.loginViaAlphaLibrary()).rejects.toThrow(platformLang.verifyCodeSent)

    platform.config.verificationCode = '999999'
    await expect(platform.loginViaAlphaLibrary()).rejects.toThrow(platformLang.verifyCodeInvalid)

    expect(sentCodes()).toHaveLength(2)
    expect(platform.store.get('ecovacs_session')).toMatchObject({ riskTicket: 'ticket-2', verifyId: 'verify-2' })
  })

  it('does not resend a code that was already spent', async () => {
    stubServer({ trusted: true })
    const platform = makePlatform()
    platform.store.set('ecovacs_session', {
      account: platform.sessionAccountKey(),
      usedCode: '123456',
      riskTicket: 'ticket-1',
      verifyId: 'verify-1',
    })
    platform.config.verificationCode = '123456'

    await platform.loginViaAlphaLibrary()

    expect(fake.seen.some(s => s.path.endsWith('/user/loginByRiskVerify'))).toBe(false)
    expect(platform.ecovacsAPI.user_access_token).toBe('session-for-login-token')
  })
})

describe('the background session renewal on the new login', () => {
  it('renews a trusted device\'s session', async () => {
    stubServer({ trusted: true })
    const platform = makePlatform()

    await platform.quietSessionRefresh()

    expect(platform.ecovacsAPI.user_access_token).toBe('session-for-login-token')
  })

  it('never emails a code, and leaves the running session alone', async () => {
    vi.useFakeTimers()
    stubServer()
    const platform = makePlatform()
    platform.ecovacsAPI = { uid: 'old-uid', user_access_token: 'old-token' }

    await platform.quietSessionRefresh()

    expect(sentCodes()).toHaveLength(0)
    expect(platform.ecovacsAPI.user_access_token).toBe('old-token')
    expect(platform.sessionRefreshTimer).toBeDefined()
    clearTimeout(platform.sessionRefreshTimer)
    vi.useRealTimers()
  })
})

describe('renewing a session from the normal login', () => {
  it('goes over to the new login when Ecovacs no longer takes the old one', async () => {
    stubServer({ trusted: true })
    const platform = makePlatform()
    platform.normalLogin = true
    platform.createEcovacsAPI = () => ({
      connect: async () => Promise.reject(new Error('Failure code 1013: please update')),
    })

    await platform.quietSessionRefresh()

    expect(platform.ecovacsAPI.user_access_token).toBe('session-for-login-token')
    expect(sentCodes()).toHaveLength(0)
    expect(platform.normalLogin).toBe(false)
  })
})
