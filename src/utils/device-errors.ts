/**
 * The ecovacs-deebot library sends everything that is not plain data as an
 * 'Error', including news that says nothing is wrong with the robot. These are
 * told apart here, so Home only shows a fault when there is one.
 */

/**
 * - cleared: nothing is wrong (the robot emptied its error list, or finished)
 * - unanswered: a status query got no answer, and the next refresh asks again
 * - offline: the connection to Ecovacs dropped, and the library reconnects
 */
export type HarmlessError = 'cleared' | 'unanswered' | 'offline'

// -3 is what the library turns an empty error code into, and 1021 is sent at
// the end of a clean. The texts are for when the code is not known
const CLEARED_CODES = ['-3', '1021']
const CLEARED_TEXTS = ['Error parsing response data', 'Cleaning complete']

// Only queries ('get...'): a start or a pause that failed is worth showing
const UNANSWERED = /Request Timeout \(command 'get|^Received error message: .* for command get/i

// 'Connection refused' is Ecovacs turning the login down, not a dropped line
const OFFLINE = /^(?:DNS lookup failed|Host is unreachable|Connection is interrupted|Network connectivity error): |^Received error message: MQTT (?:server is offline|client received disconnect|client error: (?!Connection refused))/

/**
 * The library draws map images with the optional canvas module, which Home never
 * shows. It is not installed, or not built when something else installed it.
 *
 * @param err the text of the library's 'Error' event
 * @returns whether it only says that canvas is not there
 */
export function isCanvasMissing(err: unknown): boolean {
  return /canvas\.node|Cannot find (?:module|package) 'canvas'/.test(String(err))
}

/**
 * @param err the text of the library's 'Error' event
 * @param code the library's `errorCode`, which it sets before it sends the event
 * @returns why the error can be ignored, or undefined for a real one
 */
export function harmlessError(err: unknown, code?: unknown): HarmlessError | undefined {
  const text = String(err)
  if (CLEARED_CODES.includes(String(code)) || CLEARED_TEXTS.includes(text)) {
    return 'cleared'
  }
  if (UNANSWERED.test(text)) {
    return 'unanswered'
  }
  if (OFFLINE.test(text)) {
    return 'offline'
  }
  return undefined
}
