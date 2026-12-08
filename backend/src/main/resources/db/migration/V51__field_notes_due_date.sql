ALTER TABLE plant_reminder_state ADD COLUMN field_next_water_check_at TIMESTAMPTZ;
ALTER TABLE field_water_receipts ADD COLUMN prior_check_at TIMESTAMPTZ;
