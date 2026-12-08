-- Advice is distinct from care history. Dismissing it never mutates the underlying journal entry.
ALTER TABLE field_updates ADD COLUMN suggestion_action VARCHAR(16)
    CHECK (suggestion_action IN ('SCHEDULED', 'DISMISSED'));
