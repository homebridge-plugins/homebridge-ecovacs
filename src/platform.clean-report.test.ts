import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { EcovacsPlatform } from './platform.js'

describe('clean reports on a HomeKit (HAP) robot', () => {
  it('turns the Clean switch on for every cleaning type, and off for the rest', () => {
    const platform: any = Object.create(EcovacsPlatform.prototype)
    platform.hapChar = { On: 'On' }
    for (const [report, on] of [
      ['auto', true],
      ['spot_area', true],
      ['freeClean', true],
      ['entrust', true],
      ['qcClean', true],
      ['pause', false],
      ['returning', false],
      ['idle', false],
    ] as const) {
      const updateCharacteristic = vi.fn()
      const accessory = {
        context: {},
        getService: () => ({ updateCharacteristic }),
        log: vi.fn(),
        logDebug: vi.fn(),
        logWarn: vi.fn(),
      }
      platform.externalCleanUpdate(accessory, report)
      expect(updateCharacteristic, report).toHaveBeenCalledWith('On', on)
    }
  })
})

/** A robot with switches that keep their value, like the ones of Homebridge */
function makeRobot() {
  const shown: Record<string, boolean> = { 'Clean': false, 'Go Charge': false }
  const platform: any = Object.create(EcovacsPlatform.prototype)
  platform.hapChar = { On: 'On', ChargingState: 'ChargingState' }
  platform.hapServ = { Battery: 'Battery' }
  const accessory: any = {
    context: {
      commandSuffix: '',
      rawConfig: { motionDuration: 1 },
    },
    control: {
      is_ready: true,
      run: vi.fn(),
    },
    getService: (name: string) => ({
      getCharacteristic: () => ({ value: 0 }),
      updateCharacteristic: (characteristic: string, value: boolean) => {
        if (characteristic === 'On') {
          shown[name] = value
        }
      },
    }),
    log: vi.fn(),
    logDebug: vi.fn(),
    logWarn: vi.fn(),
  }
  // Homebridge sets the switch to what was tapped once the handler is done
  const tap = async (name: 'Clean' | 'Go Charge', value: boolean) => {
    const done = name === 'Clean'
      ? platform.internalCleanUpdate(accessory, value)
      : platform.internalChargeUpdate(accessory, value)
    await vi.advanceTimersByTimeAsync(1000)
    await done
    shown[name] = value
  }
  return { platform, accessory, shown, tap }
}

describe('when Home shows something else than the robot reports', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('switches Clean off again when the robot does not start and keeps reporting idle', async () => {
    const { platform, accessory, shown, tap } = makeRobot()
    platform.externalCleanUpdate(accessory, 'idle')
    await tap('Clean', true)

    vi.advanceTimersByTime(60_000)
    platform.externalCleanUpdate(accessory, 'idle')

    expect(shown.Clean).toBe(false)
  })

  it('switches Go Charge off again when the robot does not go', async () => {
    const { platform, accessory, shown, tap } = makeRobot()
    platform.externalChargeUpdate(accessory, 'idle')
    await tap('Go Charge', true)

    vi.advanceTimersByTime(60_000)
    platform.externalChargeUpdate(accessory, 'idle')

    expect(shown['Go Charge']).toBe(false)
  })

  it('shows the clean again when the robot carries on after an error', async () => {
    const { platform, accessory, shown } = makeRobot()
    platform.externalCleanUpdate(accessory, 'auto')
    await platform.externalErrorUpdate(accessory, 'Stuck: Robot is stuck')
    expect(shown.Clean).toBe(false)

    platform.externalCleanUpdate(accessory, 'auto')

    expect(shown.Clean).toBe(true)
  })

  it('is not switched back by an old report that arrives just after the tap', async () => {
    const { platform, accessory, shown, tap } = makeRobot()
    platform.externalCleanUpdate(accessory, 'idle')
    await tap('Clean', true)

    vi.advanceTimersByTime(2000)
    platform.externalCleanUpdate(accessory, 'idle')
    expect(shown.Clean).toBe(true)

    // a new report counts at once
    platform.externalCleanUpdate(accessory, 'auto')
    platform.externalCleanUpdate(accessory, 'idle')
    expect(shown.Clean).toBe(false)
  })

  it('logs a repeated report only once', () => {
    const { platform, accessory } = makeRobot()
    platform.externalCleanUpdate(accessory, 'idle')
    platform.externalCleanUpdate(accessory, 'idle')
    expect(accessory.log).toHaveBeenCalledTimes(1)
  })
})
