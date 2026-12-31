import { definePluginUi, devicesTab, settingsTab, supportTab } from '@bwp91/plugin-ui-kit'

import logo from '../branding/Homebridge_x_Ecovacs.png'
import Intro from './Intro.vue'
import MyDevices from './MyDevices.vue'

const homekitDevices = devicesTab({
  fields: [
    {
      label: 'Device ID',
      value: device => device.context.ecoDeviceId,
    },
    {
      label: 'Cloud Status',
      status: device => device.context.isOnline,
      statusText: ['Online', 'Offline'],
    },
    {
      label: 'Model',
      value: device => device.context.ecoModel,
    },
    {
      label: 'Company',
      value: device => device.context.ecoCompany,
    },
    {
      label: 'Class (Resource)',
      value: ({ context }) => `${context.ecoClass || 'N/A'} (${context.ecoResource || 'N/A'})`,
    },
    {
      label: 'IP Address',
      value: device => device.context.ipAddress,
    },
    {
      label: 'MAC Address',
      value: device => device.context.macAddress,
    },
    {
      label: 'Picture',
      picture: device => device.context.ecoImage,
    },
  ],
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
