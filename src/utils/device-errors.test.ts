import { createRequire } from 'node:module'

import { EcoVacsAPI } from '@homebridge-plugins/ecovacs-deebot'
import { describe, expect, it } from 'vitest'

import { harmlessError, isCanvasMissing } from './device-errors.js'

// What the real library sends as 'Error', with the code it holds at that moment
async function libraryError(send: (ecovacs: any) => unknown): Promise<[string, string]> {
  const api: any = new EcoVacsAPI(EcoVacsAPI.getDeviceId('test'), 'GB', 'eu', 'ecovacs.com')
  const control: any = api.getVacBot('uid', EcoVacsAPI.REALM, api.resource, 'token', {
    did: 'robot-1',
    class: 'yna5xi',
    resource: 'abcd',
    company: 'eco-ng',
  }, 'eu')
  let seen: [string, string] | undefined
  control.on('Error', (err: string) => {
    seen = [err, control.errorCode]
  })
  await send(control.ecovacs)
  return seen!
}

describe('a map that cannot be drawn', () => {
  it('knows that the canvas module is not installed, or not built', () => {
    let missing: unknown
    try {
      createRequire(import.meta.url)('canvas')
    } catch (err) {
      missing = err
    }
    expect(isCanvasMissing(missing)).toBe(true)
    expect(isCanvasMissing('Error: Cannot find module \'../build/Release/canvas.node\'')).toBe(true)
    expect(isCanvasMissing('Main brush stuck')).toBe(false)
  })
})

describe('errors that are not a fault of the robot', () => {
  it('knows a robot clearing its errors, and a finished clean', async () => {
    const cleared = await libraryError(ecovacs => ecovacs.handleMessagePayload('onError', { code: [] }))
    expect(cleared[1]).toBe('-3')
    expect(harmlessError(...cleared)).toBe('cleared')

    const complete = await libraryError(ecovacs => ecovacs.handleMessagePayload('onError', {
      code: [1021],
    }))
    expect(harmlessError(...complete)).toBe('cleared')

    // by the text alone, and by the code alone
    expect(harmlessError('Error parsing response data')).toBe('cleared')
    expect(harmlessError('some new wording', '-3')).toBe('cleared')
  })

  it('knows a dropped connection', async () => {
    for (const message of [
      'MQTT server is offline or not reachable',
      'MQTT client received disconnect event',
      'MQTT client error: connect ECONNREFUSED 127.0.0.1:8883',
      'MQTT client error: read ECONNRESET',
      'MQTT client error: getaddrinfo ENOTFOUND mq-eu.ecouser.net',
      'MQTT client error: connect ETIMEDOUT 127.0.0.1:8883',
    ]) {
      expect(harmlessError(...await libraryError(ecovacs => ecovacs.emitNetworkError(message)))).toBe('offline')
    }
  })

  it('knows a status query without an answer, but not a failed command', async () => {
    const failed = (command: string) => libraryError(ecovacs => ecovacs.emitNetworkError('Request failed with status code 502', command))
    expect(harmlessError(...await failed('getBattery'))).toBe('unanswered')
    expect(harmlessError(...await failed('clean_V2'))).toBeUndefined()
    expect(harmlessError('Request Timeout (command \'getBattery\')', '500')).toBe('unanswered')
    expect(harmlessError('Request Timeout (command \'clean_V2\')', '500')).toBeUndefined()
  })

  it('leaves real faults alone', async () => {
    expect(harmlessError(...await libraryError(ecovacs => ecovacs.handleMessagePayload('onError', {
      code: [105],
    })))).toBeUndefined()
    expect(harmlessError('Recipient unavailable', '404')).toBeUndefined()
    expect(harmlessError('RequestOAuthError: Authentication error', '3')).toBeUndefined()
    expect(harmlessError('Received error message: MQTT client error: Connection refused: Not authorized', '-1')).toBeUndefined()
  })
})
