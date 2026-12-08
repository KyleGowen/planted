-- ONLY the separate synthetic database bearing this name; refuse household databases.
\set ON_ERROR_STOP on
DO $$ BEGIN IF current_database() <> 'planted_fixture' THEN RAISE EXCEPTION 'Requires planted_fixture'; END IF; END $$;
WITH n AS (
 INSERT INTO plants(user_id,name,location,species_label,genus) VALUES
 ('field-notes-fixture','Window fern','East window','Boston fern','Nephrolepis'),
 ('field-notes-fixture','Kitchen pothos','Kitchen','Golden pothos','Epipremnum')
 RETURNING id
), i AS (
 INSERT INTO plant_images(plant_id,image_type,storage_type,storage_path,mime_type)
 SELECT id,'ORIGINAL_UPLOAD','LOCAL','fixture-study.svg','image/svg+xml' FROM n
 RETURNING id,plant_id
) SELECT count(*) FROM i;
UPDATE plants p SET primary_image_id=(SELECT min(i.id) FROM plant_images i WHERE i.plant_id=p.id)
WHERE p.user_id='field-notes-fixture';
INSERT INTO plant_analyses(plant_id,analysis_type,status,watering_frequency)
SELECT id,'REGISTRATION','COMPLETED','weekly' FROM plants WHERE user_id='field-notes-fixture';
INSERT INTO plant_reminder_state(plant_id,watering_due,watering_overdue,fertilizer_due,next_watering_instruction)
SELECT id,true,true,true,'Past due: check soil.' FROM plants WHERE user_id='field-notes-fixture' ON CONFLICT DO NOTHING;
