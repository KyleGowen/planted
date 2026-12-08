-- A photo-identification proposal is ephemeral. A confirmed intake creates the plant,
-- its first journal entry, and the original photo in one transaction.
ALTER TABLE plants ADD COLUMN field_identity_confirmed BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE field_updates ADD COLUMN suggestion_kind TEXT
    CHECK (suggestion_kind IN ('SOIL', 'LIGHT', 'GENERAL'));
CREATE TABLE field_plant_intakes (
    id UUID PRIMARY KEY,
    fingerprint TEXT NOT NULL,
    plant_id BIGINT UNIQUE REFERENCES plants(id) ON DELETE CASCADE,
    photo BYTEA NOT NULL,
    mime TEXT NOT NULL CHECK (mime IN ('image/jpeg', 'image/png'))
);
