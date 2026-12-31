import { openPage } from '@bwp91/plugin-ui-kit/testing'
import { afterEach, describe, expect, it, vi } from 'vitest'

import ui from './main.js'
import sample, { matterRobots } from './sample.js'

const MARK = '<img src=x onerror=alert(1)>'

afterEach(() => {
  document.body.innerHTML = ''
  vi.useRealTimers()
})

function open(data = {}) {
  return openPage(ui, {
    ...sample,
    ...data,
  }, 'Deebot')
}

async function openMatter(robots: () => any = () => matterRobots, reset: (body: any) => any = () => ({ success: true })) {
  const opened = await open({
    requests: {
      '/getMatterCommissioning': robots,
      '/isMatterActive': () => ({ active: true }),
      '/resetMatterDevice': reset,
    },
  })
  await opened.click('My Devices')
  return opened
}

describe('the settings page', () => {
  it('keeps all settings as they were when a user looks around and saves', async () => {
    const { click, host } = await open()
    for (const { label } of [...ui.tabs, ui.tabs[0]]) {
      await click(label)
    }
    expect(host.save()).toEqual([
      { platform: 'Deebot', ...sample.config },
    ])
  })

  it('gives a new user the first settings', async () => {
    const { click, host, text } = await open({ config: undefined })
    expect(text()).toContain('Enter your Ecovacs username, password and region')
    await click('Continue →')
    expect(host.isFormShown).toBe(true)
    expect(host.save()).toEqual([
      { platform: 'Deebot', name: 'Deebot' },
    ])
  })
})

describe('the homekit devices', () => {
  it('show their details', async () => {
    const { choose, click, text } = await open()
    await click('My Devices')
    await choose('Device', 'Upstairs')
    expect(text()).toContain('Device IDE0000001')
    expect(text()).toContain('StatusOnline')
    expect(text()).toContain('ModelDEEBOT T20 OMNI')
    expect(text()).toContain('Manufacturereco-ng')
    expect(text()).toContain('Class (Resource)p1jij8 (abcd)')
    expect(text()).toContain('IP Address192.168.1.20')
    expect(text()).toContain('MAC AddressAA:BB:CC:00:11:22')
  })

  it('are also there when the server does not say if matter is used', async () => {
    const { click, text } = await open({ requests: {} })
    await click('My Devices')
    expect(text()).toContain('Device IDE0000002')
  })

  it('show what a robot says about itself as text', async () => {
    const { click, page, text } = await open({
      accessories: [
        {
          UUID: '1',
          displayName: `name ${MARK}`,
          context: { ecoDeviceId: `id ${MARK}`, ecoImage: `"${MARK}`, macAddress: `mac ${MARK}` },
        },
      ],
    })
    await click('My Devices')
    expect(text()).toContain(`id ${MARK}`)
    expect(text()).toContain(`mac ${MARK}`)
    expect(page.find('[onerror]').exists()).toBe(false)
    expect(page.find('img.uk-picture').attributes('src')).toBe(`"${MARK}`)
  })

  it('go into devices with their name, and hide with ignoreDevice', async () => {
    const { choose, click, host } = await open()
    await click('My Devices')
    await choose('Device', 'Downstairs')
    await click('Hide this device from Apple Home')
    expect(host.save()).toEqual([
      {
        platform: 'Deebot',
        ...sample.config,
        devices: [
          ...sample.config.devices,
          { label: 'Downstairs', deviceId: 'E0000002', ignoreDevice: true },
        ],
      },
    ])
  })

  it('are found when there is a space in the id in the settings, as the platform takes spaces out', async () => {
    const { choose, click } = await open({
      config: {
        ...sample.config,
        devices: [
          { deviceId: ' E000 0002' },
        ],
      },
    })
    await click('My Devices')
    await choose('Device', 'Downstairs')
    await click('Remove this device from the config')
  })

  it('are not found with small letters in the id, as the platform does not find them either', async () => {
    const { choose, click, text } = await open({
      config: {
        ...sample.config,
        devices: [
          { deviceId: 'e0000002' },
        ],
      },
    })
    await click('My Devices')
    await choose('Device', 'Downstairs')
    expect(text()).toContain('Add This Device')
  })

  it('are really gone after Remove All Devices and Save', async () => {
    const { click, host } = await open()
    await click('My Devices')
    await click('Remove all devices from the config')
    await click('Confirm: Remove all devices from the config')
    expect(host.save()).toEqual([
      { platform: 'Deebot', ...sample.config, devices: undefined },
    ])
    expect(host.saved[0]).not.toHaveProperty('devices')
  })
})

