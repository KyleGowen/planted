package com.planted.fieldnotes;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.*;

@Service
public class FieldCareReminders {
    public enum Kind { CHECK, WATER, FERTILIZE, PRUNE }
    public enum Action { SNOOZE, LOG }
    public record Create(UUID requestId, Long plantId, Kind kind, LocalDate dueOn, Integer repeatDays) {}
    public record Act(UUID requestId, Action action, Integer days, Long expectedRevision) {}
    public record DirectLog(UUID requestId, Kind kind) {}
    public record Request(UUID requestId) {}
    public record Operation(UUID operationId, int changedCount, boolean undone) {}
    public record PlantOption(long id, String name, String location, LocalDate today) {}
    public record Entry(UUID id, long plantId, Kind kind, String plantName, String room, String photoUrl,
                        LocalDate dueOn, FieldReminderRead.Group group, Integer daysLate, LocalDate lastCareOn,
                        Integer repeatDays, boolean snoozed, long revision) {}
    public record Schedule(List<PlantOption> plants, List<Entry> reminders) {}

    private final JdbcTemplate db;
    private final FieldReminderRead read;
    private final FieldNotes notes;

    FieldCareReminders(JdbcTemplate db, FieldReminderRead read, FieldNotes notes) {
        this.db = db;
        this.read = read;
        this.notes = notes;
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Schedule list() {
        var snapshot = read.snapshot(null);
        List<PlantOption> plants = snapshot.plants().values().stream()
                .map(p -> new PlantOption(p.id(), p.name(), p.location(), p.today())).toList();
        List<Entry> entries = snapshot.reminders().stream().map(r -> {
            var plant = snapshot.plant(r.plantId());
            var group = r.group(plant.today());
            return new Entry(r.id(), r.plantId(), r.kind(), plant.name(), plant.location(), plant.photoUrl(),
                    r.hasKnownDate() ? r.shownOn() : null, group,
                    r.hasKnownDate() && group == FieldReminderRead.Group.PAST_DUE ?
                            (int)ChronoUnit.DAYS.between(r.shownOn(), plant.today()) : null,
                    plant.localDate(plant.lastCare().get(r.kind())), r.repeatDays(), r.snoozedTo()!=null, r.revision());
        }).toList();
        return new Schedule(plants, entries);
    }

    @Transactional
    public UUID add(Create request) {
        if (request == null || request.plantId() == null || request.kind() == null || request.dueOn() == null)
            throw new IllegalArgumentException("Choose a plant, a kind of care, and a date.");
        var plant = lockAndLoadPlant(request.plantId());
        return addLocked(plant, request);
    }

    /** Advice links schedule a check, without implying the recommendation was performed. */
    @Transactional
    public UUID addTomorrow(long plantId, Kind kind, UUID requestId) {
        var plant = lockAndLoadPlant(plantId);
        return addLocked(plant, new Create(requestId, plantId, kind, plant.today().plusDays(1), null));
    }

    private UUID addLocked(FieldReminderRead.Plant plant, Create req) {
        UUID id = requireId(req.requestId());
        if (req.kind() == null) throw new IllegalArgumentException("Choose a kind of care.");
        if (req.dueOn().isBefore(plant.today().minusYears(10)) || req.dueOn().isAfter(plant.today().plusYears(10)))
            throw new IllegalArgumentException("Choose a reminder date within ten years.");
        if (req.repeatDays() != null && (req.repeatDays() < 1 || req.repeatDays() > 365))
            throw new IllegalArgumentException("Repeat every 1 to 365 days.");
        db.update("""
            insert into field_care_reminders(id,plant_id,kind,due_on,created_due_on,repeat_days) values(?,?,?,?,?,?)
            on conflict(id) do nothing
            """, id, plant.id(), req.kind().name(), req.dueOn(), req.dueOn(), req.repeatDays());
        var matching = db.queryForObject("""
            select (not legacy and plant_id=? and kind=? and created_due_on=? and repeat_days is not distinct from ?::integer)
            from field_care_reminders where id=?
            """, Boolean.class, plant.id(), req.kind().name(), req.dueOn(), req.repeatDays(), id);
        if (!Boolean.TRUE.equals(matching)) throw new IllegalArgumentException("That request ID is already in use.");
        return id;
    }

    @Transactional
    public Operation act(UUID reminderId, Act req) {
        if (req == null || req.action() == null) throw new IllegalArgumentException("Choose a reminder action.");
        UUID id = requireId(req.requestId());
        int days = req.action() == Action.SNOOZE ? (req.days() == null ? 1 : req.days()) : 0;
        if (req.action() == Action.SNOOZE && (days < 1 || days > 30))
            throw new IllegalArgumentException("Snooze for 1 to 30 days.");
        String sig = req.action() + ":" + reminderId + ":" + days + ":" + req.expectedRevision();
        var prior = findOp(id, sig);
        if (prior.isPresent()) return prior.get();
        var found = read.snapshot(null).active(reminderId);
        lockPlant(found.plantId());
        prior = findOp(id, sig);
        if (prior.isPresent()) return prior.get();
        var snapshot = read.snapshot(found.plantId());
        var target = snapshot.active(reminderId);
        var plant = snapshot.plant(target.plantId());
        if (req.expectedRevision() != null && req.expectedRevision() != target.revision())
            throw new IllegalArgumentException("That reminder changed. Refresh and try again.");
        if (!claim(id, sig, req.action().name(), plant.id(), target.kind()))
            return findOp(id, sig).orElseThrow();
        if (req.action() == Action.SNOOZE) {
            LocalDate anchor = target.shownOn().isAfter(plant.today()) ? target.shownOn() : plant.today();
            change(id, target, target.dueOn(), anchor.plusDays(days), true);
            return finish(id, 1);
        }
        logCare(plant.id(), target.kind(), id);
        if (!target.legacy()) advanceAfterLog(id, target, plant.today());
        return finish(id, 1);
    }

    @Transactional
    public Operation directLog(long plantId, DirectLog req) {
        if (req == null || req.kind() == null) throw new IllegalArgumentException("Choose a kind of care.");
        return direct(plantId, req.kind(), requireId(req.requestId()), false);
    }

    @Transactional
    public void quickWater(long plantId, UUID id) {
        direct(plantId, Kind.WATER, requireId(id), true);
    }

    private Operation direct(long plantId, Kind kind, UUID id, boolean quick) {
        String type = quick ? "QUICK_WATER" : "LOG";
        String sig = type + ":" + plantId + ":" + kind;
        lockPlant(plantId);
        if (!claim(id,sig,type,plantId,kind)) return findOp(id,sig).orElseThrow();
        var snapshot = read.snapshot(plantId);
        var plant = snapshot.plant(plantId);
        boolean legacyReceipt = kind == Kind.WATER && Boolean.TRUE.equals(db.queryForObject(
                "select exists(select 1 from field_water_receipts where id=? and plant_id=?)",Boolean.class,id,plantId));
        logCare(plantId, kind, id);
        int changed = 0;
        if (!legacyReceipt) {
            for (var r : snapshot.reminders()) {
                if (!r.legacy() && r.kind() == kind && r.group(plant.today()) != FieldReminderRead.Group.COMING_UP) {
                    advanceAfterLog(id, r, plant.today());
                    changed++;
                }
            }
        }
        return finish(id,changed);
    }

    @Transactional
    public Operation clearOverdue(UUID id) {
        requireId(id);
        var prior = findOp(id, "CLEAR");
        if (prior.isPresent()) return prior.get();
        // Lock order starts with the plant everywhere, including inline AI suggestion actions.
        db.queryForList("select id from plants where status='ACTIVE' order by id for update");
        if (!claim(id,"CLEAR","CLEAR",null,null)) return findOp(id,"CLEAR").orElseThrow();
        var snapshot = read.snapshot(null);
        int changed = 0;
        for (var r : snapshot.reminders()) {
            LocalDate today = snapshot.plant(r.plantId()).today();
            if (r.group(today) != FieldReminderRead.Group.PAST_DUE) continue;
            if (r.repeatDays() == null) change(id,r,r.dueOn(),null,false);
            else change(id,r,firstOccurrenceOnOrAfter(r.dueOn(),today,r.repeatDays()),null,true);
            changed++;
        }
        return finish(id,changed);
    }

    static LocalDate firstOccurrenceOnOrAfter(LocalDate anchor, LocalDate day, int interval) {
        long between = ChronoUnit.DAYS.between(anchor,day);
        return between <= 0 ? anchor : anchor.plusDays(((between + interval - 1)/interval)*interval);
    }

    private void advanceAfterLog(UUID id, FieldReminderRead.Reminder r, LocalDate today) {
        if (r.repeatDays() == null) change(id,r,r.dueOn(),null,false);
        else change(id,r,today.plusDays(r.repeatDays()),null,true);
    }

    private void change(UUID id, FieldReminderRead.Reminder r, LocalDate dueOn, LocalDate snoozed, boolean active) {
        long next = r.revision() + 1;
        if (r.revision() == 0) {
            db.update("""
                insert into field_care_reminders(id,plant_id,kind,due_on,created_due_on,snoozed_to,repeat_days,active,legacy,exact_due,revision)
                values(?,?,?,?,?,?,?,?,?,?,?)
                """,r.id(),r.plantId(),r.kind().name(),dueOn,r.dueOn(),snoozed,r.repeatDays(),active,r.legacy(),r.exactDue(),next);
        } else {
            if (db.update("""
                    update field_care_reminders set due_on=?,snoozed_to=?,active=?,revision=? where id=? and revision=?
                    """,dueOn,snoozed,active,next,r.id(),r.revision()) != 1) throw resetNeeded();
        }
        db.update("""
            insert into field_care_operation_changes(operation_id,reminder_id,previously_persisted,prior_due_on,
              prior_snoozed_to,prior_active,applied_revision) values(?,?,?,?,?,?,?)
            """,id,r.id(),r.revision()!=0,r.dueOn(),r.snoozedTo(),r.active(),next);
    }

    private void logCare(long plant, Kind kind, UUID id) {
        if (kind == Kind.WATER) {
            notes.water(plant,id);
            return;
        }
        Long event = db.queryForObject(switch(kind) {
            case CHECK -> "insert into plant_history_entries(plant_id,note_text,created_at) values(?,'Soil checked',now()) returning id";
            case FERTILIZE -> "insert into plant_fertilizer_events(plant_id,fertilized_at) values(?,now()) returning id";
            case PRUNE -> "insert into plant_prune_events(plant_id,pruned_at) values(?,now()) returning id";
            case WATER -> throw new AssertionError();
        },Long.class,plant);
        Boolean previous = kind == Kind.CHECK ? null : clearLegacyFlag(plant,kind);
        db.update("update field_care_operations set event_id=?,prior_due=? where id=?",event,previous,id);
    }

    private Boolean clearLegacyFlag(long plant,Kind kind) {
        String flag = legacyFlag(kind);
        Boolean previous = db.query("select "+flag+" from plant_reminder_state where plant_id=? for update",
                rs -> rs.next() ? rs.getBoolean(1) : null,plant);
        db.update("update plant_reminder_state set "+flag+"=false where plant_id=?",plant);
        return previous;
    }

    private static String legacyFlag(Kind kind) {
        return switch(kind) {
            case FERTILIZE -> "fertilizer_due";
            case PRUNE -> "pruning_due";
            default -> throw new IllegalArgumentException("There is no matching legacy care flag.");
        };
    }

    @Transactional
    public Operation undo(UUID id) { return undoLocked(requireId(id),null); }

    @Transactional
    public void undoQuickWater(long plantId, UUID id) {
        requireId(id);
        var op = opRow(id);
        if (op.isEmpty()) { // Before Reminders, the existing watering endpoint created only a watering receipt.
            lockPlant(plantId);
            notes.undo(plantId,id);
            return;
        }
        undoLocked(id,plantId);
    }

    private Operation undoLocked(UUID id, Long quickWaterPlant) {
        var start = opRow(id).orElseThrow(() -> new IllegalArgumentException("No such reminder action."));
        if (quickWaterPlant != null && (!"QUICK_WATER".equals(start.get("action")) || !quickWaterPlant.equals(start.get("plant_id"))))
            throw new IllegalArgumentException("Watering receipt belongs to another plant.");
        var plants = new TreeSet<Long>(db.queryForList("""
                select r.plant_id from field_care_operation_changes c join field_care_reminders r on r.id=c.reminder_id
                where c.operation_id=?
                """,Long.class,id));
        if (start.get("plant_id") instanceof Long p) plants.add(p);
        for (long plant : plants) lockPlant(plant);
        var op = db.queryForMap("select * from field_care_operations where id=? for update",id);
        int count = (int)op.get("changed_count");
        if (Boolean.TRUE.equals(op.get("undone"))) return new Operation(id,count,true);
        var changes = db.queryForList("""
                select c.*,r.revision,r.legacy,r.plant_id from field_care_operation_changes c
                join field_care_reminders r on r.id=c.reminder_id where c.operation_id=?
                """,id);
        for (var c : changes) {
            if (!Objects.equals(c.get("applied_revision"),c.get("revision"))) throw resetNeeded();
            if (Boolean.TRUE.equals(c.get("legacy")) &&
                    !read.snapshot((Long)c.get("plant_id")).currentLegacy().contains(c.get("reminder_id")))
                throw resetNeeded();
        }
        if ("LOG".equals(op.get("action")) || "QUICK_WATER".equals(op.get("action"))) {
            undoCare((Long)op.get("plant_id"),Kind.valueOf((String)op.get("kind")),id,op);
        }
        for (var c : changes) {
            UUID reminder = (UUID)c.get("reminder_id");
            if (Boolean.TRUE.equals(c.get("previously_persisted"))) {
                db.update("""
                        update field_care_reminders set due_on=?,snoozed_to=?,active=?,revision=revision+1 where id=?
                        """,c.get("prior_due_on"),c.get("prior_snoozed_to"),c.get("prior_active"),reminder);
            } else db.update("delete from field_care_reminders where id=?",reminder);
        }
        db.update("update field_care_operations set undone=true where id=?",id);
        return new Operation(id,count,true);
    }

    private void undoCare(long plant,Kind kind,UUID id,Map<String,Object> op) {
        if (kind == Kind.WATER) {
            notes.undo(plant,id);
            return;
        }
        Long event = (Long)op.get("event_id");
        String select = switch(kind) {
            case CHECK -> "select id from plant_history_entries where plant_id=? and note_text='Soil checked' order by created_at desc,id desc limit 1";
            case FERTILIZE -> "select id from plant_fertilizer_events where plant_id=? order by fertilized_at desc,id desc limit 1";
            case PRUNE -> "select id from plant_prune_events where plant_id=? order by pruned_at desc,id desc limit 1";
            case WATER -> throw new AssertionError();
        };
        Long latest = db.query(select,rs -> rs.next()?rs.getLong(1):null,plant);
        if (event == null || !event.equals(latest)) throw resetNeeded();
        db.update(switch(kind) {
            case CHECK -> "delete from plant_history_entries where plant_id=? and id=?";
            case FERTILIZE -> "delete from plant_fertilizer_events where plant_id=? and id=?";
            case PRUNE -> "delete from plant_prune_events where plant_id=? and id=?";
            case WATER -> throw new AssertionError();
        },plant,event);
        if (op.get("prior_due") instanceof Boolean prev)
            db.update("update plant_reminder_state set "+legacyFlag(kind)+"=? where plant_id=?",prev,plant);
    }

    private FieldReminderRead.Plant lockAndLoadPlant(long plant) {
        lockPlant(plant);
        return read.snapshot(plant).plant(plant);
    }
    private void lockPlant(long plant) {
        if (db.queryForList("select id from plants where id=? and status='ACTIVE' for update",plant).isEmpty())
            throw new IllegalArgumentException("Plant not found.");
    }
    private static UUID requireId(UUID id) {
        if (id == null) throw new IllegalArgumentException("The request ID is missing.");
        return id;
    }
    private static IllegalArgumentException resetNeeded() {
        return new IllegalArgumentException("That reminder changed after this action. Nothing was undone.");
    }
    private Optional<Map<String,Object>> opRow(UUID id) {
        return db.queryForList("select * from field_care_operations where id=?",id).stream().findFirst();
    }
    private Optional<Operation> findOp(UUID id,String sig) {
        return opRow(id).map(r -> {
            if (!sig.equals(r.get("signature"))) throw new IllegalArgumentException("That request ID is already in use.");
            return new Operation(id,(int)r.get("changed_count"),Boolean.TRUE.equals(r.get("undone")));
        });
    }
    private boolean claim(UUID id,String sig,String action,Long plant,Kind kind) {
        return db.update("""
                insert into field_care_operations(id,signature,action,plant_id,kind) values(?,?,?,?,?) on conflict(id) do nothing
                """,id,sig,action,plant,kind == null ? null : kind.name()) == 1;
    }
    private Operation finish(UUID id,int changed) {
        db.update("update field_care_operations set changed_count=? where id=?",changed,id);
        return new Operation(id,changed,false);
    }
}
