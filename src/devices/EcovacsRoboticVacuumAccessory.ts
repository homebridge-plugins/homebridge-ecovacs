/**
 * Ecovacs Robotic Vacuum Cleaner - Matter Accessory
 *
 * Bridges the Ecovacs/Yeedi vacbot device to the Matter RoboticVacuumCleaner
 * device type (Matter Spec § 12.1), enabling native Matter commissioning via
 * Apple Home and other Matter ecosystems.
 *
 * Cluster mapping:
 *   rvcRunMode + rvcOperationalState ← CleanReport and ChargeState events
 *                         together (Stopped / Running / Paused /
 *                         SeekingCharger / Charging / Docked)
 *   rvcCleanMode ← CleanSpeed events (Quiet / Standard / Max / Max+, or Vacuum / Max Clean on older robots),
 *                  or, on robots with a mop, the work mode (Vacuum and Mop / Vacuum / Mop)
 *   serviceArea ← spot areas of every map on the robot (Maps / MapSpotAreaInfo).
 *                 Ecovacs numbers areas per map (each map starts at 0), so
 *                 the Matter area ID is mapSlot * AREA_ID_MAP_STRIDE + the
 *                 Ecovacs area ID, keeping IDs unique across floors
 *
 * Handler mapping (Matter → Ecovacs commands):
 *   rvcRunMode.changeToMode (1=Cleaning) → run('Clean' | 'Clean_V2')
 *   rvcRunMode.changeToMode (0=Idle) → run('Charge'), after clean_V2 stop for getWorkState robots
 *   rvcOperationalState.pause → run('Pause')
 *   rvcOperationalState.resume → run('Resume'), or clean_V2 resume for getWorkState robots
 *   rvcOperationalState.goHome → the same as Idle
 *   rvcCleanMode.changeToMode → run('SetCleanSpeed') | setWorkMode (robots with a mop)
 *   identify.identify → run('PlaySound')
 */

import type { API, Logger, MatterRequests } from 'homebridge'

import process from 'node:process'

import { harmlessError } from '../utils/device-errors.js'
import { renewDeviceToken } from '../utils/device-token.js'
import { isCleaningReport, reportCounts } from '../utils/functions.js'
import platformLang from '../utils/lang-en.js'
import { canReadRoomList, decodeMapSetV2Rooms, freeCleanValue, workStateCleanReport } from '../utils/work-state-robots.js'
import { BaseMatterAccessory } from './BaseMatterAccessory.js'

// Ecovacs spot area IDs are per map. Each map gets a block of this many Matter
// area IDs (map 1: 0-999, map 2: 1000-1999, ...)
const AREA_ID_MAP_STRIDE = 1000

// How long selectAreas waits for the robot to say which map it is on
const REFRESH_MAP_TIMEOUT_MS = 4000

// Matter mode tags: Auto, Quiet and Max are common tags, DeepClean and Vacuum
// are the robot vacuum clean mode tags
const AUTO = 0
const QUIET = 2
const MAX = 7
const DEEP_CLEAN = 16384
const VACUUM = 16385
const MOP = 16386

/**
 * What a robot with a mop is offered besides the suction levels: the cleaning
 * type, which Home shows as Vacuum / Mop / Vacuum and Mop. Each mode number is
 * WORK_MODE_BASE plus the robot's own work mode number (getWorkMode /
 * setWorkMode), where 3, mop after vacuum, is not offered. The base keeps them
 * clear of the suction mode numbers
 */
const WORK_MODE_BASE = 10
const WORK_MODE_VACUUM_AND_MOP = 0
const WORK_MODE_VACUUM = 1
const WORK_MODE_MOP = 2
const WORK_MODE_MOP_AFTER_VACUUM = 3

const WORK_MODES = [
  {
    label: 'Vacuum and Mop',
    mode: WORK_MODE_BASE + WORK_MODE_VACUUM_AND_MOP,
    modeTags: [
      { value: VACUUM },
      { value: MOP },
    ],
  },
  {
    label: 'Vacuum',
    mode: WORK_MODE_BASE + WORK_MODE_VACUUM,
    modeTags: [
      { value: VACUUM },
    ],
  },
  {
    label: 'Mop',
    mode: WORK_MODE_BASE + WORK_MODE_MOP,
    modeTags: [
      { value: MOP },
    ],
  },
]

/**
 * The suction levels to offer. Newer robots have four - silent, normal, high
 * and very high (CleanSpeed 1 to 4) - while older ones have only normal and
 * high. Offering just two left the Home app with a single "Max" choice on the
 * newer ones (#322). The mode numbers 0 and 3 are kept from the earlier list.
 *
 * The Home app names each level from its tags and leaves out a level with only
 * the Vacuum tag, so every level carries a power tag too - Standard has Auto,
 * the nearest common tag to a normal setting (#322)
 */
function cleanModesFor(isV2: boolean, canMop: boolean) {
  if (canMop) {
    return [
      ...WORK_MODES,
      ...cleanModesFor(isV2, false),
    ]
  }
  if (!isV2) {
    return [
      {
        label: 'Vacuum',
        mode: 0,
        modeTags: [
          { value: VACUUM },
        ],
      },
      {
        label: 'Max Clean',
        mode: 3,
        modeTags: [
          { value: MAX },
          { value: VACUUM },
        ],
      },
    ]
  }
  return [
    {
      label: 'Quiet',
      mode: 1,
      modeTags: [
        { value: QUIET },
        { value: VACUUM },
      ],
    },
    {
      label: 'Standard',
      mode: 0,
      modeTags: [
        { value: AUTO },
        { value: VACUUM },
      ],
    },
    {
      label: 'Max',
      mode: 3,
      modeTags: [
        { value: MAX },
        { value: VACUUM },
      ],
    },
    {
      label: 'Max+',
      mode: 4,
      modeTags: [
        { value: MAX },
        { value: DEEP_CLEAN },
        { value: VACUUM },
      ],
    },
  ]
}

