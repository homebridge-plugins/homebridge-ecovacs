<script setup lang="ts">
/** The robots that are published over Matter, with the code to pair each one, and a button to pair it again. */
import { ActionRow, errorText, getHost, request, withSpinner } from '@bwp91/plugin-ui-kit'
import { onMounted, ref } from 'vue'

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
const problem = ref('')
const isBusy = ref(new Set<string>())
const isReset = ref(new Set<string>())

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
  } catch (error) {
    problem.value = errorText(error)
  }
})
</script>

<template>
  <p v-if="problem" class="text-center text-danger">
    Error loading Matter devices: {{ problem }}
  </p>
  <p v-else-if="!robots" class="text-center text-muted">
    Loading Matter devices…
  </p>
  <p v-else-if="!robots.length" class="text-center text-muted">
    No Matter devices found yet.<br>They appear here after Homebridge restarts with <strong>Use Matter</strong> enabled.
  </p>

  <section v-for="robot in robots" :key="robot.uuid" class="uk-card" :aria-label="robot.displayName">
    <div class="d-flex justify-content-between align-items-center mb-2">
      <h6>{{ robot.displayName }}</h6>
      <span class="badge" :class="robot.commissioned ? 'bg-success' : 'bg-warning text-dark'">
        {{ robot.commissioned ? 'Commissioned' : 'Not Paired' }}
      </span>
    </div>
    <table class="table mb-2 uk-table">
      <tbody>
        <tr>
          <th scope="row">
            Serial Number
          </th>
          <td>{{ robot.serialNumber || 'N/A' }}</td>
        </tr>
        <tr>
          <th scope="row">
            Manufacturer
          </th>
          <td>{{ robot.manufacturer || 'N/A' }}</td>
        </tr>
        <tr>
          <th scope="row">
            Model
          </th>
          <td>{{ robot.model || 'N/A' }}</td>
        </tr>
        <tr v-if="robot.fabricCount">
          <th scope="row">
            Fabrics
          </th>
          <td>{{ robot.fabricCount }}</td>
        </tr>
        <tr v-if="robot.manualPairingCode">
          <th scope="row">
            Pairing Code
          </th>
          <td><code>{{ robot.manualPairingCode }}</code></td>
        </tr>
      </tbody>
    </table>

    <div v-if="robot.commissioned" class="alert alert-warning p-2 uk-small">
      <strong>⚠ Seeing "Fabric not found" errors in Homebridge logs?</strong>
      The pairing data is out of sync with your Matter controller. To fix:
      <ol class="mb-0 mt-1 ps-3">
        <li><strong>First</strong>, remove this device from your Home app (or Matter controller)</li>
        <li>Use <strong>Reset Pairing</strong> below</li>
        <li>Restart Homebridge</li>
        <li>Re-pair using the new QR code</li>
      </ol>
    </div>
    <div v-else-if="robot.qrSvg" class="text-center text-muted uk-small">
      <p class="mb-1">
        Scan this QR code in the Home app or any Matter controller:
      </p>
      <img :src="pictureOf(robot.qrSvg)" :alt="`Matter QR code of ${robot.displayName}`" width="200" height="200">
      <p class="mt-1">
        Or use the pairing code shown above.
      </p>
    </div>
    <p v-else class="text-center text-muted uk-small">
      QR code not yet available — restart Homebridge.
    </p>

    <ul class="list-group mb-2 mx-0">
      <ActionRow
        :title="isReset.has(robot.uuid) ? 'Reset Done' : 'Reset Pairing'"
        text="Clears the pairing data, so the device can be paired again after a Homebridge restart."
        :label="`Reset the pairing of ${robot.displayName}`"
        :confirm="question(robot)"
        :disabled="isBusy.has(robot.uuid) || isReset.has(robot.uuid)"
        @run="resetPairing(robot)"
      />
    </ul>
  </section>
</template>
