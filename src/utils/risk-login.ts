import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

/**
 * Ecovacs' current password login and new-device check.
 *
 * On 2026-11-28 Ecovacs switched off the device-verification requests the
 * alpha library uses (`user/sendEmailVerifyCode` with `EMAIL_VERIFY_DEVICE`,
 * then `user/verifyDevice`). Both now answer `0003: Parameter error`, so an
 * account that Ecovacs wants to verify could no longer log in at all (#336,
 * upstream mrbungle64/ecovacs-deebot.js#610).
 *
 * The Ecovacs app now logs in like this (worked out for Home Assistant in
 * home-assistant/core#194725, and the same as upstream's draft fix in #609):
 *
 * 1. `v2 user/login2` with the account and the PLAIN password, both
 *    RSA-encrypted with the key from `common/getConfig`. A trusted device gets
 *    `uid` + `accessToken` straight back; a new one gets
 *    `loginResult: HIGH_RISK` and a `riskTicket`, inside a normal `0000` reply.
 * 2. `v1 user/sendEmailVerifyCode` with `verifyType: EMAIL_LOGIN_RISK_CHECK`
 *    emails the code and returns a `verifyId`.
 * 3. `v2 user/loginByRiskVerify` with the ticket, the `verifyId` and the code
 *    returns `uid` + `accessToken`.
 *
 * The `uid` + `accessToken` then go through the same `getAuthCode` →
 * `loginByItToken` exchange as before, which this leaves to the alpha library.
 *
 * Why here and not in the library: the upstream fix is an unmerged draft that
 * also changes `connect()` to take the plain password instead of its hash,
 * which breaks every other caller. We only need the four requests, and the
 * signing scheme is the library's own (`buildQueryList` and its app keys), so
 * this borrows those from the alpha instance the plugin already creates and
 * makes the requests itself. Once a library release has the new login, this
 * file can go.
 */

/** The Ecovacs app version these requests were captured from. */
export const RISK_LOGIN_APP_VERSION = '3.17.2'

const constants = require('@homebridge-plugins/ecovacs-deebot/alpha/library/constants.js')

/** Ecovacs' reply when a verification code is wrong or has expired. */
export class RiskCodeInvalid extends Error {}

export type RiskLoginResult
  = { kind: 'session', uid: string, accessToken: string }
    | { kind: 'risk', riskTicket: string }

type FetchLike = (url: string) => Promise<{ json: () => Promise<any> }>

export class RiskLogin {
  private publicKey: string | undefined

  /**
   * @param api - an alpha-library `EcoVacsAPI` instance, used for its meta
   *   object, request signing and the final token exchange
   * @param EcoVacsAPI - the alpha library's `EcoVacsAPI` class, for its static
   *   `md5` and `encryptWithPublicKey` helpers
   * @param fetchFn - the request function, replaceable in tests
   */
  constructor(
    private readonly api: any,
    private readonly EcoVacsAPI: any,
    private readonly fetchFn: FetchLike = (url: string) => fetch(url),
  ) {}

  /**
   * The new login is only known for the Ecovacs cloud outside China. Yeedi
   * accounts and Chinese accounts (which log in by mobile number) keep the
   * library's own login.
   */
  static applies(authDomain: string, countryCode: string): boolean {
    return authDomain === 'ecovacs.com' && countryCode?.toUpperCase() !== 'CN'
  }

  private meta(): Record<string, string> {
    return {
      ...this.api.getMetaObject(),
      country: String(this.api.country).toLowerCase(),
      appVersion: RISK_LOGIN_APP_VERSION,
    }
  }

