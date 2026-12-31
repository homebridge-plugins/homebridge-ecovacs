import { definePluginUi, deviceFields, devicesTab, settingsTab, supportTab } from '@bwp91/plugin-ui-kit'

import logo from '../branding/Homebridge_x_Ecovacs.png'
import Intro from './Intro.vue'
import MyDevices from './MyDevices.vue'

const homekitDevices = devicesTab({
  fields: deviceFields({
    online: device => device.context.isOnline,
    id: device => device.context.ecoDeviceId,
    manufacturer: device => device.context.ecoCompany,
    model: device => device.context.ecoModel,
    ipAddress: device => device.context.ipAddress,
    macAddress: device => device.context.macAddress,
    more: [
      {
        label: 'Class (Resource)',
        value: ({ context }) => `${context.ecoClass || 'N/A'} (${context.ecoResource || 'N/A'})`,
      },
    ],
    picture: device => device.context.ecoImage,
  }),
  config: {
    lists: ['devices'],
    idKey: 'deviceId',
    idOf: device => device.context.ecoDeviceId,
    // The platform also compares the ids exactly
    exactId: true,
    newEntry: device => ({ label: device.displayName, deviceId: device.context.ecoDeviceId }),
    hideKey: 'ignoreDevice',
  },
})

export default definePluginUi({
  name: 'homebridge-ecovacs',
  logo: { src: logo, width: '60%' },
  firstConfig: { name: 'Deebot' },
  intro: Intro,
  tabs: [
    settingsTab(),
    {
      ...homekitDevices,
      component: MyDevices,
      props: { homekitDevices },
    },
    supportTab(),
  ],
})
