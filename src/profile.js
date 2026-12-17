export const printerProfile = Object.freeze({
  profile_id: 'slip-em5820-v1', paper_width_mm: 58, printable_width_mm: 48,
  bitmap_width_px: 384, dpi: 203, rows_per_mm: 8, bytes_per_row: 48,
  max_message_length_mm: 500, max_bitmap_height_px: 3900,
  max_bitmap_bytes: 187200, paper_feed_reserve_mm: 25, feed_lines: 6,  // ~2.3 cm blank to tear off, sent as LFs
  firmware_max_bitmap_height_px: 8000, calibrated: false,
});

export function validateBitmap(width, height, bytes, profile = printerProfile) {
  if (width !== profile.bitmap_width_px) throw new Error('Raster moet exact 384 pixels breed zijn.');
  if (!Number.isInteger(height) || height < 1 || height > profile.max_bitmap_height_px) throw new Error('Rasterhoogte moet 1–3900 rijen zijn.');
  if (bytes.length !== height * profile.bytes_per_row) throw new Error('Onjuist aantal bitmapbytes.');
  return true;
}
export const estimatedLength = height => height / printerProfile.rows_per_mm + printerProfile.paper_feed_reserve_mm;