  private async call(version: 'v1' | 'v2', endpoint: string, params: Record<string, string>): Promise<any> {
    const meta = this.meta()
    const now = Date.now() / 1000
    const requestParams: Record<string, any> = {
      ...params,
      requestId: this.EcoVacsAPI.md5(String(now)),
      authTimespan: Math.floor(now * 1000),
      authTimeZone: 'GMT-8',
    }
    // Signed over the meta object merged with the request params, with the
    // same app key and secret as the library's own login requests
    const query = this.api.buildQueryList(
      requestParams,
      {
        ...meta,
        ...requestParams,
      },
      constants.AUTH_USERLOGIN_AUTH_APPKEY,
      constants.AUTH_USERLOGIN_SECRET,
    )
    const base = `https://gl-${meta.country}-api.${this.api.authDomain}/${version}/private/${meta.country}/${meta.lang}/${meta.deviceId}/${meta.appCode}/${meta.appVersion}/${meta.channel}/${meta.deviceType}`
    const res = await this.fetchFn(`${base}/${endpoint}?${query}`)
    const body = await res.json()
    if (body?.code === '0000') {
      return body.data
    }
    if (body?.code === '1005' || body?.code === '1010') {
      throw new Error('Incorrect account id or password')
    }
    if (body?.code === '1012') {
      throw new RiskCodeInvalid(body.msg)
    }
    throw new Error(`Failure code ${body?.code}: ${body?.msg}`)
  }

  private async encrypt(text: string): Promise<string> {
    if (!this.publicKey) {
      const config = await this.call('v1', 'common/getConfig', { keys: 'PUBLIC.KEY.CONFIG' })
      const entry = Array.isArray(config)
        ? config.find(e => e?.key === 'PUBLIC.KEY.CONFIG')
        : undefined
      const key = entry
        ? JSON.parse(entry.value)?.publicKey
        : undefined
      if (!key) {
        throw new Error('Ecovacs did not return its login encryption key')
      }
      this.publicKey = key
    }
    return this.EcoVacsAPI.encryptWithPublicKey(text, this.publicKey)
  }

  /** Step 1: log in with the plain password. */
  async login(account: string, password: string): Promise<RiskLoginResult> {
    const data = await this.call('v2', 'user/login2', {
      encryptAccount: await this.encrypt(account),
      encryptPwd: await this.encrypt(password),
    })
    if (data?.loginResult === 'HIGH_RISK') {
      if (!data.riskTicket) {
        throw new Error('Ecovacs asked for verification but sent no risk ticket')
      }
      return { kind: 'risk', riskTicket: data.riskTicket }
    }
    // A wrong password comes inside a normal 0000 reply too. The text is the one
    // the library uses, so the plugin knows not to send that password again
    if (data?.loginResult === 'PASSWORD_ERROR') {
      throw new Error('Incorrect account id or password')
    }
    if (!data?.uid || !data?.accessToken) {
      throw new Error(`Unexpected Ecovacs login reply (missing uid or accessToken, loginResult: ${data?.loginResult})`)
    }
    return { kind: 'session', uid: data.uid, accessToken: data.accessToken }
  }

  /** Step 2: email a code to the account. Returns the `verifyId` for step 3. */
  async sendCode(account: string): Promise<string> {
    const data = await this.call('v1', 'user/sendEmailVerifyCode', {
      encryptEmail: await this.encrypt(account),
      verifyType: 'EMAIL_LOGIN_RISK_CHECK',
      supportChar: 'N',
      isForce: 'N',
    })
    if (!data?.verifyId) {
      throw new Error('Ecovacs sent no verifyId with the verification code')
    }
    return data.verifyId
  }

  /** Step 3: log in with the emailed code. */
  async verify(account: string, riskTicket: string, verifyId: string, code: string): Promise<{ uid: string, accessToken: string }> {
    const data = await this.call('v2', 'user/loginByRiskVerify', {
      riskTicket,
      encryptEmail: await this.encrypt(account),
      verifyId,
      verifyCode: code.trim(),
    })
    if (!data?.uid || !data?.accessToken) {
      throw new Error('Unexpected Ecovacs verification reply (missing uid or accessToken)')
    }
    return { uid: data.uid, accessToken: data.accessToken }
  }

  /** Swap the login token for a session token, on the alpha instance. */
  async finish(uid: string, accessToken: string): Promise<void> {
    this.api.uid = uid
    await this.api.completeLogin(accessToken)
  }
}