// CleanSpeed (1 silent, 2 normal, 3 high, 4 very high) to and from the modes above
const SPEED_TO_MODE: Record<number, number> = { 1: 1, 2: 0, 3: 3, 4: 4 }
const MODE_TO_SPEED: Record<number, number> = { 0: 2, 1: 1, 3: 3, 4: 4 }

export interface EcovacsDeviceInfo {
  /** Unique device ID (used for UUID generation and serial number). */
  did: string
  /** Device display name / nickname. */
  nick: string
  /** Device manufacturer string. */
  company: string
  /** Device model string. */
  model: string
  /** Optional firmware version string. */
  fwVersion?: string
  /** Whether the device uses V2 commands (950-type). */
  isV2?: boolean
  /**
   * Whether the robot has a mop (the library's mopping_system). It is then
   * offered Vacuum / Mop / Vacuum and Mop besides the suction levels
   */
  canMop?: boolean
  /**
   * The library does not list this model: ask it for getWorkState once it is
   * ready, and if it answers, talk to it the newer way (see
   * utils/work-state-robots.ts)
   */
  probeWorkState?: boolean
  /** Called once the robot has answered getWorkState */
  onWorkStateEnabled?: () => void
}

/**
 * Matter accessory for an Ecovacs robotic vacuum cleaner.
 *
 * Create one instance per physical device and call {@link connectControl}
 * once the vacbot `control` object is ready (after `control.connect()`).
 */
export class EcovacsRoboticVacuumAccessory extends BaseMatterAccessory {
  private control: any = null

  private readonly isV2?: boolean

  /**
   * Whether the clean mode list also offers the cleaning type (vacuum / mop).
   * Checked against the list Matter really has in {@link markRegistered}
   */
  private canMop?: boolean

  /** A work mode that arrived before that check */
  private heldWorkMode?: number
  private workModesChecked = false

  // The last work mode and suction speed seen, or chosen in Home. One clean
  // mode shows both, so it only changes when one of them does - a poll that
  // finds them as they were must not switch it back to the other
  private lastWorkMode?: number
  private lastSpeed?: number

  /**
   * Whether the robot reports its state through getWorkState (newer robots
   * the library does not list): 'pending' until it has answered the probe
   */
  private workStateMode: 'off' | 'pending' | 'on' = 'off'

  private readonly onWorkStateEnabled?: () => void

  /** A map list that arrived while the probe was pending */
  private mapsAwaitingProbe: any = null

  /** Tracked so we can guard handler state checks. */
  private currentOperationalState = 66 // start docked

  // The last ChargeState and battery level seen, which together decide the
  // battery's charge state - the part of the battery the Home app reads to
  // show it charging. Nothing set it before, so it stayed Unknown for good
  private lastChargeState?: 'returning' | 'charging' | 'idle'
  private lastBatteryPercent?: number

  // The last CleanReport seen. ChargeState says 'idle' both on the dock and
  // while cleaning, so it cannot set the state alone - letting it do so made
  // a cleaning robot flick to Docked on every poll (#322)
  private lastCleanReport?: string

  // What was last sent, so a poll that changes nothing sends nothing. These
  // start empty so the first reading is always sent, whatever was cached
  private sentOperationalState?: number
  private sentRunMode?: number
  private sentBatChargeState?: number

  // The run mode the last reports added up to, and when Home last chose one
  // (see reportCounts)
  private reportedRunMode?: number
  private runModeChosenAt?: number

  /** Accumulated map data: mapId → mapName */
  private readonly mapsById = new Map<number, string>()
  /** Raw Ecovacs areas, keyed by `${mapId}:${ecovacsAreaId}` (area IDs are only unique per map) */
  private readonly ecovacsAreas = new Map<string, { mapId: number, ecovacsAreaId: number, name: string }>()
  /** Areas as exposed to Matter: matterAreaId → Ecovacs map/area. Rebuilt on every flush */
  private areasById = new Map<number, { mapId: number, ecovacsAreaId: number, name: string }>()
  /** The map the robot is currently localised on, if known */
  private currentMapId?: number
  /**
   * Which block of area IDs each map has (map ID → slot), read back once from
   * the area list Matter saved, so a map keeps its block when another map is
   * added or removed. A slot stays taken until a restart once given out
   */
  private mapSlotsLoaded?: Promise<Map<number, number>>
  /** The last map/area list sent, so re-reading unchanged maps sends nothing */
  private sentServiceAreas = ''
  /** One-time note flag for the optional canvas module being unbuilt */
  private canvasNoteShown = false

  // The last device error reported, so a robot that is simply switched off does
  // not warn on every command the plugin sends. The HAP path already does this
  private lastReportedError = ''

