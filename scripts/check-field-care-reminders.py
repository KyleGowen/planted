#!/usr/bin/env python3
"""Exercisable contract checks using only the previously created synthetic Postgres container.

Build the backend first. The test creates and drops its own randomly named database, starts
its own loopback-only API, then leaves the real/common preview alone.
Use PLANTED_REMINDER_BROWSER=/path/to/isolated/frontend to also exercise both browser viewports.
"""
import json
import os
import pathlib
import re
import shutil
import socket
import subprocess as sp
import tempfile
import time
import urllib.error
import urllib.request
import uuid
from datetime import date, timedelta

ROOT = pathlib.Path(__file__).resolve().parents[1]
DB = "field_reminders_gate_" + uuid.uuid4().hex[:12]
CONTAINER = "planted-field-notes-fixture"
API_PORT = int(os.environ.get("FIELD_REMINDER_API_PORT", "28153"))
WEB_PORT = int(os.environ.get("FIELD_REMINDER_WEB_PORT", "23153"))
API = f"http://127.0.0.1:{API_PORT}/api/field-notes"
WEB = f"http://127.0.0.1:{WEB_PORT}"
JAR = ROOT / "backend/target/planted-backend-0.0.1-SNAPSHOT.jar"

def sql(query, db=DB):
    return sp.run(["docker","exec","-i",CONTAINER,"psql","-XAtq","-v","ON_ERROR_STOP=1",
                   "-U","planted","-d",db],input=query,text=True,capture_output=True,check=True).stdout.strip()

def check_open(port):
    with socket.socket() as conn:
        conn.bind(("127.0.0.1", port))

def http(path, body=None, method="GET", status=200, origin=API):
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(origin + path, data=data, method=method,
                                     headers={"Content-Type":"application/json"} if data is not None else {})
    try:
        with urllib.request.urlopen(request,timeout=5) as response:
            code, content = response.status, response.read()
    except urllib.error.HTTPError as response:
        code, content = response.code, response.read()
    assert code == status, (method, path, code, content[:500])
    return json.loads(content) if content and content.lstrip().startswith((b"{", b"[")) else content

def until(fn, seconds=25):
    end = time.monotonic() + seconds
    error = None
    while time.monotonic() < end:
        try:
            if fn(): return
        except (AssertionError, urllib.error.URLError, OSError) as exc:
            error = exc
        time.sleep(.2)
    raise AssertionError(f"Timed out waiting; last error: {error}")

def reqid():
    return str(uuid.uuid4())

def create(plant, kind, day, repeat=None, key=None, status=201):
    return http("/reminders", {"requestId": key or reqid(), "plantId": plant, "kind": kind,
                              "dueOn": day.isoformat(), "repeatDays": repeat}, "POST", status)

def rows():
    return {r["id"]:r for r in http("/reminders")["reminders"]}

def action(row, command, status=200, key=None):
    return http(f"/reminders/{row['id']}/actions", {"requestId":key or reqid(), "action":command,
                "expectedRevision":row["revision"]}, "POST", status)

def undo(key, status=200):
    return http(f"/reminders/operations/{key}/undo", method="POST", status=status)

def clear(key):
    return http("/reminders/clear-overdue", {"requestId": key}, "POST")

def fixture():
    today = date.fromisoformat(sql("select (now() at time zone 'UTC')::date"))
    a=int(sql("insert into plants(name,location) values ('Gate fern','East window') returning id"))
    b=int(sql("insert into plants(name,location) values ('Gate jade','West window') returning id"))
    sql(f"""insert into plant_images(plant_id,image_type,storage_type,storage_path,mime_type)
          values ({a},'ORIGINAL_UPLOAD','LOCAL','fixture.svg','image/svg+xml'),
                 ({b},'ORIGINAL_UPLOAD','LOCAL','fixture.svg','image/svg+xml');
          update plants set primary_image_id=(select min(id) from plant_images i where i.plant_id=plants.id);
          insert into plant_analyses(plant_id,analysis_type,status,watering_frequency,fertilizer_frequency)
            values ({a},'REGISTRATION','COMPLETED','weekly','every 14 days');
          insert into plant_reminder_state(plant_id,field_next_water_check_at,watering_due,watering_overdue)
            values ({a}, now()-interval '10 days', true, true);""")
    return a,b,today

