import platformLang from './lang-en.js'

/**
 * After a power cut Homebridge is often ready long before the router, so a
 * failed login at startup says little about the account. These decide whether
 * the setup is worth trying again, and how long to wait first.
 */

// Minutes to wait before each new try; the last one is used from then on.
// Nothing reaches Ecovacs while the network is down, so those can be close
// together. When Ecovacs did answer, every try can count as a login, and too
// many of those can lock an account
const NETWORK_WAITS = [1, 2, 5, 10, 15]
const ANSWERED_WAITS = [5, 10, 15, 30, 60]

const NETWORK_CODES = new Set([
  'EAI_AGAIN',
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTDOWN',
  'EHOSTUNREACH',
  'ENETDOWN',
  'ENETUNREACH',
  'ENOTFOUND',
  'EPIPE',
  'ETIMEDOUT',
])

// Trying again cannot help with these: the owner has to do something first,
// and a new try could email another code
const OWNER_MESSAGES: string[] = [
  platformLang.verifyCodeSent,
  platformLang.verifyCodeInvalid,
  platformLang.verifyStableFail,
]

/** Whether Ecovacs refused the account name or the password */
export function isWrongPassword(err: any): boolean {
  return /Incorrect account id or password|Failure code 10(?:05|10)\b/.test(String(err?.message))
}

/** Whether only the owner can solve this, so the setup must not be tried again */
export function needsOwner(err: any): boolean {
  return isWrongPassword(err) || OWNER_MESSAGES.includes(err?.message)
}

/** Whether the request got no answer at all, as opposed to a refusal by Ecovacs */
export function isNetworkError(err: any): boolean {
  if (!err || err.response) {
    return false
  }
  // axios sets the code on the error itself, and fetch on its cause
  return NETWORK_CODES.has(err.code) || NETWORK_CODES.has(err.cause?.code) || err.message === 'fetch failed'
}

/**
 * @param retries how many times the setup has been tried again already
 * @param err why the last try failed
 * @returns the minutes to wait before the next try
 */
export function setupRetryMinutes(retries: number, err: unknown): number {
  const waits = isNetworkError(err)
    ? NETWORK_WAITS
    : ANSWERED_WAITS
  return waits[Math.min(retries, waits.length - 1)]
}
