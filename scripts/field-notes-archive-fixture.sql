-- Use only in the disposable planted-archive-test stack on loopback port 23001.
BEGIN;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM plants) THEN RAISE EXCEPTION 'Fixture database must be empty'; END IF; END $$;
INSERT INTO plants (name,location,journal_description) VALUES ('Archive Gate Fern','Hall','Archive description fixture'),('Archive Gate Palm','Den','Other plant fixture');
INSERT INTO plant_images (plant_id,image_type,storage_type,storage_path)
SELECT id,'ORIGINAL_UPLOAD','URL','http://127.0.0.1:23001/favicon.ico' FROM plants;
UPDATE plants p SET primary_image_id = (SELECT id FROM plant_images WHERE plant_id=p.id);
INSERT INTO plant_history_entries (plant_id,note_text) SELECT id,'Archive history fixture' FROM plants WHERE name='Archive Gate Fern';
INSERT INTO field_care_reminders (id,plant_id,kind,due_on,created_due_on)
SELECT 'b60ada59-4daa-4414-a85b-c26d257a58eb',id,'CHECK',current_date,current_date FROM plants WHERE name='Archive Gate Fern';
COMMIT;