def contract(a,b,today):
    on = lambda offset:today+timedelta(days=offset)
    create_request=reqid()
    past=create(a,"CHECK",on(-4),key=create_request)["id"]
    assert create(a,"CHECK",on(-4),key=create_request)["id"] == past
    create(a,"CHECK",on(-3),key=create_request,status=400)
    repeat=create(a,"CHECK",on(-3),3)["id"]
    today_key=create(b,"CHECK",on(0))["id"]
    future=create(b,"FERTILIZE",on(7))["id"]
    before=rows()
    legacy=next(r for r in before.values() if r["kind"]=="WATER" and r["plantId"]==a)
    assert (before[past]["group"],before[today_key]["group"],before[future]["group"])==("PAST_DUE","TODAY","COMING_UP")
    assert legacy["group"]=="PAST_DUE" and legacy["daysLate"]==10
    a_history=http(f"/plants/{a}")["history"]
    assert http(f"/plants/{a}")["careReminderDue"] is True
    k=reqid()
    receipt=clear(k)
    assert receipt["changedCount"]==3 and clear(k)==receipt
    after=rows()
    assert past not in after and after[repeat]["dueOn"]==on(0).isoformat()
    assert after[legacy["id"]]["dueOn"]==on(4).isoformat()
    assert after[today_key]==before[today_key] and after[future]==before[future]
    assert http(f"/plants/{a}")["history"]==a_history
    assert int(sql("select count(*) from plant_watering_events"))==0
    action(before[repeat],"SNOOZE",status=400)  # stale revision; don't snooze the new occurrence
    assert undo(k)["undone"] and undo(k)["undone"]
    restored=rows()
    assert all(restored[r]["dueOn"]==before[r]["dueOn"] for r in (past,repeat,today_key,future,legacy["id"]))
    assert http(f"/plants/{a}")["history"]==a_history
    print("PASS groups, idempotence, clear only overdue, recurring due-today preserved, and exact Undo",flush=True)

    snoozed=action(restored[past],"SNOOZE")
    assert (rows()[past]["group"],rows()[past]["dueOn"],rows()[past]["snoozed"])==("COMING_UP",on(1).isoformat(),True)
    assert http(f"/plants/{a}")["history"]==a_history
    undo(snoozed["operationId"])
    assert rows()[past]["group"]=="PAST_DUE"
    check=action(rows()[today_key],"LOG")
    assert [h["note"] for h in http(f"/plants/{b}")["history"]] == ["Soil checked"]
    assert int(sql("select count(*) from plant_watering_events"))==0
    undo(check["operationId"])
    fert=action(rows()[future],"LOG")
    assert [h["note"] for h in http(f"/plants/{b}")["history"]] == ["Fertilized"]
    undo(fert["operationId"])
    assert http(f"/plants/{b}")["history"]==[]
    print("PASS snooze leaves care untouched, check is not watering, fertilizer history and record Undo",flush=True)

    custom_water=create(a,"WATER",on(0),7)["id"]
    future_water=create(a,"WATER",on(8))["id"]
    key=reqid()
    for _ in range(2):
        assert http(f"/plants/{a}/watered?requestId={key}",method="POST")=={"id":key}
    assert rows()[custom_water]["dueOn"]==on(7).isoformat()
    assert rows()[future_water]["dueOn"]==on(8).isoformat()
    assert [h["note"] for h in http(f"/plants/{a}")["history"]] == ["Watered"]
    http(f"/plants/{a}/watered/{key}",method="DELETE",status=204)
    assert rows()[custom_water]["dueOn"]==on(0).isoformat() and http(f"/plants/{a}")["history"]==a_history
    print("PASS one-tap Watered keeps response idempotent, advances matching reminder, and restores both on Undo",flush=True)

    newest=clear(reqid())
    res=action(rows()[repeat],"SNOOZE")
    undo(newest["operationId"],status=400)
    assert past not in rows() and rows()[repeat]["snoozed"]
    undo(res["operationId"])
    print("PASS overlapping changes cannot be overwritten by stale Undo",flush=True)
    # New unique fixtures for the UI. Do not reuse the user's or the check's historical entries:
    # the UI test matches these independent names, and only writes to this temporary database.
    create(b,"CHECK",on(-2))
    create(b,"CHECK",on(-3))
    create(b,"WATER",on(0))
    create(b,"PRUNE",on(5))

