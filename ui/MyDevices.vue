<script setup lang="ts">
/** Over Matter, each robot is a device of its own that has to be paired. Else the tab is the same as in the other plugins. */
import type { Tab } from '@bwp91/plugin-ui-kit'

import { request, withSpinner } from '@bwp91/plugin-ui-kit'
import { onMounted, ref } from 'vue'

import MatterRobots from './MatterRobots.vue'

defineProps<{
  active: boolean
  homekitDevices: Tab
  pluginName: string
}>()

const usesMatter = ref<boolean>()

onMounted(async () => {
  try {
    usesMatter.value = !!(await withSpinner(() => request('/isMatterActive')))?.active
  } catch {
    usesMatter.value = false
  }
})
</script>

<template>
  <MatterRobots v-if="usesMatter" />
  <component
    :is="homekitDevices.component"
    v-else-if="usesMatter === false"
    v-bind="homekitDevices.props"
    :active="active"
    :plugin-name="pluginName"
  />
</template>