  constructor(api: API, log: Logger, device: EcovacsDeviceInfo) {
    const serialNumber = device.did
    const isV2 = device.isV2 ?? false
    // The work mode commands are the newer robots' (V2)
    const canMop = (device.canMop ?? false) && isV2
    const manufacturer = device.company || 'Ecovacs'
    const rawModel = device.model || 'Deebot'

    if (!api.matter) {
      return
    }

    // Matter spec: productLabel (defaults to productName/model) must not include vendorName
    const escapedMfr = manufacturer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const model = rawModel.replace(new RegExp(escapedMfr, 'i'), '').trim() || rawModel

    // Matter caps serial numbers at 32 characters and UUID-style DIDs are 36,
    // so drop the dashes (leaving exactly 32 hex characters) rather than let
    // the core truncate with a warning on every load. The accessory UUID
    // still derives from the full DID so existing pairings are unaffected.
    const matterSerial = serialNumber.replace(/-/g, '').substring(0, 32)

    super(api, log, {
      UUID: api.matter.uuid.generate(`ecovacs-${serialNumber}`),
      displayName: device.nick || device.did,
      deviceType: api.matter.deviceTypes.RoboticVacuumCleaner,
      serialNumber: matterSerial,
      manufacturer,
      model,
      firmwareRevision: device.fwVersion || '1.0.0',
      hardwareRevision: '1.0.0',
      context: { ecoDeviceId: device.did },

      clusters: {
        // ── Run Mode ──────────────────────────────────────────────────
        rvcRunMode: {
          supportedModes: [
            {
              label: 'Idle',
              mode: 0,
              modeTags: [
                { value: 16384 },
              ],
            },
            {
              label: 'Cleaning',
              mode: 1,
              modeTags: [
                { value: 16385 },
              ],
            },
            {
              label: 'Mapping',
              mode: 2,
              modeTags: [
                { value: 16386 },
              ],
            },
          ],
          currentMode: 0,
        },

        // ── Clean Mode ────────────────────────────────────────────────
        // Driven by Ecovacs CleanSpeed events, or, on a robot with a mop, by
        // its work mode (Vacuum and Mop / Vacuum / Mop).
        // ⚠️ A vacuum that is already paired can keep its old list: Homebridge
        // before 2.5.1 always keeps the cached one. So check what Matter really
        // has before sending a mode that is new here (see markRegistered)
        rvcCleanMode: {
          supportedModes: cleanModesFor(isV2, canMop),
          currentMode: 0,
        },

        // ── Operational State ─────────────────────────────────────────
        rvcOperationalState: {
          operationalStateList: [
            { operationalStateId: 0 }, // Stopped
            { operationalStateId: 1 }, // Running
            { operationalStateId: 2 }, // Paused
            { operationalStateId: 3 }, // Error
            { operationalStateId: 64 }, // SeekingCharger
            { operationalStateId: 65 }, // Charging
            { operationalStateId: 66 }, // Docked
          ],
          operationalState: 66, // start docked
        },

        // ── Power Source (battery) ────────────────────────────────────
        powerSource: {
          status: 0, // unknown until first BatteryInfo event
          order: 0,
          description: 'Battery',
          batPercentRemaining: 0, // half-percent units (0-200)
          batChargeLevel: 0, // 0 = OK, 1 = Warning, 2 = Critical
        },

        // ── Service Area (populated from device config if available) ──
        serviceArea: {
          supportedMaps: [],
          supportedAreas: [],
          selectedAreas: [],
        },
      },

      handlers: {
        rvcRunMode: {
          changeToMode: async (request: MatterRequests.ChangeToMode) =>
            this.handleChangeRunMode(request),
        },
        rvcCleanMode: {
          changeToMode: async (request: MatterRequests.ChangeToMode) =>
            this.handleChangeCleanMode(request),
        },
        rvcOperationalState: {
          pause: async () => this.handlePause(),
          resume: async () => this.handleResume(),
          goHome: async () => this.handleGoHome(),
        },
        serviceArea: {
          selectAreas: async (request: MatterRequests.SelectAreas) =>
            this.handleSelectAreas(request),
          skipArea: async (request: MatterRequests.SkipArea) =>
            this.handleSkipArea(request),
        },
        identify: {
          identify: async (request: MatterRequests.IdentifyRequest) =>
            this.handleIdentify(request),
        },
      },
    })

    this.isV2 = isV2
    this.canMop = canMop
    if (device.probeWorkState) {
      this.workStateMode = 'pending'
    }
    this.onWorkStateEnabled = device.onWorkStateEnabled
    this.logInfo('Matter accessory initialized (waiting for device connection).')
  }

