-- Printer preferences the owner sets on the website and the server acts on: the colour and
-- effect of the "post waiting" light, night rest (light off, no automatic printing) and who
-- a long press waves to. Settings that live on the printer itself (LED brightness, heat)
-- go as `config` commands and come back in state.settings.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS prefs JSONB NOT NULL DEFAULT '{}';
-- What you sent, for "Verzonden": a 2-colour PNG of the slip. Only the sender can see it.
-- The print file itself is still deleted once printed; this copy goes when the message is
-- withdrawn or removed from the history (90 days).
CREATE TABLE IF NOT EXISTS message_previews (
 message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
 png BYTEA NOT NULL,
 created_at BIGINT NOT NULL
);