describe('the matter robots', () => {
  it('show how to pair a robot, and how to repair the pairing of another', async () => {
    const { choose, page, text } = await openMatter()
    expect(text()).toContain('PairingPaired')
    expect(text()).toContain('Fabrics2')
    expect(text()).toContain('Seeing "Fabric not found" errors')
    expect(page.find('img[alt^="Matter QR code"]').exists()).toBe(false)
    await choose('Device', 'Downstairs')
    expect(text()).toContain('PairingNot Paired')
    expect(text()).toContain('Pairing Code12345678901')
    expect(text()).not.toContain('Fabric')
    const picture = page.find('img[alt^="Matter QR code"]')
    expect(decodeURIComponent(picture.attributes('src')!)).toBe(`data:image/svg+xml,${matterRobots[1].qrSvg}`)
    expect(picture.attributes('alt')).toBe('Matter QR code of Downstairs')
    expect(text()).not.toContain('Add All Devices')
  })

  it('say when there is no QR code yet, no robot, or an error', async () => {
    const withoutCode = await openMatter(() => [
      { ...matterRobots[1], qrSvg: null },
    ])
    expect(withoutCode.text()).toContain('The QR code is not available yet')
    const without = await openMatter(() => [])
    expect(without.text()).toContain('Your devices appear here after Homebridge restarts with Use Matter enabled.')
    const broken = await openMatter(() => Promise.reject(new Error(`no folder ${MARK}`)))
    expect(broken.text()).toContain(`Error loading Matter devices: no folder ${MARK}`)
  })

  it.each([
    'Bob\'s Deebot',
    'The "big" one',
    'Up \\ down',
    MARK,
  ])('reset the pairing of a robot called %s, on the second click', async (displayName) => {
    const reset = vi.fn<(body: any) => any>(() => ({ success: true }))
    const { choose, click, host, page, text } = await openMatter(() => [
      matterRobots[0],
      { ...matterRobots[0], uuid: 'uuid-9', displayName },
    ], reset)
    await choose('Device', displayName)
    await click(`Reset the pairing of ${displayName}`)
    expect(reset).not.toHaveBeenCalled()
    expect(text()).toContain(`Make sure "${displayName}" has been removed`)
    await click(`Confirm: Reset the pairing of ${displayName}`)
    expect(reset.mock.calls).toEqual([
      [
        { uuid: 'uuid-9' },
      ],
    ])
    expect(host.toasts).toEqual([
      { type: 'success', message: 'Pairing data cleared. Restart Homebridge to generate a new QR code.', title: displayName },
    ])
    expect(page.find('.list-group .badge').text()).toBe('Done')
    await choose('Device', matterRobots[0].displayName)
    expect(page.find('.list-group .badge').exists()).toBe(false)
    expect(page.find('[onerror]').exists()).toBe(false)
  })

  it('can be reset again after it failed', async () => {
    const answers = [
      { success: false, error: 'no rights' },
      { success: true },
    ]
    const { choose, click, host, page } = await openMatter(undefined, () => answers.shift())
    await choose('Device', 'Downstairs')
    for (let i = 0; i < 2; i++) {
      await click('Reset the pairing of Downstairs')
      await click('Confirm: Reset the pairing of Downstairs')
    }
    expect(host.toasts.map(toast => toast.type)).toEqual(['error', 'success'])
    expect(host.toasts[0]).toMatchObject({ message: 'no rights', title: 'Reset Failed' })
    expect(page.find('.list-group .badge').text()).toBe('Done')
  })
})
