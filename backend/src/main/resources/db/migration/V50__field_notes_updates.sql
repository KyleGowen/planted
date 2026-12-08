-- The draft/job is the durable inbox. Photo bytes remain private until its transaction publishes.
CREATE TABLE field_updates (
 id UUID PRIMARY KEY, plant_id BIGINT NOT NULL REFERENCES plants(id) ON DELETE CASCADE,
 note TEXT CHECK(char_length(note)<=180), photo BYTEA, mime TEXT, fingerprint TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','RUNNING','SAVED','FAILED')),
 attempts INTEGER NOT NULL DEFAULT 0, run_after TIMESTAMPTZ NOT NULL DEFAULT now(), lease UUID,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), history_id BIGINT UNIQUE REFERENCES plant_history_entries(id) ON DELETE SET NULL,
 suggestion TEXT, CHECK(note IS NOT NULL OR photo IS NOT NULL)
);
CREATE INDEX field_updates_ready ON field_updates(run_after) WHERE status IN ('PENDING','RUNNING');
CREATE INDEX field_updates_plant ON field_updates(plant_id,created_at DESC);
-- A receipt prevents replayed taps from recording duplicate waterings, including after undo.
CREATE TABLE field_water_receipts (
 id UUID PRIMARY KEY, plant_id BIGINT NOT NULL REFERENCES plants(id) ON DELETE CASCADE,
 event_id BIGINT REFERENCES plant_watering_events(id) ON DELETE SET NULL,
 prior_due BOOLEAN NOT NULL, prior_overdue BOOLEAN NOT NULL, prior_instruction TEXT, undone BOOLEAN NOT NULL DEFAULT false
);
