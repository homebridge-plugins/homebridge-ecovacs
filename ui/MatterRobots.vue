<script setup lang="ts">
/** The robots that are published over Matter, with the code to pair each one, and a button to pair it again. */
import { ActionRow, deviceFields, DeviceTable, EmptyText, errorText, getHost, NoticeBox, request, SelectBox, UiCard, withSpinner } from '@bwp91/plugin-ui-kit'
import { computed, onMounted, ref } from 'vue'

interface Robot {
  uuid: string
  displayName: string
  serialNumber?: string
  manufacturer?: string
  model?: string
  qrSvg: string | null
  manualPairingCode: string | null
  commissioned: boolean
  fabricCount: number
}

const robots = ref<Robot[]>()
const chosen = ref<string>()
const problem = ref('')
const isBusy = ref(new Set<string>())
const isReset = ref(new Set<string>())

const robot = computed(() => robots.value?.find(({ uuid }) => uuid === chosen.value))
/** The same table as for the other devices. */
const fields = computed(() => deviceFields({
  serialNumber: () => robot.value?.serialNumber,
  manufacturer: () => robot.value?.manufacturer,
  model: () => robot.value?.model,
  more: [
    {
      label: 'Pairing',
      status: () => !!robot.value?.commissioned,
      statusText: ['Paired', 'Not Paired'],
    },
    {
      label: 'Fabrics',
      show: () => !!robot.value?.fabricCount,
      value: () => robot.value?.fabricCount,
    },
    {
      label: 'Pairing Code',
      show: () => !!robot.value?.manualPairingCode,
      value: () => robot.value?.manualPairingCode,
    },
  ],
}))

/** As a picture, and not as a part of the page. */
function pictureOf(svg: string): string {
  return `data:image/svg+xml,${encodeURIComponent(svg)}`
}

function question({ commissioned, displayName }: Robot): string {
  return commissioned
    ? `Make sure "${displayName}" has been removed from your Home app (or Matter controller) first, otherwise you will see repeated "Fabric not found" errors. Restart Homebridge afterwards and re-pair with the new QR code. Click again to confirm.`
    : `This clears the commissioning data for "${displayName}". Restart Homebridge afterwards to get a new QR code. Click again to confirm.`
}

async function resetPairing({ displayName, uuid }: Robot): Promise<void> {
  const { toast } = getHost()
  isBusy.value.add(uuid)
  try {
    const result = await request('/resetMatterDevice', { uuid })
    if (!result?.success) {
      throw new Error(result?.error || 'Unknown error')
    }
    isReset.value.add(uuid)
    toast.success('Pairing data cleared. Restart Homebridge to generate a new QR code.', displayName)
  } catch (error) {
    toast.error(errorText(error), 'Reset Failed')
  }
  isBusy.value.delete(uuid)
}

onMounted(async () => {
  try {
    const answer = await withSpinner(() => request('/getMatterCommissioning'))
    robots.value = Array.isArray(answer)
      ? answer
      : []
    chosen.value = robots.value[0]?.uuid
  } catch (error) {
    problem.value = errorText(error)
  }
})
</script>

<template>
  <div>
    <NoticeBox v-if="problem" kind="error">
      Error loading Matter devices: {{ problem }}
    </NoticeBox>
    <EmptyText v-else-if="!robots">
      Loading Matter devices…
    </EmptyText>
    <template v-else>
      <SelectBox v-model="chosen" label="Device" :options="robots.map(({ displayName, uuid }) => ({ text: displayName, value: uuid }))" empty="No Devices" />
      <EmptyText v-if="!robots.length">
        Your devices appear here after Homebridge restarts with <strong>Use Matter</strong> enabled.
      </EmptyText>
    </template>

    <template v-if="robot">
      <ul class="list-group">
        <ActionRow
          :key="robot.uuid"
          title="Reset Pairing"
          text="Clears the pairing data, so the device can be paired again after a Homebridge restart."
          :label="`Reset the pairing of ${robot.displayName}`"
          :confirm="question(robot)"
          :disabled="isBusy.has(robot.uuid)"
          :done="isReset.has(robot.uuid) ? 'Done' : undefined"
          @run="resetPairing(robot)"
        />
      </ul>

      <DeviceTable :device="{ context: {}, displayName: robot.displayName }" :fields="fields" />

      <NoticeBox v-if="robot.commissioned" kind="info">
        <strong>Seeing "Fabric not found" errors in the Homebridge log?</strong>
        The pairing data is out of sync with your Matter controller. To fix this:
        <ol class="uk-steps mt-2">
          <li>Remove this device from your Home app (or Matter controller) <strong>first</strong>.</li>
          <li>Use <strong>Reset Pairing</strong> above.</li>
          <li>Restart Homebridge.</li>
          <li>Pair again with the new QR code.</li>
        </ol>
      </NoticeBox>
      <UiCard v-else-if="robot.qrSvg" title="Pair This Device" text="Scan this QR code in the Home app or any Matter controller, or use the pairing code shown above.">
        <p class="text-center">
          <img :src="pictureOf(robot.qrSvg)" :alt="`Matter QR code of ${robot.displayName}`" width="200" height="200">
        </p>
      </UiCard>
      <EmptyText v-else>
        The QR code is not available yet. Restart Homebridge.
      </EmptyText>
    </template>
  </div>
</template>
