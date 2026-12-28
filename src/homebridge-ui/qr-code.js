/**
 * Draws the QR code of a Matter pairing code, so that the code never has to
 * leave the house. A Matter pairing code is short and only uses the characters
 * below, so one QR size is enough: version 2 (25 x 25), error correction M.
 */
const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:'
const MAX_LENGTH = 38
const SIZE = 25
const DATA_BYTES = 28
const CHECK_BYTES = 16
const FORMAT = 0x5412 // error correction M, mask 0
const MARGIN = 4

/** The text as QR data bytes: mode, length, characters in pairs, padding. */
function dataBytes(text) {
  let bits = `0010${text.length.toString(2).padStart(9, '0')}`
  for (let i = 0; i < text.length; i += 2) {
    const first = ALPHABET.indexOf(text[i])
    bits += i + 1 < text.length
      ? (first * 45 + ALPHABET.indexOf(text[i + 1])).toString(2).padStart(11, '0')
      : first.toString(2).padStart(6, '0')
  }
  bits = bits.padEnd(Math.min(bits.length + 4, DATA_BYTES * 8), '0')
  bits = bits.padEnd(Math.ceil(bits.length / 8) * 8, '0')
  const bytes = bits.match(/.{8}/g).map(byte => Number.parseInt(byte, 2))
  for (let pad = 0xEC; bytes.length < DATA_BYTES; pad ^= 0xEC ^ 0x11) {
    bytes.push(pad)
  }
  return bytes
}

/** Multiply in the number field that QR error correction uses. */
function multiply(a, b) {
  let result = 0
  for (let bit = 7; bit >= 0; bit--) {
    result = (result << 1) ^ ((result >> 7) * 0x11D)
    result ^= ((b >> bit) & 1) * a
  }
  return result
}

/** The Reed-Solomon error correction bytes. */
function checkBytes(data) {
  const divisor = Array.from({ length: CHECK_BYTES }).fill(0)
  divisor[CHECK_BYTES - 1] = 1
  for (let i = 0, root = 1; i < CHECK_BYTES; i++, root = multiply(root, 2)) {
    for (let j = 0; j < CHECK_BYTES; j++) {
      divisor[j] = multiply(divisor[j], root) ^ (divisor[j + 1] ?? 0)
    }
  }
  const result = Array.from({ length: CHECK_BYTES }).fill(0)
  for (const byte of data) {
    const factor = byte ^ result.shift()
    result.push(0)
    divisor.forEach((value, i) => {
      result[i] ^= multiply(value, factor)
    })
  }
  return result
}

/** The QR code as rows of true (dark) and false, or null if the text does not fit. */
export function qrCodeModules(text) {
  if (!text || text.length > MAX_LENGTH || [...text].some(char => !ALPHABET.includes(char))) {
    return null
  }
  const modules = Array.from({ length: SIZE }, () => Array.from({ length: SIZE }))
  const set = (x, y, dark) => {
    if (x >= 0 && y >= 0 && x < SIZE && y < SIZE) {
      modules[y][x] = Boolean(dark)
    }
  }

  // Timing lines, the three corner squares and the small square
  for (let i = 0; i < SIZE; i++) {
    set(6, i, i % 2 === 0)
    set(i, 6, i % 2 === 0)
  }
  const square = (centerX, centerY, radius, isDark) => {
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        set(centerX + dx, centerY + dy, isDark(Math.max(Math.abs(dx), Math.abs(dy))))
      }
    }
  }
  const corner = distance => distance !== 2 && distance !== 4
  square(3, 3, 4, corner)
  square(SIZE - 4, 3, 4, corner)
  square(3, SIZE - 4, 4, corner)
  square(SIZE - 7, SIZE - 7, 2, distance => distance !== 1)

  // The format, twice
  for (let i = 0; i < 15; i++) {
    const dark = (FORMAT >> i) & 1
    if (i < 8) {
      set(8, i < 6
        ? i
        : i + 1, dark)
      set(SIZE - 1 - i, 8, dark)
    } else {
      set(i === 8
        ? 7
        : 14 - i, 8, dark)
      set(8, SIZE - 15 + i, dark)
    }
  }
  set(8, SIZE - 8, true)

  // The data goes up and down in columns of two, from the right, with mask 0
  const data = dataBytes(text)
  const bits = [
    ...data,
    ...checkBytes(data),
  ].flatMap(byte => [7, 6, 5, 4, 3, 2, 1, 0].map(bit => (byte >> bit) & 1))
  let up = true
  for (let right = SIZE - 1; right > 0; right -= 2) {
    if (right === 6) {
      right-- // the timing line
    }
    for (let i = 0; i < SIZE; i++) {
      const y = up
        ? SIZE - 1 - i
        : i
      for (const x of [right, right - 1]) {
        if (modules[y][x] === undefined) {
          set(x, y, (bits.shift() ?? 0) ^ ((x + y) % 2 === 0
            ? 1
            : 0))
        }
      }
    }
    up = !up
  }
  return modules
}

/** The QR code as an SVG image, or null if the text does not fit. */
export function qrCodeSvg(text) {
  const modules = qrCodeModules(text)
  if (!modules) {
    return null
  }
  const path = modules
    .flatMap((row, y) => row.map((dark, x) => dark
      ? `M${x + MARGIN} ${y + MARGIN}h1v1h-1z`
      : ''))
    .join('')
  const size = SIZE + 2 * MARGIN
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="200" height="200" shape-rendering="crispEdges" role="img" aria-label="Matter QR code">`
    + `<path fill="#fff" d="M0 0h${size}v${size}H0z"/><path fill="#000" d="${path}"/></svg>`
}