  /**
   * A vacuum paired before the cleaning type was offered can still have the old
   * list of clean modes, and Matter refuses a mode that is not in it. Such a
   * vacuum keeps showing the suction level only
   */
  public override async markRegistered(): Promise<void> {
    if (this.canMop) {
      const listed = (await this.readState('rvcCleanMode'))?.supportedModes ?? []
      this.canMop = WORK_MODES.every(({ mode }) => listed.some(item => item.mode === mode))
      if (!this.canMop) {
        this.logInfo('Home still has the old list of clean modes for this robot. To get Vacuum, Mop, and Vacuum and Mop, remove the robot from Home, use Reset Pairing in the plugin settings, restart Homebridge, and add the robot again.')
      }
    }
    await super.markRegistered()
    this.workModesChecked = true
    if (this.heldWorkMode !== undefined) {
      this.applyWorkMode(this.heldWorkMode)
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Device connection
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Attach to the live vacbot control object and start listening for events.
   * Call this after `loadedDevice.connect()` in the platform's initialiseDevice.
   */
  public connectControl(control: any): void {
    this.control = control

    // ── Device ready: fetch initial state ────────────────────────────
    control.on('ready', (event: boolean) => {
      if (!event) {
        return
      }
      this.logDebug('Device ready — requesting initial state.')
      this.runCommand('GetBatteryState')
      this.runCommand('GetChargeState')
      if (this.workStateMode === 'off') {
        this.runCommand(this.isV2 ? 'GetCleanState_V2' : 'GetCleanState')
      } else {
        this.probeWorkState()
      }
      this.requestCleanMode()
      this.runCommand('GetMaps')
    })

    control.on('CleanReport', (newVal: string) => void this.onCleanReport(newVal))
    control.on('ChargeState', (newVal: string) => void this.onChargeState(newVal))
    control.on('BatteryInfo', (newVal: number) => void this.onBatteryInfo(newVal))
    control.on('CleanSpeed', (newVal: number) => void this.onCleanSpeed(newVal))

    // ── Error / offline detection ──────────────────────────────────
    control.on('Error', (err: string) => {
      if (err === 'NoError: Robot is operational') {
        return
      }
      // The optional canvas module only draws map images, which HomeKit
      // never sees - it is commonly unbuilt on user systems (npm 12 blocks
      // its build script), so note it once quietly rather than warn per
      // map event
      if (String(err).includes('canvas.node')) {
        if (!this.canvasNoteShown) {
          this.canvasNoteShown = true
          this.logDebug(platformLang.canvasMissing)
        }
        return
      }
      // Some 'errors' say nothing is wrong with the robot, so do not show it as
      // faulty in Home for them (see utils/device-errors.ts)
      const harmless = harmlessError(err, control.errorCode)
      if (harmless === 'cleared') {
        // The same fault coming back later is news again
        this.lastReportedError = ''
        this.logDebug(`Not a fault: ${err}`)
        return
      }
      if (harmless === 'unanswered') {
        this.logDebug(`No reply in time: ${err}`)
        return
      }
      // Robots that use getWorkState send error events without an error code
      // as they start and stop a run
      if (this.workStateMode === 'on' && /^(?:unknown errorCode:\s*|Unhandled error\. \(undefined\))$/.test(String(err))) {
        this.logDebug(`Ignoring an error without a code: ${err}`)
        return
      }
      if (this.lastReportedError !== String(err)) {
        this.lastReportedError = String(err)
        this.logWarn(`Device error: ${err}`)
        if (err === 'Recipient unavailable') {
          this.logWarn('Device appears to be offline.')
        }
      }
      if (harmless === 'offline') {
        return
      }
      void this.updateOperationalState(3) // Error
    })

    // ── Service area discovery ──────────────────────────────────────
    control.on('Maps', (data: any) => {
      if (!data?.maps) {
        return
      }
      // Which way to ask for the rooms is only known once the probe is answered
      if (this.workStateMode === 'pending') {
        this.mapsAwaitingProbe = data
        return
      }
      this.onMaps(data)
    })

    control.on('CurrentMapMID', (mapId: any) => {
      const id = Number(mapId)
      this.logDebug(`Robot reports current map ${mapId}`)
      if (!Number.isNaN(id) && id > 0) {
        this.currentMapId = id
      }
    })

    control.on('MapSpotAreas', (data: any) => {
      // Rooms come from getMapSet_V2 on robots that use getWorkState
      if (this.workStateMode === 'on' || !data?.mapSpotAreas) {
        return
      }
      // The reply lists every area on the map, so forget any that were deleted
      const mapId = Number(data.mapID)
      const listed = new Set(Object.values(data.mapSpotAreas).map((area: any) => Number(area.mapSpotAreaID)))
      let removed = false
      for (const [key, area] of this.ecovacsAreas) {
        if (area.mapId === mapId && !listed.has(area.ecovacsAreaId)) {
          this.ecovacsAreas.delete(key)
          removed = true
        }
      }
      if (removed) {
        void this.flushServiceAreas()
      }

      // Request full info for each area
      Object.values(data.mapSpotAreas).forEach((area: any) => {
        this.runCommand('GetSpotAreaInfo', data.mapID, area.mapSpotAreaID)
      })
    })

    control.on('MapSpotAreaInfo', (area: any) => {
      if (!area?.mapSpotAreaID) {
        return
      }
      const areaId = Number(area.mapSpotAreaID)
      const mapId = Number(area.mapID)
      if (Number.isNaN(areaId) || Number.isNaN(mapId)) {
        this.logWarn(`Ignoring area with invalid IDs: area=${area.mapSpotAreaID}, map=${area.mapID}`)
        return
      }
      const name = (area.mapSpotAreaName || `Area ${area.mapSpotAreaID}`).trim()
      this.ecovacsAreas.set(`${mapId}:${areaId}`, { mapId, ecovacsAreaId: areaId, name })
      void this.flushServiceAreas()
    })

    // Trigger map discovery after connecting
    this.runCommand('GetMaps')

    this.logInfo('Connected to device control — Matter state updates active.')
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Robots that report through getWorkState (see utils/work-state-robots.ts)
  // ──────────────────────────────────────────────────────────────────────────

  /** Whether the robot reports its state through getWorkState */
  public get usesWorkState(): boolean {
    return this.workStateMode === 'on'
  }

  /** Send a command the library has no wrapper for, by its name */
  private sendNamedCommand(name: string, payload: Record<string, unknown> = {}): void {
    const Generic = this.control?.vacBotCommand?.Generic
    if (!Generic) {
      this.logWarn(`Cannot send '${name}' with this library version`)
      return
    }
    const detail = Object.keys(payload).length > 0
      ? `: ${JSON.stringify(payload)}`
      : ''
    this.logDebug(`${platformLang.sendCmd} [${name}${detail}]`)
    this.control.sendCommand(new Generic(name, payload))
  }

  /**
   * Send a library command, naming it in the debug log first. The command name
   * shows which style the robot was sent (Clean or Clean_V2), which is the
   * first thing to check when a robot ignores a start (#161)
   */
  private runCommand(command: string, ...args: unknown[]): void {
    const detail = args.length > 0
      ? `: ${args.join(', ')}`
      : ''
    this.logDebug(`${platformLang.sendCmd} [${command}${detail}]`)
    this.control?.run(command, ...args)
  }

  /** Ask for the robot's state; answers come to {@link applyWorkState} */
  public requestWorkState(): void {
    this.sendNamedCommand('getWorkState')
  }

  /**
   * Ask an unlisted robot for getWorkState. A robot that answers is talked to
   * the newer way; one that refuses it (or does not answer) the usual way
   */
  private probeWorkState(): void {
    this.requestWorkState()
    setTimeout(() => {
      if (this.workStateMode === 'pending') {
        this.workStateUnsupported()
      }
    }, 15000)
  }

  /** The robot refused getWorkState: carry on the usual way */
  public workStateUnsupported(): void {
    if (this.workStateMode !== 'pending') {
      return
    }
    this.workStateMode = 'off'
    this.runCommand(this.isV2 ? 'GetCleanState_V2' : 'GetCleanState')
    this.onMapsAwaitingProbe()
  }

  private onMapsAwaitingProbe(): void {
    const maps = this.mapsAwaitingProbe
    this.mapsAwaitingProbe = null
    if (maps) {
      this.onMaps(maps)
    }
  }

  /** A getWorkState reply */
  public applyWorkState(data: any): void {
    if (this.workStateMode === 'pending') {
      this.workStateMode = 'on'
      this.logInfo('The robot reports its state through getWorkState, using the newer commands for it.')
      if (!canReadRoomList()) {
        this.logWarn(`The room names of this robot need Node.js 22.15 or newer to read (this is ${process.version}), so no rooms are listed.`)
      }
      this.onWorkStateEnabled?.()
      this.onMapsAwaitingProbe()
    }
    const report = workStateCleanReport(data)
    this.logDebug(`Work state ${JSON.stringify(data)} → ${report}`)
    void this.onCleanReport(report)
  }

  /** Ask for a map's rooms with getMapSet_V2; the reply goes to {@link applyMapSetV2} */
  private requestMapSetV2(mapId: string | number): void {
    this.sendNamedCommand('getMapSet_V2', {
      mid: String(mapId),
      type: 'ar',
    })
  }

  /** The rooms from a getMapSet_V2 reply */
  public applyMapSetV2(data: any): void {
    try {
      const decoded = decodeMapSetV2Rooms(data)
      if (!decoded) {
        return
      }
      const { mapId, rooms } = decoded
      const listed = new Set(rooms.map(room => room.id))
      for (const room of rooms) {
        this.ecovacsAreas.set(`${mapId}:${room.id}`, { mapId, ecovacsAreaId: room.id, name: room.name })
      }
      for (const [key, area] of this.ecovacsAreas) {
        if (area.mapId === mapId && !listed.has(area.ecovacsAreaId)) {
          this.ecovacsAreas.delete(key)
        }
      }
      this.logDebug(`Rooms on map ${mapId}: ${rooms.map(room => `${room.id}=${room.name}`).join(', ')}`)
      void this.flushServiceAreas()
    } catch (err) {
      this.logWarn(`Could not read the room list: ${(err as Error)?.message ?? err}`)
    }
  }

  /** A map list from the robot: keep the maps, and ask for each map's rooms */
  private onMaps(data: any): void {
    // The reply lists every map, so forget any map that has been deleted
    const listed = new Set(Object.values(data.maps).map((m: any) => Number(m.mapID)))
    for (const mapId of this.mapsById.keys()) {
      if (!listed.has(mapId)) {
        this.mapsById.delete(mapId)
      }
    }
    for (const [key, area] of this.ecovacsAreas) {
      if (!listed.has(area.mapId)) {
        this.ecovacsAreas.delete(key)
      }
    }

    // Register each map and request its spot areas
    Object.values(data.maps).forEach((m: any) => {
      const mapId = Number(m.mapID)
      if (Number.isNaN(mapId)) {
        this.logWarn(`Ignoring map with invalid ID: ${m.mapID}`)
        return
      }
      this.mapsById.set(mapId, m.mapName || `Map ${m.mapID}`)
      if (m.mapIsCurrentMap === true) {
        this.currentMapId = mapId
      }
      this.logDebug(`Map '${m.mapName}' (${mapId}): current=${m.mapIsCurrentMap}, built=${m.mapIsBuilt}, status=${m.mapStatus}`)
      if (this.workStateMode === 'on') {
        this.requestMapSetV2(m.mapID)
      } else {
        this.runCommand('GetSpotAreas', m.mapID)
      }
    })
    // Send the maps now, so a deleted map goes and a new one with no rooms yet
    // still appears
    void this.flushServiceAreas()
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Event handlers: Ecovacs → Matter state
  // ──────────────────────────────────────────────────────────────────────────

  private async onCleanReport(newVal: string): Promise<void> {
    if (!newVal) {
      this.logDebug('CleanReport received with empty value, ignoring')
      return
    }
    this.lastCleanReport = newVal.toLowerCase().replace(/[^a-z0-9]+/g, '')
    await this.syncStatus()
  }

  private async onChargeState(newVal: string): Promise<void> {
    if (!newVal) {
      this.logDebug('ChargeState received with empty value, ignoring')
      return
    }
    const chargeState = newVal.toLowerCase()
    if (!['returning', 'charging', 'idle'].includes(chargeState)) {
      this.logDebug(`unrecognised ChargeState: ${newVal}`)
      return
    }
    this.lastChargeState = chargeState as 'returning' | 'charging' | 'idle'
    await this.syncStatus()
  }

  /**
   * The operational state for the last CleanReport and ChargeState seen.
   * The library sends both at once, often with one of them out of date (it
   * repeats its last ChargeState with every CleanReport), so cleaning wins
   * over charging, and charging over returning.
   */
  private operationalStateNow(): number {
    const clean = this.lastCleanReport
    if (clean && isCleaningReport(clean)) {
      return 1 // Running
    }
    if (this.lastChargeState === 'charging') {
      return 65 // Charging
    }
    if (clean === 'returning' || this.lastChargeState === 'returning') {
      return 64 // SeekingCharger
    }
    if (clean === 'pause') {
      return 2 // Paused
    }
    // Not cleaning, charging or heading home. A robot that stopped away from
    // the dock stays Stopped until it is seen heading home or charging;
    // anything else is sitting on the dock
    if ([0, 1, 2].includes(this.currentOperationalState)) {
      return 0 // Stopped
    }
    return 66 // Docked
  }

  /** The battery's PowerSource.BatChargeState for the state worked out above. */
  private batChargeState(): number {
    if (!this.lastChargeState) {
      return 0 // Unknown
    }
    if (this.currentOperationalState === 65) {
      return 1 // IsCharging
    }
    if (this.currentOperationalState === 66 && this.lastBatteryPercent === 100) {
      return 2 // IsAtFullCharge
    }
    return 3 // IsNotCharging
  }

  /**
   * Send the run mode, operational state and charge state that the latest
   * reports add up to, skipping any that have not changed. All the sends
   * start before any is awaited, so two reports arriving together cannot
   * finish in the wrong order and leave an older value in place.
   */
  private async syncStatus(): Promise<void> {
    if (!this.lastCleanReport && !this.lastChargeState) {
      return
    }
    const operationalState = this.operationalStateNow()
    // A paused clean is still a clean, so the run mode stays Cleaning
    const runMode = [1, 2].includes(operationalState)
      ? 1
      : 0
    this.currentOperationalState = operationalState
    const batChargeState = this.batChargeState()

    const updates: Promise<boolean>[] = []
    const changed = runMode !== this.reportedRunMode
    this.reportedRunMode = runMode
    if (runMode !== this.sentRunMode && reportCounts(changed, this.runModeChosenAt)) {
      this.sentRunMode = runMode
      updates.push(this.updateState('rvcRunMode', { currentMode: runMode }))
    }
    if (operationalState !== this.sentOperationalState) {
      this.sentOperationalState = operationalState
      updates.push(this.updateState('rvcOperationalState', { operationalState }))
    }
    if (batChargeState !== this.sentBatChargeState) {
      this.sentBatChargeState = batChargeState
      updates.push(this.updateState('powerSource', { batChargeState }))
    }
    await Promise.all(updates)
  }

  private async onBatteryInfo(newVal: number): Promise<void> {
    if (newVal == null || newVal < 0 || newVal > 100) {
      this.logDebug(`BatteryInfo received with invalid value: ${newVal}`)
      return
    }
    // batPercentRemaining uses half-percent units (0-200)
    const batPercentRemaining = newVal * 2
    // batChargeLevel: 0 = OK, 1 = Warning, 2 = Critical
    const batChargeLevel = newVal <= 10
      ? 2
      : newVal <= 20
        ? 1
        : 0
    this.lastBatteryPercent = newVal
    const batChargeState = this.batChargeState()
    this.sentBatChargeState = batChargeState
    await this.updateState('powerSource', {
      status: 1, // active
      batPercentRemaining,
      batChargeLevel,
      batChargeState,
    })
  }

  /** Ask for what the clean mode shows: the suction level, and the work mode of a robot with a mop */
  public requestCleanMode(): void {
    this.runCommand('GetCleanSpeed')
    if (this.canMop) {
      this.sendNamedCommand('getWorkMode')
    }
  }

  /**
   * A getWorkMode reply: 0 vacuum and mop, 1 vacuum, 2 mop, 3 mop after
   * vacuum (shown as vacuum and mop, the nearest one offered)
   */
  public applyWorkMode(mode: unknown): void {
    const workMode = Number(mode)
    if (!this.canMop || !Number.isInteger(workMode) || workMode < 0 || workMode > WORK_MODE_MOP_AFTER_VACUUM) {
      this.logDebug(`Ignoring work mode ${String(mode)}`)
      return
    }
    if (!this.workModesChecked) {
      this.heldWorkMode = workMode
      return
    }
    const shown = workMode === WORK_MODE_MOP_AFTER_VACUUM
      ? WORK_MODE_VACUUM_AND_MOP
      : workMode
    if (shown === this.lastWorkMode) {
      return
    }
    this.lastWorkMode = shown
    void this.updateState('rvcCleanMode', { currentMode: WORK_MODE_BASE + shown })
  }

  /**
   * The robot refused the work mode that Home chose, so forget it and ask what
   * the robot really does. Until it says, the suction level is shown
   */
  public workModeRefused(): void {
    this.lastWorkMode = undefined
    this.requestCleanMode()
  }

  /** Maps Ecovacs CleanSpeed to Matter rvcCleanMode. */
  private async onCleanSpeed(newVal: number): Promise<void> {
    let cleanMode = SPEED_TO_MODE[newVal] ?? 0
    // Older robots only have the two modes, so their high speeds are both Max
    if (!this.isV2) {
      cleanMode = [3, 4].includes(newVal)
        ? 3
        : 0
    }
    if (this.canMop) {
      // The first reading only says where it stands - the clean mode starts
      // out showing the work mode - and one that changes nothing sends nothing.
      // With no work mode known (the robot may refuse getWorkMode), the suction
      // level is all there is to show
      const first = this.lastSpeed === undefined
      const unchanged = cleanMode === this.lastSpeed
      this.lastSpeed = cleanMode
      if (this.lastWorkMode !== undefined && (first || unchanged)) {
        return
      }
    }
    await this.updateState('rvcCleanMode', { currentMode: cleanMode })
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Matter handlers: Matter → Ecovacs commands
  // ──────────────────────────────────────────────────────────────────────────

  private async handleChangeRunMode(request: MatterRequests.ChangeToMode): Promise<void> {
    this.logInfo(`rvcRunMode.changeToMode → ${request.newMode}`)
    this.requireDeviceReady()
    switch (request.newMode) {
      case 0: // Idle → go home
        await this.sendHome()
        break
      case 1: // Cleaning → clean the selected areas, or everywhere if none
        await this.startCleaning()
        break
      case 2: // Mapping (not all devices support this – send auto clean as fallback)
        this.runCommand(this.isV2 ? 'Clean_V2' : 'Clean')
        break
      default:
        throw this.cannotRun(`unsupported run mode: ${request.newMode}`)
    }
    // Homebridge sets the new mode itself once this returns, so that is what
    // Home shows from now on. Without this, a robot that did not start and kept
    // reporting idle looked unchanged, and Home went on showing Cleaning
    this.sentRunMode = request.newMode
    this.runModeChosenAt = Date.now()
  }

  private async handleChangeCleanMode(request: MatterRequests.ChangeToMode): Promise<void> {
    this.logInfo(`rvcCleanMode.changeToMode → ${request.newMode}`)
    this.requireDeviceReady()
    if (this.canMop && WORK_MODES.some(({ mode }) => mode === request.newMode)) {
      const workMode = request.newMode - WORK_MODE_BASE
      this.lastWorkMode = workMode
      this.sendNamedCommand('setWorkMode', { mode: workMode })
      return
    }
    const speed = MODE_TO_SPEED[request.newMode]
    if (speed === undefined || (!this.isV2 && ![0, 3].includes(request.newMode))) {
      throw this.cannotRun(`unsupported clean mode: ${request.newMode}`)
    }
    if (this.canMop) {
      this.lastSpeed = request.newMode
    }
    this.runCommand('SetCleanSpeed', speed)
  }

  private async handlePause(): Promise<void> {
    this.logInfo('rvcOperationalState.pause')
    this.requireDeviceReady()
    if (this.workStateMode === 'on') {
      this.sendNamedCommand('clean_V2', { act: 'pause' })
    } else {
      this.runCommand('Pause')
    }
    await this.updateOperationalState(2) // Paused
  }

  private async handleResume(): Promise<void> {
    this.logInfo('rvcOperationalState.resume')
    this.requireDeviceReady()
    if (this.workStateMode === 'on') {
      this.sendNamedCommand('clean_V2', { act: 'resume' })
    } else {
      this.runCommand('Resume')
    }
    await this.updateRunMode(1) // Cleaning
    await this.updateOperationalState(1) // Running
  }

  private async handleGoHome(): Promise<void> {
    this.logInfo('rvcOperationalState.goHome')
    this.requireDeviceReady()
    await this.sendHome()
    await this.updateRunMode(0) // Idle
    await this.updateOperationalState(64) // SeekingCharger
  }

  /** End the run and send the robot to its dock */
  private async sendHome(): Promise<void> {
    if (this.workStateMode === 'on') {
      // Charge alone only parks the run on these robots - it stays paused on
      // the dock and blocks the next start - so end it first, as the app's
      // 'end and return' does
      this.sendNamedCommand('clean_V2', { act: 'stop' })
      await new Promise(resolve => setTimeout(resolve, 1500))
    }
    this.runCommand('Charge')
  }

  /**
   * Matter: SelectAreas only sets which areas the next run covers - the run is
   * started separately with rvcRunMode.changeToMode(Cleaning), which is what
   * Apple Home sends when you press start. Controllers only send SelectAreas
   * when the selection changes. Matter checks the areas and saves the selection
   * once this returns, and keeps it over a restart, so the start reads it from
   * there rather than from a copy here that a restart would empty
   */
  private async handleSelectAreas(request: MatterRequests.SelectAreas): Promise<void> {
    this.logInfo(`serviceArea.selectAreas → ${JSON.stringify(request.newAreas)}`)
  }

  /** Start a run: the selected areas as a spot area clean, or a full clean if none are selected. */
  private async startCleaning(): Promise<void> {
    const selectedAreaIds = (await this.readState('serviceArea'))?.selectedAreas ?? []
    if (selectedAreaIds.length === 0) {
      this.logDebug('No areas selected — starting full auto clean.')
      this.runCommand(this.isV2 ? 'Clean_V2' : 'Clean')
      return
    }

    // The robot may have been carried to another floor since the map was last
    // read, so ask which map it is on now. Otherwise an area ID from the other
    // floor is sent and a different room with the same ID gets cleaned
    await this.refreshCurrentMap()
    this.logInfo(`Robot is on map ${this.currentMapId === undefined
      ? 'unknown (no map check possible)'
      : `'${this.mapsById.get(this.currentMapId) ?? '?'}' (${this.currentMapId})`}`)

    // Ecovacs only cleans spot areas of the map the robot is on
    const validAreas: number[] = []
    const ecovacsAreaIds: number[] = []
    for (const areaId of selectedAreaIds) {
      const area = this.areasById.get(areaId)
      if (!area) {
        this.logWarn(`Selected area ID ${areaId} no longer exists, skipping`)
        continue
      }
      if (this.currentMapId !== undefined && area.mapId !== this.currentMapId) {
        this.logWarn(`Area '${area.name}' is on map '${this.mapsById.get(area.mapId)}', but the robot is on map '${this.mapsById.get(this.currentMapId) ?? this.currentMapId}', skipping`)
        continue
      }
      validAreas.push(areaId)
      ecovacsAreaIds.push(area.ecovacsAreaId)
    }

    if (validAreas.length === 0) {
      // Homebridge sets the new run mode once this handler returns, so setting
      // Idle here was overwritten and Home showed Cleaning with the robot still
      // docked. Refusing the command leaves the run mode as it was
      throw this.cannotRun('None of the selected areas can be cleaned from where the robot is, not starting.')
    }

    const areaCommand = ecovacsAreaIds.join(',')
    this.logInfo(`Cleaning ${validAreas.map(id => `'${this.areasById.get(id)?.name}'`).join(', ')} (Ecovacs area IDs ${areaCommand})`)
    if (this.workStateMode === 'on') {
      // These robots refuse the spotArea type ('unknown type') and take rooms
      // as freeClean. Whether they also mop follows their own (per room)
      // settings in the Ecovacs app
      this.sendNamedCommand('clean_V2', {
        act: 'start',
        content: {
          count: 1,
          donotClean: '',
          type: 'freeClean',
          value: freeCleanValue(areaCommand),
        },
        mode: '',
        router: 'plan',
      })
    } else if (this.isV2) {
      this.runCommand('SpotArea_V2', areaCommand)
    } else {
      this.runCommand('SpotArea', 'start', areaCommand)
    }
  }

  /**
   * The error that refuses a Matter command the robot cannot carry out. Matter's
   * own 'invalid in this state' status needs Homebridge 2.3 or later, and any
   * other error from a handler is still sent back as a failure.
   */
  private cannotRun(message: string): Error {
    this.logWarn(message)
    const status = this.api.matter?.status
    return status?.InvalidInState
      ? new status.InvalidInState(message)
      : new Error(message)
  }

  /**
   * Ask the robot for its maps and wait (briefly) for the reply naming the
   * current one. Falls back to the last known map if no reply arrives in time.
   */
  private async refreshCurrentMap(timeoutMs = REFRESH_MAP_TIMEOUT_MS): Promise<void> {
    if (typeof this.control?.once !== 'function') {
      return
    }
    await new Promise<void>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const done = () => {
        clearTimeout(timer)
        this.control.removeListener?.('CurrentMapMID', done)
        resolve()
      }
      timer = setTimeout(() => {
        this.logInfo('No reply with the current map within 4s, using the last known map.')
        done()
      }, timeoutMs)
      // The 'CurrentMapMID' listener in connectControl updates currentMapId
      // first, as it was registered earlier
      this.control.once('CurrentMapMID', done)
      this.runCommand('GetMaps')
    })
  }

  /**
   * Matter checks the skipped area is one of the selected ones. Ecovacs has no
   * way to skip a room part way through a run, and changing the selection here
   * made Matter's own check fail, as the area was then no longer selected
   */
  private async handleSkipArea(request: MatterRequests.SkipArea): Promise<void> {
    this.logInfo(`serviceArea.skipArea → area ${request.skippedArea}`)
  }

  private async handleIdentify(request: MatterRequests.IdentifyRequest): Promise<void> {
    this.logInfo(`identify.identify → ${request.identifyTime}s`)
    if (request.identifyTime === 0) {
      return
    }
    if (!this.isDeviceReady()) {
      return
    }
    this.runCommand('PlaySound', 30) // Play "I'm here"
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Public update helpers (callable from the platform for immediate sync)
  // ──────────────────────────────────────────────────────────────────────────

  public async updateOperationalState(state: number): Promise<void> {
    this.currentOperationalState = state
    this.sentOperationalState = state
    await this.updateState('rvcOperationalState', { operationalState: state })
  }

  public async updateRunMode(mode: number): Promise<void> {
    this.sentRunMode = mode
    await this.updateState('rvcRunMode', { currentMode: mode })
  }

  /** The map ID ranges from the area list Matter saved, read once. */
  private loadMapSlots(): Promise<Map<number, number>> {
    this.mapSlotsLoaded ??= (async () => {
      const slots = new Map<number, number>()
      const saved = (await this.readState('serviceArea'))?.supportedAreas ?? []
      for (const { areaId, mapId } of saved) {
        if (mapId !== null && mapId !== undefined && !slots.has(mapId)) {
          slots.set(mapId, Math.floor(areaId / AREA_ID_MAP_STRIDE))
        }
      }
      return slots
    })()
    return this.mapSlotsLoaded
  }

  /** Push the current map/area data into the Matter serviceArea cluster. */
  private async flushServiceAreas(): Promise<void> {
    const supportedMaps = Array.from(this.mapsById.entries(), ([mapId, name]) => ({ mapId, name }))

    // Ecovacs area IDs restart at 0 on every map, so give each map its own ID
    // range. A map keeps the range it had before, even when another map is
    // added or removed, so a saved scene still names the same room. A new map
    // gets the lowest free range, so a single-map robot keeps its plain
    // Ecovacs area IDs
    // A room is only sent once its map is known. Matter refuses the whole
    // list if any room has no map while maps are listed
    const areas = Array.from(this.ecovacsAreas.values()).filter(area => this.mapsById.has(area.mapId))
    const mapSlots = await this.loadMapSlots()
    for (const mapId of Array.from(this.mapsById.keys()).sort((a, b) => a - b)) {
      if (!mapSlots.has(mapId)) {
        const taken = new Set(mapSlots.values())
        let slot = 0
        while (taken.has(slot)) {
          slot += 1
        }
        mapSlots.set(mapId, slot)
      }
    }
    this.areasById = new Map(areas.map(area => [mapSlots.get(area.mapId)! * AREA_ID_MAP_STRIDE + area.ecovacsAreaId, area]))

    const supportedAreas = Array.from(this.areasById.entries(), ([areaId, { mapId, name }]) => ({
      areaId,
      mapId,
      areaInfo: {
        locationInfo: { locationName: name },
      },
    }))
    // Every map refresh re-reads every area, one event each - only send when
    // the list actually changed, not once per area
    const serialised = JSON.stringify({ supportedMaps, supportedAreas })
    if (serialised === this.sentServiceAreas) {
      return
    }
    // Only remembered once Matter took it, so a refused list is tried again
    if (await this.updateState('serviceArea', { supportedMaps, supportedAreas })) {
      this.sentServiceAreas = serialised
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Private helpers
  // ──────────────────────────────────────────────────────────────────────────

  /** Whether Homebridge really has this vacuum on Matter: it only logs a failure to publish one */
  public async isPublished(): Promise<boolean> {
    return await this.readState('rvcRunMode') !== undefined
  }

  /** Disconnect the underlying device control (called during plugin shutdown). */
  public disconnect(): void {
    if (this.control?.is_ready) {
      this.control.disconnect()
    }
  }

  /** Give the robot the renewed login token; returns whether it had to connect again */
  public renewToken(token: string): boolean {
    return renewDeviceToken(this.control, token)
  }

  /** Why the robot cannot take a command right now, or undefined if it can */
  private notReadyReason(): string | undefined {
    if (!this.control) {
      return 'command ignored – device not yet connected'
    }
    if (!this.control.is_ready) {
      return 'command ignored – device not ready'
    }
    return undefined
  }

  private isDeviceReady(): boolean {
    const reason = this.notReadyReason()
    if (reason) {
      this.logWarn(reason)
      return false
    }
    return true
  }

  /**
   * Refuse a command the robot cannot take yet. A handler that just returned
   * told Homebridge the command was carried out, so Home showed a clean that
   * never started.
   */
  private requireDeviceReady(): void {
    const reason = this.notReadyReason()
    if (reason) {
      throw this.cannotRun(reason)
    }
  }
}
