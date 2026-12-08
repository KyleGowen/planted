# Field Notes first flow

An opt-in route, **/field-notes**, and a Spring API under **/api/field-notes**. Legacy screens and routes remain available. Existing plant identity is read-only in this flow.

**Try it:** open a plant. Tap **Watered**, then **Undo**; check the journal and next watering date. Add a short note, an optional JPEG/PNG, or just the photo. On phone, keyboard dictation works in the note field. Navigate away and return: the pending update belongs to the plant on the server. Once analysis succeeds, history, advice and any new hero image appear together.

### Verification environment (synthetic data only)

Do not set these ports or datasource options to your actual instance. Do not run this experiment on a household database: this branch forks the V48 baseline, while a local WIP V49 needs integration before testing any real migration. No merge or public deployment is part of this slice.

Prerequisites: JDK 17, Maven, Node 20.9+ and npm, Docker, Python 3, curl, Chrome/Chromium for viewport tests. From the worktree root, create a **fresh** fixture, not a volume shared with the existing project:

```sh
docker run -d --name planted-field-notes-fixture --label purpose=planted-field-notes-synthetic \
  -e POSTGRES_DB=planted_fixture -e POSTGRES_USER=planted -e POSTGRES_PASSWORD=fixture_only \
  -p 127.0.0.1:25434:5432 postgres:15
(cd backend && mvn -q -DskipTests package)
mkdir -p backend/data/fixture-images
cp scripts/field-notes-demo-study.svg backend/data/fixture-images/fixture-study.svg
```

Set **LAN_IP** in each shell to the host's private Wi-Fi IPv4 address. API and DB bind **loopback**, only the UI binds to the private interface. No port forwarding or firewall changes. In the backend shell:

```sh
cd backend
env -u OPENAI_API_KEY java -jar target/planted-backend-0.0.1-SNAPSHOT.jar \
  --spring.profiles.active=local,field-notes-demo --server.address=127.0.0.1 --server.port=28080 \
  --spring.datasource.url=jdbc:postgresql://127.0.0.1:25434/planted_fixture \
  --spring.datasource.username=planted --spring.datasource.password=fixture_only \
  --planted.storage.local-path=./data/fixture-images --planted.weather.enabled=false \
  --planted.outdoor-reminder-refresh.enabled=false --planted.field-notes.retry-seconds=1 \
  "--planted.cors.allowed-origin-patterns[0]=http://${LAN_IP}:23000"
```

Once the API is up, seed once on the fresh fixture and run the production frontend. Keep both shells running.

```sh
docker exec -i planted-field-notes-fixture psql -U planted -d planted_fixture < scripts/field-notes-fixture.sql
cd frontend && npm ci
PLANTED_API_PROXY_ORIGIN=http://127.0.0.1:28080 npm run build
PLANTED_API_PROXY_ORIGIN=http://127.0.0.1:28080 npm run start -- -H "$LAN_IP" -p 23000
```

Open **http://LAN_IP:23000/field-notes** from the same Wi-Fi. Entries persist in the fixture rather than the household library; suggestions in this profile are synthetic. Don't enter private photos or API keys. Closing/stopping either preview process makes the link unavailable.

### Regression gates

- From root: `python3 scripts/check-field-notes.py`. Requires the named synthetic container and packaged jar above. Uses a separate random database and API port 28081, simulates a failed transaction **after image insertion and hero update**, verifies rollback and retained input, retries, compares returned photo bytes, and kills/restarts an isolated JVM. One lease can take 60 seconds to expire. No real OpenAI call.
- Frontend: `npm test`, `npx tsc --noEmit`, and `node scripts/field-notes-browser.mjs` from `frontend/` using its documented environment variables and the isolated preview. Only use the browser test on demo plants; it creates journal entries. Mobile viewport is an emulator, not evidence about an actual handset or microphone.

### Durability and limits

A client-generated request ID deduplicates replays. Photo bytes live in PostgreSQL; pending/failed bytes are never served. A leased worker performs inference outside the publish transaction; retries temporary errors at most three times, with delays starting at 10 seconds (1 second in demo). A late worker cannot publish against a different lease. A remote inference can be repeated after a crash; only the **local publication** is exactly once. Bounded attempt exhaustion yields a failed draft; manual retry reuses its inputs. A dismissed suggestion never counts as care (dismissal UI is subsequent work).

The watering shortcut records a real watering, updates only its reminder and, when a numerical frequency is known, stores the next soil-check date. Unknown or qualitative watering guidance doesn't invent a date. Undo restores that previous watering reminder, and refuses to undo through a subsequent watering. Newly committed notes/photos use the legacy history and image records; their optional suggestion is separate. Broader reminder/Frame Mode/album features, automatic 7-day backup scheduling, reconciliation of the WIP V49, new-plant setup, physical device QA, and real paid AI validation are **not** certified by this slice.
