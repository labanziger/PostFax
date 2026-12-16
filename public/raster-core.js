// Shared by the browser editor and the server: 1-bit thermal raster conventions.
// 384 px wide, 48 bytes per row, most significant bit = leftmost pixel, set bit = black.
export const WIDTH = 384;
export const BYTES_PER_ROW = 48;
export const MAX_HEIGHT = 3900;

// gray: luminance 0 (black) .. 255 (white), one value per pixel. Returns 1 = black.
export function threshold(gray, level = 128) {
  const out = new Uint8Array(gray.length);
  for (let i = 0; i < gray.length; i++) out[i] = gray[i] < level ? 1 : 0;
  return out;
}

// Atkinson error diffusion: 6 neighbours, 1/8 each. Crisp highlights, good on thermal paper.
export function atkinson(gray, width, height) {
  const v = Float32Array.from(gray), out = new Uint8Array(gray.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x, old = v[i], black = old < 128;
    out[i] = black ? 1 : 0;
    const err = (old - (black ? 0 : 255)) / 8;
    if (x + 1 < width) v[i + 1] += err;
    if (x + 2 < width) v[i + 2] += err;
    if (y + 1 < height) {
      if (x > 0) v[i + width - 1] += err;
      v[i + width] += err;
      if (x + 1 < width) v[i + width + 1] += err;
    }
    if (y + 2 < height) v[i + 2 * width] += err;
  }
  return out;
}

// Floyd–Steinberg: smoother midtones, best for portraits.
export function floydSteinberg(gray, width, height) {
  const v = Float32Array.from(gray), out = new Uint8Array(gray.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x, old = v[i], black = old < 128;
    out[i] = black ? 1 : 0;
    const err = old - (black ? 0 : 255);
    if (x + 1 < width) v[i + 1] += err * 7 / 16;
    if (y + 1 < height) {
      if (x > 0) v[i + width - 1] += err * 3 / 16;
      v[i + width] += err * 5 / 16;
      if (x + 1 < width) v[i + width + 1] += err / 16;
    }
  }
  return out;
}

// Ordered 8x8 Bayer: a regular "newspaper" pattern.
const BAYER = [0,32,8,40,2,34,10,42,48,16,56,24,50,18,58,26,12,44,4,36,14,46,6,38,60,28,52,20,62,30,54,22,3,35,11,43,1,33,9,41,51,19,59,27,49,17,57,25,15,47,7,39,13,45,5,37,63,31,55,23,61,29,53,21];
export function bayer(gray, width, height) {
  const out = new Uint8Array(gray.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x;
    out[i] = gray[i] < (BAYER[(y & 7) * 8 + (x & 7)] + 0.5) * 4 ? 1 : 0;
  }
  return out;
}

export const DITHERS = {atkinson, floyd: floydSteinberg, bayer, threshold: (g) => threshold(g)};

// mono: 1 = black per pixel, width must be WIDTH. Returns the printer's byte layout.
export function pack(mono, width, height) {
  if (width !== WIDTH) throw new Error(`Breedte moet ${WIDTH} zijn.`);
  const bytes = new Uint8Array(height * BYTES_PER_ROW);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++)
    if (mono[y * width + x]) bytes[y * BYTES_PER_ROW + (x >> 3)] |= 0x80 >> (x & 7);
  return bytes;
}

export function unpack(bytes, width, height) {
  const mono = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++)
    mono[y * width + x] = bytes[y * BYTES_PER_ROW + (x >> 3)] & (0x80 >> (x & 7)) ? 1 : 0;
  return mono;
}
