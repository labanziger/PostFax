-- Declared LED state: printers that report the `led_state` capability get the LED they
-- should show in every poll reply instead of one-shot commands. A timed effect (glow,
-- pulse) only counts when it was made after the base last changed, as a base change ends
-- any glow on the printer.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS desired_led_at BIGINT NOT NULL DEFAULT 0;
