#!/usr/bin/env python3
"""Black-box safety gates. Only a private test DB on planted-field-notes-fixture is touched.
Requires a packaged backend JAR, psql, Docker, curl, and the documented loopback fixture.
Creates a random database on that container; drops only the database this run created.
"""
import base64, json, os, pathlib, shutil, signal, socket, subprocess as sp, tempfile, time, uuid
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
ROOT=pathlib.Path(__file__).resolve().parents[1]
DB='field_gate_'+uuid.uuid4().hex[:12]
PG='planted-field-notes-fixture'
PORT=int(os.environ.get('FIELD_NOTES_GATE_PORT','28081'))
API=f'http://127.0.0.1:{PORT}/api/field-notes'
def sql(q,database=DB):
    return sp.run(['docker','exec','-i',PG,'psql','-XAtq','-v','ON_ERROR_STOP=1','-U','planted','-d',database],input=q,text=True,capture_output=True,check=True).stdout.strip()
def curl(path,*args,expected=200,raw=False,return_status=False):
    p=sp.run(['curl','--noproxy','*','--max-time','7','-sS','-w','%{http_code}',*args,API+path],capture_output=True,check=True)
    data,status=p.stdout[:-3],int(p.stdout[-3:])
    assert status in (expected if isinstance(expected,tuple) else (expected,)),(path,status,data[:250])
    if return_status:return status
    return data if raw or not data else json.loads(data)
def wait(f,seconds=25):
    end=time.monotonic()+seconds; err=None
    while time.monotonic()<end:
        try:
            result=f()
            if result:return result
        except (sp.CalledProcessError,AssertionError) as e:err=e
        time.sleep(.15)
    raise AssertionError('Timed out: '+str(err))
