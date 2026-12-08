-- Field Notes schedules and overrides. Legacy reminder state and history remain untouched.
CREATE TABLE field_care_reminders (
 id UUID PRIMARY KEY,
 plant_id BIGINT NOT NULL REFERENCES plants(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK (kind IN ('CHECK','WATER','FERTILIZE','PRUNE')),
 due_on DATE NOT NULL,
 created_due_on DATE NOT NULL,
 snoozed_to DATE,
 repeat_days INTEGER CHECK (repeat_days BETWEEN 1 AND 730),
 active BOOLEAN NOT NULL DEFAULT TRUE,
 legacy BOOLEAN NOT NULL DEFAULT FALSE,
 exact_due BOOLEAN NOT NULL DEFAULT TRUE,
 revision BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0)
);
CREATE INDEX field_care_reminders_plant ON field_care_reminders(plant_id);

CREATE TABLE field_care_operations (
 id UUID PRIMARY KEY,
 signature TEXT NOT NULL,
 action TEXT NOT NULL CHECK (action IN ('CLEAR','SNOOZE','LOG','QUICK_WATER')),
 plant_id BIGINT REFERENCES plants(id) ON DELETE CASCADE,
 kind TEXT CHECK (kind IN ('CHECK','WATER','FERTILIZE','PRUNE')),
 event_id BIGINT,
 prior_due BOOLEAN,
 changed_count INTEGER NOT NULL DEFAULT 0,
 undone BOOLEAN NOT NULL DEFAULT FALSE,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE field_care_operation_changes (
 operation_id UUID NOT NULL REFERENCES field_care_operations(id) ON DELETE CASCADE,
 reminder_id UUID NOT NULL REFERENCES field_care_reminders(id) ON DELETE CASCADE,
 previously_persisted BOOLEAN NOT NULL,
 prior_due_on DATE NOT NULL,
 prior_snoozed_to DATE,
 prior_active BOOLEAN NOT NULL,
 applied_revision BIGINT NOT NULL,
 PRIMARY KEY (operation_id, reminder_id)
);
