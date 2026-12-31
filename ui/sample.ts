import type { Sample } from '@bwp91/plugin-ui-kit/testing'

/** Made-up data for the tests and for `npm run ui:preview`. */
export default {
  config: {
    name: 'Deebot',
    countryCode: 'GB',
    username: 'me@example.com',
    password: 'secret',
    devices: [
      { label: 'Upstairs', deviceId: 'E0000001', showAirDryingSwitch: 'yes' },
    ],
  },
  accessories: [
    {
      UUID: '1',
      displayName: 'Upstairs',
      context: {
        ecoClass: 'p1jij8',
        ecoCompany: 'eco-ng',
        ecoDeviceId: 'E0000001',
        ecoModel: 'DEEBOT T20 OMNI',
        ecoResource: 'abcd',
        ipAddress: '192.168.1.20',
        isOnline: true,
        macAddress: 'AA:BB:CC:00:11:22',
      },
    },
    {
      UUID: '2',
      displayName: 'Downstairs',
      context: {
        ecoDeviceId: 'E0000002',
        isOnline: false,
      },
    },
  ],
  requests: {
    '/isMatterActive': () => ({ active: false }),
  },
} satisfies Sample

/** For a plugin that publishes its robots over Matter. */
export const matterRobots = [
  {
    uuid: 'uuid-1',
    displayName: 'Upstairs',
    serialNumber: 'E0000001',
    manufacturer: 'Ecovacs',
    model: 'DEEBOT T20 OMNI',
    qrSvg: null,
    manualPairingCode: '34970112332',
    commissioned: true,
    fabricCount: 2,
  },
  {
    uuid: 'uuid-2',
    displayName: 'Downstairs',
    serialNumber: 'E0000002',
    manufacturer: 'Ecovacs',
    model: 'DEEBOT X1',
    qrSvg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><path d="M0 0h2v2H0z"/></svg>',
    manualPairingCode: '12345678901',
    commissioned: false,
    fabricCount: 0,
  },
]
