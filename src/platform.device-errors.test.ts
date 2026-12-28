import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { EcovacsPlatform } from './platform.js'

function makeAccessory(errorCode?: string) {
  const services: Record<string, { updateCharacteristic: ReturnType<typeof vi.fn> }> = {
    'Attention': {
      updateCharacteristic: vi.fn(),
    },
    'Clean': {
      updateCharacteristic: vi.fn(),
    },
    'Go Charge': {
      updateCharacteristic: vi.fn(),
    },
  }
  return {
    services,
    control: { errorCode },
    context: {
      lastMsg: '',
      rawConfig: { motionDuration: 30 },
    } as any,
    getService: (name: string) => services[name],
    log: vi.fn(),
    logDebug: vi.fn(),
    logWarn: vi.fn(),
  }
}

function makePlatform(): any {
  const platform: any = Object.create(EcovacsPlatform.prototype)
  platform.hapChar = { MotionDetected: 'MotionDetected', On: 'On' }
  return platform
}

describe('errors on a HomeKit (HAP) robot', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('does not raise the attention sensor or turn Clean off for news that is not a fault', async () => {
    for (const [code, text, warnings] of [
      ['-3', 'Error parsing response data', 0],
      ['1021', 'Cleaning complete', 0],
      ['500', 'Request Timeout (command \'getBattery\')', 0],
      ['-1', 'Received error message: MQTT server is offline or not reachable', 1],
    ] as const) {
      const accessory = makeAccessory(code)
      await makePlatform().externalErrorUpdate(accessory, text)
      for (const service of Object.values(accessory.services)) {
        expect(service.updateCharacteristic).not.toHaveBeenCalled()
      }
      expect(accessory.logWarn).toHaveBeenCalledTimes(warnings)
    }
  })

  it('shows a real fault, and shows it again when it comes back after being cleared', async () => {
    const platform = makePlatform()
    const accessory = makeAccessory()
    const attention = accessory.services.Attention.updateCharacteristic

    await platform.externalErrorUpdate(accessory, 'Stuck: Robot is stuck')
    expect(attention).toHaveBeenLastCalledWith('MotionDetected', true)
    expect(accessory.services.Clean.updateCharacteristic).toHaveBeenCalledWith('On', false)
    vi.advanceTimersByTime(30_000)
    expect(attention).toHaveBeenLastCalledWith('MotionDetected', false)

    await platform.externalErrorUpdate(accessory, 'Error parsing response data')
    expect(attention).toHaveBeenLastCalledWith('MotionDetected', false)

    await platform.externalErrorUpdate(accessory, 'Stuck: Robot is stuck')
    expect(attention).toHaveBeenLastCalledWith('MotionDetected', true)
  })
})
