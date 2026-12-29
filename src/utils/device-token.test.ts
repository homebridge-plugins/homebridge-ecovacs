import { EcoVacsAPI } from '@homebridge-plugins/ecovacs-deebot'
import { describe, expect, it, vi } from 'vitest'

import { renewDeviceToken } from './device-token.js'

// A robot built by the real library, so a renamed field there fails here
function makeControl(isReady: boolean, disconnecting: boolean): any {
  const api: any = new EcoVacsAPI(EcoVacsAPI.getDeviceId('test'), 'GB', 'eu', 'ecovacs.com')
  const control: any = api.getVacBot('uid', EcoVacsAPI.REALM, api.resource, 'old-token', {
    did: 'robot-1',
    class: 'yna5xi',
    resource: 'abcd',
    company: 'eco-ng',
  }, 'eu')
  control.is_ready = isReady
  control.ecovacs.client = {
    options: { password: 'old-token' },
    disconnecting,
    reconnect: vi.fn(),
  }
  return control
}

describe('giving a running robot the renewed token', () => {
  it('sends the new token with commands, and leaves an open connection alone', () => {
    const control = makeControl(true, false)
    expect(control.ecovacs.getAuthObject().token).toBe('old-token')

    expect(renewDeviceToken(control, 'new-token')).toBe(false)

    expect(control.ecovacs.getAuthObject().token).toBe('new-token')
    expect(control.user_access_token).toBe('new-token')
    // for the next time the connection drops and comes back by itself
    expect(control.ecovacs.client.options.password).toBe('new-token')
    expect(control.ecovacs.client.reconnect).not.toHaveBeenCalled()
  })

  it('connects again when the library closed the connection over the old token', () => {
    const control = makeControl(true, true)

    expect(renewDeviceToken(control, 'new-token')).toBe(true)

    expect(control.ecovacs.client.reconnect).toHaveBeenCalledTimes(1)
  })

  it('does not reopen a connection the plugin itself closed', () => {
    const control = makeControl(false, true)

    expect(renewDeviceToken(control, 'new-token')).toBe(false)

    expect(control.ecovacs.client.reconnect).not.toHaveBeenCalled()
  })

  it('copes with a robot that has no connection yet, or none it can reopen', () => {
    expect(renewDeviceToken(undefined, 'new-token')).toBe(false)
    const control = makeControl(true, false)
    delete control.ecovacs.client
    expect(renewDeviceToken(control, 'new-token')).toBe(false)
    expect(control.ecovacs.secret).toBe('new-token')
  })
})
