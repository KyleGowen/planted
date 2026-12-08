-- A tombstone retains the request identity and prevents retry/replay after dismissal.
ALTER TABLE field_updates
 ADD COLUMN dismissed_at TIMESTAMPTZ,
 ADD CONSTRAINT field_updates_dismissed_only_when_failed
   CHECK (dismissed_at IS NULL OR status = 'FAILED');