def run():
    assert JAR.exists(),"Build the backend JAR first."
    assert sql("select current_database()","planted_fixture")=="planted_fixture"
    frontend=os.environ.get("PLANTED_REMINDER_BROWSER")
    check_open(API_PORT)
    if frontend: check_open(WEB_PORT)
    sql("create database "+DB,"planted_fixture")
    with tempfile.TemporaryDirectory(prefix="planted-reminders-") as tmp:
        folder=pathlib.Path(tmp)
        (folder/"api").mkdir()
        jar=shutil.copy2(JAR,folder/"suite.jar")
        shutil.copy2(ROOT/"scripts/field-notes-demo-study.svg",folder/"api/fixture.svg")
        processes=[]
        errors=[]
        def start(cmd,cwd,log,env=None):
            stream=(folder/log).open("wb")
            errors.append((stream,folder/log))
            proc=sp.Popen(cmd,cwd=cwd,env=env,stdout=stream,stderr=sp.STDOUT)
            processes.append(proc)
            return proc
        try:
            env=dict(os.environ)
            env.pop("OPENAI_API_KEY",None)
            start(["java","-jar",jar,"--spring.profiles.active=local,field-notes-demo",
                f"--server.port={API_PORT}","--server.address=127.0.0.1",
                f"--spring.datasource.url=jdbc:postgresql://127.0.0.1:25434/{DB}",
                "--spring.datasource.username=planted","--spring.datasource.password=fixture_only",
                "--planted.openai.api-key=","--planted.weather.enabled=false","--planted.outdoor-reminder-refresh.enabled=false",
                f"--planted.storage.local-path={folder}/api",
                f"--planted.cors.allowed-origin-patterns[0]={WEB}"],folder,"api.log",env)
            until(lambda:isinstance(http("/reminders"),dict),30)
            a,b,today=fixture()
            contract(a,b,today)
            if frontend:
                env.update({"PLANTED_API_PROXY_ORIGIN":f"http://127.0.0.1:{API_PORT}"})
                start(["node", "node_modules/next/dist/bin/next", "dev", "-H","127.0.0.1","-p",str(WEB_PORT)],
                      frontend,"web.log",env)
                until(lambda: b"Care reminders" in http("/field-notes/reminders",origin=WEB),60)
                env.update({"PLANTED_E2E_CONFIRM_SYNTHETIC":"yes","FIELD_REMINDER_TEST_URL":WEB})
                sp.run(["node",str(ROOT/"frontend/scripts/field-care-reminders-browser.mjs")],
                       env=env,cwd=frontend,check=True,timeout=165)
        except BaseException:
            for stream,name in errors:
                stream.flush()
                print(name.name,name.read_text()[-5000:],flush=True)
            raise
        finally:
            for p in reversed(processes):
                if p.poll() is None:
                    p.terminate()
                    try:p.wait(12)
                    except sp.TimeoutExpired:p.kill();p.wait()
            for stream,_ in errors: stream.close()
            # The name is generated by this executable and the fixed container is synthetic.
            assert re.fullmatch(r"field_reminders_gate_[0-9a-f]{12}",DB)
            sql("drop database "+DB+" with (force)","planted_fixture")

if __name__=="__main__":
    run()
