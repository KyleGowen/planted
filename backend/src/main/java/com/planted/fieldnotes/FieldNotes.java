package com.planted.fieldnotes;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.multipart.MultipartFile;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.util.*;

@Service
public class FieldNotes {
    private final JdbcTemplate db;
    private final FieldReminderRead reminderRead;
    FieldNotes(JdbcTemplate db, FieldReminderRead reminderRead) {
        this.db=db;
        this.reminderRead=reminderRead;
    }

    private static final String CARD="""
        select p.id,coalesce(nullif(p.name,''),p.species_label,'Unnamed plant') name,p.location,
               coalesce(p.species_label,p.species) species,p.genus,
               case when i.storage_type='LOCAL' then '/images/'||i.storage_path
                    when i.storage_type='URL' then i.storage_path end as "photoUrl",
               latest.url as "latestPhotoUrl",latest."takenAt" as "latestPhotoAt"
        from plants p left join plant_images i on i.id=p.primary_image_id and i.plant_id=p.id
        left join lateral (
            select case when pi.storage_type='LOCAL' then '/images/'||pi.storage_path else pi.storage_path end as url,
                   coalesce(pi.captured_at,pi.created_at) as "takenAt"
            from plant_images pi where pi.plant_id=p.id and pi.storage_type in ('LOCAL','URL')
            and pi.image_type in ('ORIGINAL_UPLOAD','HISTORY_NOTE','PRUNE_UPDATE')
            order by "takenAt" desc,pi.id desc limit 1
        ) latest on true
        where p.status='ACTIVE'
        """;
    List<Map<String,Object>> plants(){ return db.queryForList(CARD+" order by lower(p.name) nulls last,p.id"); }
    List<Map<String,Object>> archivedPlants(){
        return db.queryForList("""
            select id,coalesce(nullif(name,''),species_label,'Unnamed plant') name,location
            from plants where status='ARCHIVED'
            order by archived_at desc nulls last,id desc
            """);
    }
    @Transactional(readOnly=true, isolation=org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public Map<String,Object> detail(long plant){
        var cards=db.queryForList(CARD+" and p.id=?",plant);
        if(cards.isEmpty()) throw new IllegalArgumentException("Plant not found");
        var detail=new LinkedHashMap<>(cards.get(0));
        detail.put("description",db.queryForObject("select journal_description from plants where id=?",String.class,plant));
        detail.put("photos",db.queryForList("""
            select case when storage_type='LOCAL' then '/images/'||storage_path else storage_path end as "photoUrl",
                   coalesce(captured_at,created_at) as "createdAt"
            from plant_images where plant_id=? and storage_type in ('LOCAL','URL')
            and image_type in ('ORIGINAL_UPLOAD','HISTORY_NOTE','PRUNE_UPDATE')
            order by coalesce(captured_at,created_at) desc,id desc
            """,plant));
        detail.put("history",db.queryForList("""
            select * from (
              select 'note-'||h.id as id,h.note_text note,h.created_at as "createdAt",
                     case when s.suggestion_action is distinct from 'DISMISSED' then s.suggestion end as suggestion,
                     s.id as "suggestionId",s.suggestion_kind as "suggestionKind",s.suggestion_action as "suggestionAction",
                     case when i.storage_type='LOCAL' then '/images/'||i.storage_path
                          when i.storage_type='URL' then i.storage_path end as "photoUrl"
              from plant_history_entries h left join field_updates s on s.history_id=h.id and s.status='SAVED'
              left join plant_images i on i.id=h.image_id where h.plant_id=?
              union all select 'water-'||e.id,'Watered',e.watered_at,null,null,null,null,null from plant_watering_events e where e.plant_id=?
              union all select 'fert-'||e.id,'Fertilized',e.fertilized_at,null,null,null,null,null from plant_fertilizer_events e where e.plant_id=?
              union all select 'prune-'||e.id,'Pruned',e.pruned_at,null,null,null,null,null from plant_prune_events e where e.plant_id=?
            ) events order by "createdAt" desc,id desc limit 100
            """,plant,plant,plant,plant));
        detail.put("careCorrections",db.queryForList("""
            select "entryId","operationId","legacyWater" from (
              select 'water-'||r.event_id as "entryId",r.id as "operationId",o.id is null as "legacyWater"
              from field_water_receipts r left join field_care_operations o on o.id=r.id
              where r.plant_id=? and not r.undone and coalesce(o.undone,false)=false
                and r.event_id=(select id from plant_watering_events where plant_id=r.plant_id
                                order by watered_at desc,id desc limit 1)
              union all
              select case o.kind when 'FERTILIZE' then 'fert-' when 'PRUNE' then 'prune-' else 'note-' end || o.event_id,
                     o.id,false
              from field_care_operations o where o.plant_id=? and o.action='LOG' and not o.undone
                and o.event_id=case o.kind
                  when 'FERTILIZE' then (select id from plant_fertilizer_events where plant_id=o.plant_id order by fertilized_at desc,id desc limit 1)
                  when 'PRUNE' then (select id from plant_prune_events where plant_id=o.plant_id order by pruned_at desc,id desc limit 1)
                  when 'CHECK' then (select id from plant_history_entries where plant_id=o.plant_id and note_text='Soil checked' order by created_at desc,id desc limit 1)
                end
            ) latest
            where not exists (
              select 1 from field_care_operation_changes c
              left join field_care_reminders r on r.id=c.reminder_id
              where c.operation_id=latest."operationId" and r.revision is distinct from c.applied_revision
            )
            """,plant,plant));
        detail.put("updates",db.queryForList("""
            select id,status,attempts from field_updates where plant_id=? and status<>'SAVED' and dismissed_at is null
            order by created_at desc
            """,plant));
        detail.put("watering",db.queryForMap("""
            select (select max(watered_at) from plant_watering_events where plant_id=?) as "lastWateredAt",
                   (select next_watering_instruction from plant_reminder_state where plant_id=?) as "nextWateringInstruction",
                   (select field_next_water_check_at from plant_reminder_state where plant_id=?) as "nextWateringAt"
            """,plant,plant,plant));
        detail.put("careReminderDue", reminderRead.hasDue(plant));
        return detail;
    }

    @Transactional
    public Optional<Map<String,Object>> editDetails(long plant, String name, String room, String description, String species) {
        String normalizedName = detailText(name, 160, "Name");
        if (normalizedName == null) throw new IllegalArgumentException("Enter a plant name");
        String normalizedSpecies = detailText(species, 120, "Species");
        var details = db.queryForList("""
            update plants set name=?,location=?,journal_description=?,updated_at=now()
            where id=? and status='ACTIVE'
            returning name, location, journal_description as description, coalesce(species_label,species) as species, genus
            """, normalizedName, detailText(room, 120, "Room"), detailText(description, 4000, "Description"), plant)
            .stream().findFirst();
        // Older clients omit species. An explicit empty value clears the identification.
        if (species != null) {
            details.filter(row -> !Objects.equals(row.get("species"), normalizedSpecies)).ifPresent(row -> {
                db.update("""
                    update plants
                    set species_label=?, field_identity_confirmed=true, species=null, genus=null,
                        variety=null, class_name=null, taxonomic_family=null
                    where id=?
                    """, normalizedSpecies, plant);
                row.put("species", normalizedSpecies);
                row.put("genus", null);
            });
        }
        return details;
    }

    private static String detailText(String value,int limit,String label){
        if(value==null) return null;
        String text=value.strip();
        if(text.length()>limit) throw new IllegalArgumentException(label+" must be at most "+limit+" characters");
        if(text.indexOf('\0')>=0) throw new IllegalArgumentException(label+" contains an unsupported character");
        return text.isEmpty()?null:text;
    }

    static boolean onOrBeforeLocalToday(OffsetDateTime due,Instant now,ZoneId zone){
        return !due.atZoneSameInstant(zone).toLocalDate().isAfter(now.atZone(zone).toLocalDate());
    }

    private void lockPlant(long plant){
        if(db.queryForList("select id from plants where id=? and status='ACTIVE' for update",plant).isEmpty())
            throw new IllegalArgumentException("Plant not found");
    }
    public record Job(UUID id,String status,int attempts) {}
    @Transactional
    public Job submit(long plant,UUID id,String rawNote,MultipartFile file) throws IOException {
        String note=rawNote==null||rawNote.isBlank()?null:rawNote.strip();
        if(note!=null&&note.codePointCount(0,note.length())>180) throw new IllegalArgumentException("Keep the note to 180 characters.");
        boolean hasPhoto=file!=null&&!file.isEmpty();
        if(hasPhoto&&file.getSize()>8L*1024*1024)throw new IllegalArgumentException("Photo must be 8 MB or smaller.");
        if(!hasPhoto&&note==null) throw new IllegalArgumentException("Add a note or a photo.");
        byte[] photo=hasPhoto?file.getBytes():null;
        String mime=null;
        if(hasPhoto){
            if(photo.length>=3&&(photo[0]&255)==255&&(photo[1]&255)==216&&(photo[2]&255)==255) mime="image/jpeg";
            else if(photo.length>=8&&Arrays.equals(Arrays.copyOf(photo,8),new byte[]{(byte)137,80,78,71,13,10,26,10})) mime="image/png";
            else throw new IllegalArgumentException("Use a JPEG or PNG photo.");
        }
        String fingerprint;
        try{
            MessageDigest digest=MessageDigest.getInstance("SHA-256");
            if(note!=null)digest.update(note.getBytes(StandardCharsets.UTF_8));
            digest.update((byte)0);
            if(photo!=null)digest.update(photo);
            fingerprint=HexFormat.of().formatHex(digest.digest());
        } catch(NoSuchAlgorithmException impossible){throw new AssertionError(impossible);}
        lockPlant(plant);
        db.update("""
          insert into field_updates(id,plant_id,note,photo,mime,fingerprint) values(?,?,?,?,?,?)
          on conflict(id) do nothing
          """,id,plant,note,photo,mime,fingerprint);
        var jobs=db.query("select id,status,attempts from field_updates where id=? and plant_id=? and fingerprint=? and dismissed_at is null",
          (rs,n)->new Job(rs.getObject(1,UUID.class),rs.getString(2),rs.getInt(3)),id,plant,fingerprint);
        if(jobs.isEmpty())throw new IllegalArgumentException("This request ID belongs to a different update.");
        return jobs.get(0);
    }
    @Transactional
    public void retry(long plant,UUID id){
        lockPlant(plant);
        int changed=db.update("update field_updates set status='PENDING',attempts=0,run_after=now(),lease=null where id=? and plant_id=? and status='FAILED' and dismissed_at is null",id,plant);
        if(changed!=1)throw new IllegalArgumentException("Only a failed, undismissed update can be retried.");
    }
    enum Dismissal { DISMISSED, NOT_FOUND, NOT_FAILED }
    @Transactional
    public Dismissal dismiss(long plant,UUID id){
        lockPlant(plant);
        // Retry and dismiss take the same plant lock, and neither can change a running/saved job.
        int changed=db.update("""
            update field_updates set dismissed_at=now()
            where id=? and plant_id=? and status='FAILED' and dismissed_at is null
            """,id,plant);
        if(changed==1)return Dismissal.DISMISSED;
        var prior=db.query("select dismissed_at is not null from field_updates where id=? and plant_id=?",
          (rs,n)->rs.getBoolean(1),id,plant);
        return prior.isEmpty()?Dismissal.NOT_FOUND:
          prior.get(0)?Dismissal.DISMISSED:Dismissal.NOT_FAILED;
    }
    record Media(byte[] bytes,String mime){}
    Optional<Media> media(UUID id){
        return db.query("select photo,mime from field_updates where id=? and status='SAVED' and photo is not null",
          (rs,n)->new Media(rs.getBytes(1),rs.getString(2)),id).stream().findFirst();
    }
    @Transactional
    public void water(long plant,UUID id){
        lockPlant(plant);
        var receipts=db.queryForList("select plant_id from field_water_receipts where id=?",id);
        if(!receipts.isEmpty()) {
            if(!Objects.equals(receipts.get(0).get("plant_id"),plant))throw new IllegalArgumentException("Watering receipt belongs to another plant.");
            return;
        }
        db.update("insert into plant_reminder_state(plant_id) values(?) on conflict(plant_id) do nothing",plant);
        Long event=db.queryForObject("insert into plant_watering_events(plant_id,watered_at) values(?,now()) returning id",Long.class,plant);
        db.update("""
          insert into field_water_receipts(id,plant_id,event_id,prior_due,prior_overdue,prior_instruction,prior_check_at)
          select ?,plant_id,?,watering_due,watering_overdue,next_watering_instruction,field_next_water_check_at from plant_reminder_state where plant_id=?
          """,id,event,plant);
        String freq=db.query("select watering_frequency from plant_analyses where plant_id=? and status='COMPLETED' and analysis_type='REGISTRATION' order by created_at desc,id desc limit 1",
            rs->rs.next()?rs.getString(1):null,plant);
        Integer days=intervalDays(freq);
        String instruction=days!=null?"Check soil in "+days+(days==1?" day.":" days."):
          freq==null||freq.isBlank()?"Watering logged. No watering interval is set.":"Watering logged. Check soil according to this plant's care guidance: "+freq;
        db.update("update plant_reminder_state set watering_due=false,watering_overdue=false,next_watering_instruction=?,field_next_water_check_at=now()+make_interval(days=>?::int) where plant_id=?",instruction,days,plant);
    }
    /** Do not invent a date for a qualitative schedule such as "when the soil is dry". */
    static Integer intervalDays(String freq){
        if(freq==null)return null;
        String f=freq.strip().toLowerCase(Locale.ROOT);
        if(f.contains("twice a week")||f.contains("twice weekly")||f.contains("2x per week"))return 3;
        if(f.contains("biweekly")||f.contains("bi-weekly")||f.contains("fortnight"))return 14;
        if(f.equals("daily")||f.contains("every day"))return 1;
        if(f.equals("weekly")||f.contains("every week")||f.contains("once a week"))return 7;
        if(f.equals("monthly")||f.contains("every month"))return 30;
        var m=java.util.regex.Pattern.compile("(?:every\\s+)?(\\d{1,3})\\s*(day|week|month)s?").matcher(f);
        if(!m.matches())return null;
        int value=Integer.parseInt(m.group(1))*switch(m.group(2)){case "week"->7;case "month"->30;default->1;};
        return value>0&&value<=730?value:null;
    }
    @Transactional
    public void undo(long plant,UUID id){
        lockPlant(plant);
        var r=db.queryForList("select * from field_water_receipts where id=? and plant_id=? for update",id,plant);
        if(r.isEmpty())throw new IllegalArgumentException("Watering receipt not found.");
        if(Boolean.TRUE.equals(r.get(0).get("undone")))return;
        Object event=r.get(0).get("event_id");
        Long last=db.queryForObject("select id from plant_watering_events where plant_id=? order by watered_at desc,id desc limit 1",Long.class,plant);
        if(!Objects.equals(last,event))throw new IllegalArgumentException("A later watering has already been logged.");
        db.update("""
           update plant_reminder_state s set watering_due=r.prior_due,watering_overdue=r.prior_overdue,next_watering_instruction=r.prior_instruction,field_next_water_check_at=r.prior_check_at
           from field_water_receipts r where s.plant_id=r.plant_id and r.id=?
           """,id);
        db.update("delete from plant_watering_events where id=? and plant_id=?",event,plant);
        db.update("update field_water_receipts set undone=true where id=?",id);
    }
}
