CREATE TABLE IF NOT EXISTS device_retired_boots (
 device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
 boot_id TEXT NOT NULL, retired_at BIGINT NOT NULL,
 PRIMARY KEY(device_id,boot_id)
);
