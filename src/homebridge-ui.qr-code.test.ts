/**
 * The pairing code of a Matter vacuum lets anybody in the home network add it,
 * so the settings page must draw the QR code itself and not ask a website.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// @ts-expect-error a plain javascript file
import { qrCodeModules, qrCodeSvg } from './homebridge-ui/qr-code.js'

const requests = vi.hoisted(() => new Map<string, (payload?: any) => Promise<any>>())
const storage = vi.hoisted(() => ({ path: '' }))

vi.mock('@homebridge/plugin-ui-utils', () => ({
  HomebridgePluginUiServer: class {
    get homebridgeStoragePath() {
      return storage.path
    }

    onRequest(path: string, handler: () => Promise<any>) {
      requests.set(path, handler)
    }

    ready() {}
  },
}))

// The example code of the Matter specification
const pairingCode = 'MT:Y.K9042C00KA0648G00'

describe('the qr code', () => {
  it('is drawn as a scanner reads it', () => {
    // This picture was read back with the barcode reader of macOS
    const picture = qrCodeModules(pairingCode).map((row: boolean[]) => row.map(dark => dark ? '#' : '.').join(''))
    expect(picture).toEqual([
      '#######...###.#...#######',
      '#.....#.####.#....#.....#',
      '#.###.#..#..#..#..#.###.#',
      '#.###.#....#.#....#.###.#',
      '#.###.#.#...##..#.#.###.#',
      '#.....#...##..##..#.....#',
      '#######.#.#.#.#.#.#######',
      '..........##...#.........',
      '#.#.#.#.........#...#..#.',
      '.#...#.####.##.#......#.#',
      '#.#..###..#...#.#.#.###..',
      '#.......#.#.####.#.#..#.#',
      '.#..###.#.....#.##..####.',
      '..#.......##..##.####.#.#',
      '#..##.###....#..#.##.##..',
      '.###...#.###...#...#.##.#',
      '#.....###.#.#...#####.##.',
      '........######..#...#.#.#',
      '#######...###.###.#.#.#.#',
      '#.....#..#..###.#...###.#',
      '#.###.#.##.#..#######....',
      '#.###.#..#.#..####.#.###.',
      '#.###.#.###..#..#####.#.#',
      '#.....#...##...###.######',
      '#######.#...#...######..#',
    ])
  })

  it('is an image that loads nothing', () => {
    const svg = qrCodeSvg(pairingCode)
    expect(svg).toMatch(/^<svg .*<\/svg>$/)
    expect(svg).not.toMatch(/href|src|url\(/)
  })

  it.each([
    ['no code', undefined],
    [
      'a code that is too long',
      'A'.repeat(39),
    ],
    ['a character it cannot draw', 'mt:<b>'],
  ])('is left out for %s', (_name, text) => {
    expect(qrCodeSvg(text)).toBeNull()
  })
})

describe('the settings page', () => {
  beforeEach(async () => {
    storage.path = await mkdtemp(join(tmpdir(), 'ecovacs-ui-'))
    const dir = join(storage.path, 'matter', 'AABBCCDDEEFF')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'accessories.json'), JSON.stringify([
      { plugin: '@homebridge-plugins/homebridge-ecovacs', uuid: 'uuid', displayName: 'Vacuum' },
    ]))
    await writeFile(join(dir, 'commissioning.json'), JSON.stringify({ qrCode: pairingCode, commissioned: false }))
  })

  afterEach(() => rm(storage.path, { recursive: true }))

  it('gets the finished image from the plugin', async () => {
    // @ts-expect-error a plain javascript file
    await import('./homebridge-ui/server.js')
    const [vacuum] = await requests.get('/getMatterCommissioning')!({})

    expect(vacuum.qrSvg).toBe(qrCodeSvg(pairingCode))
    expect(JSON.stringify(vacuum)).not.toContain(pairingCode)
  })

  it('shows that image and does not put the code in a web address', async () => {
    const page = await readFile(new URL('./homebridge-ui/public/index.html', import.meta.url), 'utf8')

    // eslint-disable-next-line no-template-curly-in-string
    expect(page).toContain('${d.qrSvg}')
    expect(page).not.toMatch(/https?:[^"'`\s]*\$\{/)
  })
})
