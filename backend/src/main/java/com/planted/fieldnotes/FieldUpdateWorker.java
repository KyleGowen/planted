package com.planted.fieldnotes;

import org.slf4j.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;
import java.util.*;

/**
 * A fenced, expiring lease survives restarts. Network analysis is outside the transaction.
 * Every journal row, media reference, hero change, suggestion and receipt are published together.
 * Expired workers cannot write even if their network request eventually returns.
 */
@Component
class FieldUpdateWorker {
    private static final Logger LOG=LoggerFactory.getLogger(FieldUpdateWorker.class);
    private static final int MAX_ATTEMPTS=3;
    private final JdbcTemplate db; private final TransactionTemplate tx; private final AdviceEngine engine;
    private final int retrySeconds;
    FieldUpdateWorker(JdbcTemplate db,TransactionTemplate tx,AdviceEngine engine,@Value("${planted.field-notes.retry-seconds:10}") int retrySeconds){
        this.db=db; this.tx=tx;this.engine=engine;this.retrySeconds=Math.max(1,retrySeconds);
    }
    record Work(UUID id,long plant,String note,byte[] photo,String mime,UUID lease,int attempts){}
    @Scheduled(fixedDelayString="${planted.field-notes.poll-ms:1000}")
    public void work(){
        var job=claim();
        if(job==null)return;
        try{
            String context=db.queryForObject("""
                  select concat_ws('; ',nullif(p.species_label,''),'Growing context: '||p.growing_context,
                       'Days since last watering: '||(select current_date-max(watered_at)::date
                            from plant_watering_events where plant_id=p.id),
                       'Watering events in the last 14 days: '||(select count(*) from plant_watering_events
                            where plant_id=p.id and watered_at>=now()-interval '14 days'),
                       'Recent observations: '||(select string_agg(left(note_text,180),'; ' order by created_at desc,id desc) from
                            (select id,note_text,created_at from plant_history_entries where plant_id=p.id
                             and note_text is not null order by created_at desc,id desc limit 3) recent))
                  from plants p where p.id=?
                  """,String.class,job.plant);
            AdviceEngine.Suggestion advice=engine.suggest(context,job.note,job.photo,job.mime);
            tx.executeWithoutResult(t->publish(job,advice));
        }catch(RuntimeException e){
            LOG.warn("Field update {} attempt {} did not publish ({})",job.id,job.attempts,e.getClass().getSimpleName());
            boolean temporary=!(e instanceof AdviceEngine.Unavailable a)||a.retryable;
            db.update("""
                 update field_updates set status=?, lease=null,run_after=now()+make_interval(secs=>?)
                 where id=? and status='RUNNING' and lease=?
                 """,temporary&&job.attempts<MAX_ATTEMPTS?"PENDING":"FAILED",Math.min(300,retrySeconds*(1<<(job.attempts-1))),job.id,job.lease);
        }
    }
    private Work claim(){
        UUID lease=UUID.randomUUID();
        return tx.execute(t->{
            db.update("update field_updates set status='FAILED',lease=null where status='RUNNING' and run_after<=now() and attempts>=?",MAX_ATTEMPTS);
            var list=db.query("""
                 with picked as (
                    select id from field_updates where status in('RUNNING','PENDING') and run_after<=now()
                    and attempts<? order by run_after,created_at for update skip locked limit 1
                 )
                 update field_updates u set status='RUNNING',attempts=attempts+1,lease=?,run_after=now()+interval '60 seconds'
                 from picked where u.id=picked.id returning u.id,u.plant_id,u.note,u.photo,u.mime,u.lease,u.attempts
                 """,(r,n)->new Work(r.getObject(1,UUID.class),r.getLong(2),r.getString(3),r.getBytes(4),r.getString(5),r.getObject(6,UUID.class),r.getInt(7)),MAX_ATTEMPTS,lease);
            return list.isEmpty()?null:list.get(0);
        });
    }
    private void publish(Work j,AdviceEngine.Suggestion advice){
        // Match submit/retry/dismiss lock order so a replay cannot deadlock with publication.
        if(db.queryForList("select id from plants where id=? and status='ACTIVE' for update",j.plant).isEmpty())
            throw new AdviceEngine.Unavailable(false);
        if(db.queryForList("select id from field_updates where id=? and lease=? and status='RUNNING' for update",j.id,j.lease).isEmpty())return;
        Long img=null;
        if(j.photo!=null){
            img=db.queryForObject("""
                insert into plant_images(plant_id,image_type,storage_type,storage_path,mime_type,captured_at)
                select plant_id,'ORIGINAL_UPLOAD','URL','/api/field-notes/photos/'||id,mime,created_at from field_updates where id=? returning id
                """,Long.class,j.id);
            // If jobs finish out of order, never replace newer photography with an earlier staged upload.
            db.update("""
                update plants p set primary_image_id=?,updated_at=now() where p.id=? and not exists (
                    select 1 from plant_images i,field_updates u where i.id=p.primary_image_id and u.id=?
                    and coalesce(i.captured_at,i.created_at)>u.created_at)
                """,img,j.plant,j.id);
        }
        Long history=db.queryForObject("insert into plant_history_entries(plant_id,note_text,image_id,created_at) select plant_id,note,?,created_at from field_updates where id=? returning id",Long.class,img,j.id);
        db.update("update field_updates set status='SAVED',history_id=?,suggestion=?,suggestion_kind=?,lease=null where id=? and lease=?",
            history,advice==null?null:advice.text(),advice==null?null:advice.kind().name(),j.id,j.lease);
    }
}
