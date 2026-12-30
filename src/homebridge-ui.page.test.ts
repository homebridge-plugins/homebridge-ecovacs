import { readFileSync } from 'node:fs'
import { createContext, runInContext } from 'node:vm'

import { describe, expect, it, vi } from 'vitest'

/**
 * A robot can have any name. "Bob's Deebot" broke the code of the Reset Pairing
 * button, as the name was put into it, and html in a name became part of the page.
 *
 * This runs the real script of the settings page, with a small stand-in for the
 * page that keeps what was written as text apart from what was written as html.
 */

const page = readFileSync(new URL('./homebridge-ui/public/index.html', import.meta.url), 'utf8')
const script = page.slice(page.lastIndexOf('<script>') + '<script>'.length, page.lastIndexOf('</script>'))

class FakeElement {
  children: FakeElement[] = []
  classList = {
    add() {},
    remove() {},
    toggle() {},
  }

  dataset: Record<string, string> = {}
  disabled = false
  found: Record<string, FakeElement[]> = {}
  html: string[] = []
  listeners: Record<string, (event?: unknown) => void> = {}
  src = ''
  style: Record<string, string> = {}
  textContent = ''

  get innerHTML() {
    return this.html.at(-1) ?? ''
  }

  set innerHTML(value: string) {
    this.html.push(String(value))
    this.found = {}
  }

  /** One element for each tag with the attribute, and the same ones every time */
  querySelectorAll(selector: string) {
    const attribute = selector.slice(1, -1)
    this.found[selector] ??= Array.from(this.innerHTML.matchAll(/<[^>]*>/g), ([tag]) => tag)
      .filter(tag => tag.includes(` ${attribute}`))
      .map(() => new FakeElement())
    return this.found[selector]
  }

  add(child: FakeElement) {
    this.children.push(child)
  }

  addEventListener(name: string, listener: () => void) {
    this.listeners[name] = listener
  }

  appendChild(child: FakeElement) {
    this.children.push(child)
  }

  insertAdjacentElement(_where: string, child: FakeElement) {
    this.children.push(child)
  }

  setAttribute() {}
}

async function openDevicesTab(answers: { matter?: any[], accessory?: any }) {
  const elements = new Map<string, FakeElement>()
  const byId = (id: string) => {
    if (!elements.has(id)) {
      elements.set(id, new FakeElement())
    }
    return elements.get(id)!
  }
  const request = vi.fn<(path: string, payload?: unknown) => Promise<any>>(async (path) => {
    if (path === '/isMatterActive') {
      return {
        active: Boolean(answers.matter),
      }
    }
    return path === '/resetMatterDevice'
      ? { success: true }
      : answers.matter
  })
  const context = createContext({
    clearTimeout,
    setTimeout,
    document: {
      createElement: () => new FakeElement(),
      getElementById: byId,
      querySelector: () => null,
    },
    homebridge: {
      getCachedAccessories: async () => [answers.accessory],
      getPluginConfig: async () => [
        { name: 'Deebot' },
      ],
      hideSchemaForm() {},
      hideSpinner() {},
      request,
      showSchemaForm() {},
      showSpinner() {},
      toast: {
        error: vi.fn(),
        info: vi.fn(),
        success: vi.fn(),
      },
    },
    menuDevices: byId('menuDevices'),
    menuHome: byId('menuHome'),
    menuSettings: byId('menuSettings'),
  })
  runInContext(script, context)
  await vi.waitFor(() => expect(byId('menuDevices').listeners.click).toBeDefined())
  byId('menuDevices').listeners.click()
  const list = byId('matterDeviceList')
  await vi.waitFor(() => expect(answers.matter
    ? list.innerHTML.includes('Reset Pairing')
    : byId('configActionList').style.display === 'block').toBe(true))

  /** Click a Reset Pairing button the way a browser does, inline code included */
  const inline = Array.from(list.innerHTML.matchAll(/onclick="([^"]*)"/g), m => m[1])
  const inlineButtons = inline.map(() => new FakeElement())
  const clickReset = (index: number) => {
    if (inline.length > 0) {
      const button = inlineButtons[index]
      ;(context as any).button = button
      runInContext(`(function () { ${inline[index]} }).call(button)`, context)
      return button
    }
    const button = list.querySelectorAll('[data-reset-pairing]')[index]
    button.listeners.click()
    return button
  }
  return {
    byId,
    clickReset,
    elements,
    list,
    request,
  }
}

function robot(uuid: string, displayName: string) {
  return {
    uuid,
    displayName,
    serialNumber: 'abc',
    manufacturer: 'Ecovacs',
    model: 'X1',
    commissioned: true,
    fabricCount: 1,
  }
}

const MARK = '<img src=x onerror=alert(1)>'

describe('the Reset Pairing button', () => {
  it.each([
    'Bob\'s Deebot',
    'The "big" one',
    'Up \\ down',
    MARK,
  ])('works for a robot called %s', async (name) => {
    const { clickReset, request } = await openDevicesTab({
      matter: [
        robot('uuid-1', 'Other'),
        robot('uuid-2', name),
      ],
    })

    const button = clickReset(1)
    expect(button.textContent).toBe('Click again to confirm reset')
    expect(button.children[0].textContent).toContain(name)
    clickReset(1)

    expect(request).toHaveBeenLastCalledWith('/resetMatterDevice', { uuid: 'uuid-2' })
  })
})

describe('what a robot says about itself', () => {
  it.each([
    'displayName',
    'serialNumber',
    'manufacturer',
    'model',
  ])('is shown as text in the Matter list: %s', async (key) => {
    const { list } = await openDevicesTab({
      matter: [
        {
          ...robot('uuid-1', 'Deebot'),
          [key]: MARK,
        },
      ],
    })
    expect(list.innerHTML).not.toContain(MARK)
    expect(list.innerHTML).toContain('&#60;img src=x onerror=alert(1)&#62;')
  })

  it('is shown as text in the HomeKit details', async () => {
    const { byId, elements } = await openDevicesTab({
      accessory: {
        displayName: `name ${MARK}`,
        context: {
          ecoDeviceId: `id ${MARK}`,
          ecoModel: `model ${MARK}`,
          ecoCompany: `company ${MARK}`,
          ecoClass: `class ${MARK}`,
          ecoImage: `"${MARK}`,
          ipAddress: `ip ${MARK}`,
          macAddress: `mac ${MARK}`,
        },
      },
    })
    const html = Array.from(elements.values()).flatMap(element => element.html)
    expect(html.filter(text => text.includes('onerror'))).toEqual([])
    expect(byId('displayName').textContent).toBe(`name ${MARK}`)
    expect(byId('deviceMac').textContent).toBe(`mac ${MARK}`)
    expect(byId('imgIcon').children[0].src).toBe(`"${MARK}`)
  })
})
