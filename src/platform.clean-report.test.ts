import { describe, expect, it, vi } from 'vitest'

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
