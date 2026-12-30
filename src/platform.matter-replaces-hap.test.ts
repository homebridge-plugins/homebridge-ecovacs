import { EventEmitter } from 'node:events'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import { EcovacsPlatform } from './platform.js'
import platformLang from './utils/lang-en.js'

/**
 * Removing the HomeKit accessory takes its room and automations with it. It was
 * removed before the Matter vacuum was published, so when that failed there was
 * no vacuum in Home at all. Homebridge only logs such a failure.
 */

let order: string[]

function makePlatform(failing: string[]): any {
  const published = new Set<string>()
  const platform: any = Object.create(EcovacsPlatform.prototype)
  platform.log = Object.assign(vi.fn(), {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  })
  platform.config = { countryCode: 'GB' }
  platform.deviceConf = {}
  platform.ignoredDevices = []
  platform.matterVacuumMap = new Map()
  platform.ecovacsAPI = {
    getVacBot: () => Object.assign(new EventEmitter(), {
      deviceClass: 'yna5xi',
      deviceModel: 'DEEBOT',
      isKnownDevice: () => true,
      is950type: () => true,
      is950type_V2: () => false,
      run: vi.fn(),
      connect: vi.fn(),
    }),
  }
  platform.api = {
    isMatterAvailable: () => true,
    isMatterEnabled: () => true,
    hap: {
      uuid: {
        generate: (id: string) => `hap-${id}`,
      },
    },
    unregisterPlatformAccessories: vi.fn((_plugin, _platform, [accessory]) => {
      order.push(`removed ${accessory.UUID}`)
    }),
    matter: {
      uuid: {
        generate: (id: string) => `matter-${id}`,
      },
      deviceTypes: { RoboticVacuumCleaner: {} },
      registerPlatformAccessories: vi.fn(async (_plugin, _platform, accessories) => {
        for (const { UUID } of accessories) {
          if (!failing.some(did => UUID.endsWith(did))) {
            published.add(UUID)
            order.push(`published ${UUID}`)
          }
        }
      }),
      updateAccessoryState: vi.fn(async () => {}),
      getAccessoryState: vi.fn(async (uuid: string) => published.has(uuid)
        ? { currentMode: 0 }
        : undefined),
    },
  }
  for (const did of ['one', 'two']) {
    platform.configureAccessory({
      UUID: `hap-${did}`,
      displayName: did,
      getService: () => undefined,
    })
  }
  return platform
}

const devices = ['one', 'two'].map(did => ({ did, nick: did, company: 'eco-ng' }))

function warned(platform: any, name: string, text: string) {
  return platform.log.warn.mock.calls.some((args: string[]) => args.includes(name) && args.includes(text))
}

describe('turning on Matter for robots that are in Home already', () => {
  beforeEach(() => {
    order = []
    vi.useFakeTimers()
    return () => {
      vi.useRealTimers()
    }
  })

  it('removes the HomeKit accessory after the Matter vacuum is published, and says so', async () => {
    const platform = makePlatform([])
    await platform.setUpDevices(devices)

    expect(order).toEqual([
      'published matter-ecovacs-one',
      'published matter-ecovacs-two',
      'removed hap-one',
      'removed hap-two',
    ])
    expect(warned(platform, 'one', platformLang.matterReplaces)).toBe(true)
  })

  it('keeps the HomeKit accessory of a robot that Matter could not publish', async () => {
    const platform = makePlatform(['two'])
    await platform.setUpDevices(devices)

    expect(order).toEqual(['published matter-ecovacs-one', 'removed hap-one'])
    expect(warned(platform, 'two', platformLang.matterNotPublished)).toBe(true)
  })

  it('keeps them all when Homebridge refuses the registration', async () => {
    const platform = makePlatform([])
    platform.api.matter.registerPlatformAccessories.mockRejectedValue(new Error('Matter is not enabled'))

    await expect(platform.setUpDevices(devices)).rejects.toThrow('Matter is not enabled')

    expect(order).toEqual([])
  })
})
