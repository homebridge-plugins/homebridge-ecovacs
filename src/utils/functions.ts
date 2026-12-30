import { Buffer } from 'node:buffer'

// Seconds between state refreshes for a Matter vacuum with no setting of
// its own. Matches the placeholder the settings form has always shown.
const DEFAULT_MATTER_POLL_INTERVAL = 120

function parseError(err: Error, hideStack: string[] = []) {
  let toReturn = err.message
  if (err.stack && err.stack.length > 0 && !hideStack.includes(err.message)) {
    const stack = err.stack.split('\n')
    if (stack[1]) {
      toReturn += stack[1].trim()
    }
  }
  return toReturn
}

/**
 * The password inside a base64 text. Most ordinary passwords do not decode to
 * readable text, and get undefined, so they are not sent a second time.
 */
function decodePassword(password: string): string | undefined {
  const decoded = Buffer.from(password, 'base64')
    .toString('utf8')
    .replace(/[\r\n]/g, '')
    .trim()
  return decoded && !/[\p{Cc}\uFFFD]/u.test(decoded)
    ? decoded
    : undefined
}

function sleep(seconds) {
  return new Promise((resolve) => {
    setTimeout(resolve, seconds * 1000)
  })
}

/**
 * How often a Matter vacuum should ask the robot for its state, in seconds.
 *
 * The Matter clusters are driven entirely by push events from Ecovacs, and a
 * missed one leaves the state frozen - most visibly after docking, where the
 * Home app shows "Updating..." for ever because the Charging event that would
 * move the vacuum off SeekingCharger never arrives (#309). So a Matter vacuum
 * refreshes on a timer unless the user has explicitly turned polling off.
 *
 * The HAP accessories keep their own default of no polling: their switches and
 * sensors are written from more than one event each, so a single missed message
 * does not strand them the way one missed ChargeState strands the vacuum.
 *
 * @param configured the device's `pollInterval` setting, if it has one
 * @returns the interval in seconds, or 0 for no polling at all
 */
function matterPollInterval(configured?: number): number {
  // An explicit 0 means the user asked for no polling, and is left alone
  if (configured === 0) {
    return 0
  }
  if (typeof configured === 'number' && Number.isFinite(configured) && configured > 0) {
    return configured
  }
  return DEFAULT_MATTER_POLL_INTERVAL
}

// The CleanReport values that mean the robot is cleaning, in the form
// isCleaningReport compares them. The library passes on the clean type of the
// robot, and newer ones have types of their own: freeClean, entrust and qcClean
const CLEANING_REPORTS = new Set([
  'auto',
  'clean',
  'edge',
  'spot',
  'spotarea',
  'customarea',
  'spotareav2',
  'customareav2',
  'freeclean',
  'entrust',
  'qcclean',
  'mapping',
])

/** Whether a CleanReport from the robot means it is cleaning */
function isCleaningReport(report: string): boolean {
  return CLEANING_REPORTS.has(report.toLowerCase().replace(/[^a-z0-9]+/g, ''))
}

// How long a robot gets to act on a command before a repeated report counts
const COMMAND_GRACE_MS = 10000

/**
 * Whether a report from the robot should be shown in Home. A new one always is.
 * One that repeats the report before it is as well, as Home may show something
 * else since, but not straight after a command: it can be an answer from before
 * the robot started, and would switch Home back for a moment.
 *
 * @param changed whether the report differs from the one before it
 * @param lastCommandAt when the robot was last sent a command, if it was
 */
function reportCounts(changed: boolean, lastCommandAt = 0): boolean {
  return changed || Date.now() - lastCommandAt > COMMAND_GRACE_MS
}

export { decodePassword, DEFAULT_MATTER_POLL_INTERVAL, isCleaningReport, matterPollInterval, parseError, reportCounts, sleep }
