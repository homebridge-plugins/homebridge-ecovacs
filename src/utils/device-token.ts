/**
 * Give a robot that is already running the renewed login token.
 *
 * The ecovacs-deebot library copies the token into each robot when it is
 * created, and sends that copy with every command. Without this, a robot kept
 * using the old token after a renewal, and stopped taking commands once the
 * old token expired.
 *
 * An open connection is left as it is, so a clean under way is not disturbed.
 * Only one that the library has closed is opened again. The library does that
 * when Ecovacs refuses the token, and leaves `is_ready` true, whereas a
 * disconnect asked for by the plugin sets it to false.
 *
 * @param control the library's robot object
 * @param token the renewed access token
 * @returns whether the connection had to be opened again
 */
export function renewDeviceToken(control: any, token: string): boolean {
  if (!control?.ecovacs) {
    return false
  }
  control.user_access_token = token
  control.ecovacs.secret = token

  // Older robots use XMPP, which has no client here: they send the token only
  // when they connect, so there is nothing more to do for them
  const client = control.ecovacs.client
  if (!client?.options) {
    return false
  }
  // Used the next time the MQTT client reconnects by itself
  client.options.password = token
  if (control.is_ready && client.disconnecting) {
    client.reconnect()
    return true
  }
  return false
}

// What Ecovacs normally gives, for when a login does not say
const USUAL_VALIDITY_MS = 7 * 24 * 60 * 60 * 1000

/**
 * Make a stable-library `EcoVacsAPI` keep when its login token expires, as
 * `tokenExpiresAt`. Ecovacs says how long the token is valid in the last reply
 * of the login, but only the alpha library keeps that; the stable one drops it.
 */
export function keepTokenExpiry<T>(ecovacsAPI: T): T & { tokenExpiresAt?: number } {
  const api: any = ecovacsAPI
  const loginByItToken = api.callUserApiLoginByItToken
  api.callUserApiLoginByItToken = async function () {
    const result = await loginByItToken.call(api)
    const validity = Number(result?.last)
    api.tokenExpiresAt = Date.now() + (validity > 0
      ? validity
      : USUAL_VALIDITY_MS)
    return result
  }
  return api
}