def run():
    assert sql("select current_database()","planted_fixture")=="planted_fixture"
    jar=ROOT/'backend'/'target'/'planted-backend-0.0.1-SNAPSHOT.jar'
    assert jar.exists(),'Build backend with mvn package first.'
    with socket.socket() as sock:sock.bind(('127.0.0.1',PORT))
    sql('create database '+DB,'planted_fixture')
    with tempfile.TemporaryDirectory(prefix='planted-field-gate-') as tmp:
        jar=pathlib.Path(shutil.copy2(jar,pathlib.Path(tmp)/'field-notes-gate.jar'))
        logs=open(pathlib.Path(tmp)/'backend.log','wb')
        proc=None
        def start():
            nonlocal proc
            env=dict(os.environ);env.pop('OPENAI_API_KEY',None)
            proc=sp.Popen(['java','-jar',str(jar),'--spring.profiles.active=local,field-notes-demo',
                '--server.address=127.0.0.1',f'--server.port={PORT}',f'--spring.datasource.url=jdbc:postgresql://127.0.0.1:25434/{DB}',
                '--spring.datasource.username=planted','--spring.datasource.password=fixture_only',
                '--planted.openai.api-key=','--planted.weather.enabled=false','--planted.outdoor-reminder-refresh.enabled=false',
                '--planted.field-notes.poll-ms=250','--planted.field-notes.retry-seconds=1',
                f'--planted.storage.local-path={tmp}/media'],cwd=tmp,env=env,stdout=logs,stderr=sp.STDOUT)
            wait(lambda:proc.poll() is None and isinstance(curl('/plants'),list),30)
        def stop(hard=False):
            nonlocal proc
            if proc and proc.poll() is None:
                proc.send_signal(signal.SIGKILL if hard else signal.SIGTERM);proc.wait(15)
            proc=None
        try:
            start()
            cue=int(sql("insert into plants(name, latitude, longitude) values('Cue fern',32.8,-117.0) returning id"))
            cue_path=f'/plants/{cue}'
            def due(expected):
                assert curl(cue_path)['careReminderDue'] is expected
            due(False)  # No reminder row.
            sql(f"insert into plant_reminder_state(plant_id,health_attention_needed) values({cue},true)")
            due(False)  # A health flag is not a reminder.
            sql(f"update plant_reminder_state set watering_overdue=true where plant_id={cue}")
            due(True)   # Legacy watering flags when there is no date.
            sql(f"update plant_reminder_state set field_next_water_check_at=now()+interval '2 days' where plant_id={cue}")
            due(False)  # A concrete future watering date supersedes stale watering flags.
            sql(f"""update plant_reminder_state
                  set field_next_water_check_at=(((now() at time zone 'America/Los_Angeles')::date + time '23:59')
                      at time zone 'America/Los_Angeles'),watering_overdue=false where plant_id={cue}""")
            due(True)   # Due later today in the plant zone, independent of UTC day and time of day.
            sql(f"update plant_reminder_state set field_next_water_check_at=now()-interval '2 days' where plant_id={cue}")
            due(True)   # Past scheduled date is overdue without legacy flags.
            sql(f"update plant_reminder_state set field_next_water_check_at=now()+interval '2 days',fertilizer_due=true where plant_id={cue}")
            due(True)   # Due fertilizer counts; future watering does not suppress it.
            sql(f"update plant_reminder_state set fertilizer_due=false,pruning_due=true where plant_id={cue}")
            due(True)   # Existing prune reminder counts independently too.
            print('PASS due-today/overdue, plant-local day, future only, no reminder, and no health-only cue',flush=True)
            if os.environ.get('FIELD_NOTES_CARE_CUE_ONLY')=='yes':return
            plant=int(sql("insert into plants(name,species_label,location) values('Test fern','Never rename me','Test alcove') returning id"))
            sql(f"insert into plant_analyses(plant_id,analysis_type,status,watering_frequency) values({plant},'REGISTRATION','COMPLETED','weekly');insert into plant_reminder_state(plant_id,watering_due,watering_overdue,fertilizer_due,next_watering_instruction) values({plant},true,true,true,'Old instruction')")
            path=f'/plants/{plant}'; water=uuid.uuid4()
            for i in range(2):curl(path+'/watered?requestId='+str(water),'-X','POST')
            detail=curl(path); assert len(detail['history'])==1 and detail['watering']['nextWateringAt']
            assert sql(f"select (not watering_due and not watering_overdue and fertilizer_due and field_next_water_check_at between now()+interval '6 days 23 hours' and now()+interval '7 days 1 hour') from plant_reminder_state where plant_id={plant}")=='t'
            curl(path+'/watered/'+str(water),'-X','DELETE',expected=204)
            curl(path+'/watered?requestId='+str(water),'-X','POST')
            assert curl(path)['history']==[] and sql(f"select (watering_due and watering_overdue and fertilizer_due and next_watering_instruction='Old instruction' and field_next_water_check_at is null) from plant_reminder_state where plant_id={plant}")=='t'
            print('PASS independent watering + scheduled date + idempotency + exact undo',flush=True)
            photo=pathlib.Path(tmp)/'sample.png'
            photo.write_bytes(base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4ZkAAAAASUVORK5CYII='))
            def submit(j,n,with_photo=False,expected=202):
                args=['-F','requestId='+str(j),'-F','note='+n]
                if with_photo:args+=['-F','photo=@'+str(photo)+';type=image/png']
                return curl(path+'/updates',*args,expected=expected)
            def state(j):return sql(f"select status from field_updates where id='{j}'")
            def count(t):return int(sql('select count(*) from '+t))
            # Fail after the worker has inserted an image and changed the hero, before inserting history.
            sql("""create function reject_publication() returns trigger language plpgsql as $$
                     begin raise exception 'synthetic partial-transaction failure'; end $$;
                   create trigger reject_publication before insert on plant_history_entries for each row execute function reject_publication();""")
            j=uuid.uuid4()
            received=submit(j,'Leaf check',True);assert received['status']=='PENDING'
            curl('/photos/'+str(j),expected=404,raw=True)
            wait(lambda:state(j)=='FAILED')
            assert count('plant_images')==0 and count('plant_history_entries')==0 and not curl(path).get('photoUrl')
            assert sql(f"select (attempts=3 and octet_length(photo)>0) from field_updates where id='{j}'")=='t'
            sql('drop trigger reject_publication on plant_history_entries')
            curl(path+'/updates/'+str(j)+'/retry','-X','POST',expected=202)
            wait(lambda:state(j)=='SAVED')
            assert submit(j,'Leaf check',True)['status']=='SAVED'
            submit(j,'Changed payload',True,expected=400)
            detail=curl(path);assert detail['species']=='Never rename me' and detail['photoUrl'].endswith(str(j))
            assert len(detail['history'])==1 and detail['history'][0]['note']=='Leaf check' and detail['history'][0]['suggestion']
            assert count('plant_images')==1 and curl('/photos/'+str(j),raw=True)==photo.read_bytes()
            print('PASS pending -> injected partial failure x3 -> full rollback -> retry same draft -> committed exactly once; image byte match',flush=True)
            # A queued/saved update cannot be dismissed, and IDs are scoped to the requested plant.
            before_dismiss=curl(path)
            pending=uuid.uuid4()
            sql(f"insert into field_updates(id,plant_id,note,fingerprint,run_after) values('{pending}',{plant},'Queued check','gate-pending',now()+interval '1 hour')")
            curl(path+'/updates/'+str(pending),'-X','DELETE',expected=409,raw=True)
            curl(path+'/updates/'+str(j),'-X','DELETE',expected=409,raw=True)
            d=uuid.uuid4()
            submit(d,'[fixture:offline]',True)
            wait(lambda:state(d)=='FAILED')
            second=int(sql("insert into plants(name) values('Other test plant') returning id"))
            curl(f'/plants/{second}/updates/{d}','-X','DELETE',expected=404,raw=True)
            url=path+'/updates/'+str(d)
            curl(url,'-X','DELETE',expected=204)
            first_timestamp=sql(f"select dismissed_at from field_updates where id='{d}'")
            assert first_timestamp and state(d)=='FAILED'
            curl(url,'-X','DELETE',expected=204)
            assert sql(f"select dismissed_at from field_updates where id='{d}'")==first_timestamp
            curl(url+'/retry','-X','POST',expected=400)
            submit(d,'[fixture:offline]',True,expected=400)
            curl('/photos/'+str(d),expected=404,raw=True)
            after_dismiss=curl(path)
            assert all(u['id']!=str(d) for u in after_dismiss['updates'])
            assert after_dismiss['history']==before_dismiss['history'] and after_dismiss['watering']==before_dismiss['watering']
            assert after_dismiss['photoUrl']==before_dismiss['photoUrl'] and count('plant_images')==1
            # Simultaneous retry/dismiss on a newly failed job has exactly one winner.
            r=uuid.uuid4()
            submit(r,'[fixture:offline]')
            wait(lambda:state(r)=='FAILED')
            race_path=path+'/updates/'+str(r)
            barrier=Barrier(2)
            def race(method, suffix, statuses):
                barrier.wait()
                return curl(race_path+suffix,'-X',method,expected=statuses,raw=True,return_status=True)
            with ThreadPoolExecutor(2) as pool:
                discard=pool.submit(race,'DELETE','',(204,409))
                retry=pool.submit(race,'POST','/retry',(202,400))
                assert (discard.result(),retry.result()) in ((204,400),(409,202))
            print('PASS failed-only dismissal, plant ownership, idempotence, no visible writes, and concurrent Retry exclusion',flush=True)
            if os.environ.get('FIELD_NOTES_DISMISS_GATE_ONLY')=='yes':return
            # Abruptly kill the real JVM while it is publishing; Postgres rolls the transaction back.
            sql("""create function sleeping_publication() returns trigger language plpgsql as $$
                    begin if new.note_text='Crash recovery' then perform pg_sleep(10); end if; return new; end $$;
                   create trigger sleeping_publication before insert on plant_history_entries for each row execute function sleeping_publication();""")
            k=uuid.uuid4();submit(k,'Crash recovery')
            wait(lambda:state(k)=='RUNNING')
            stop(hard=True);sql('drop trigger sleeping_publication on plant_history_entries')
            assert count('plant_history_entries')==1
            start()
            wait(lambda:state(k)=='SAVED',75)
            assert count('plant_history_entries')==2 and submit(k,'Crash recovery')['status']=='SAVED'
            print('PASS actual JVM termination, restart, lease expiry and replay without a duplicate',flush=True)
        except BaseException:
            print(sql("select id,status,attempts,run_after,now() from field_updates")); print('JVM status:',proc.poll() if proc else None); logs.flush(); print((pathlib.Path(tmp)/'backend.log').read_text()[-6000:]);raise
        finally:
            stop();logs.close()
            sql('drop database '+DB+' with (force)','planted_fixture')
if __name__=='__main__': run()
