package com.planted.fieldnotes;

import com.planted.service.HistorySummaryDayZoneResolver;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.nio.charset.StandardCharsets;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.*;
import java.util.*;

@Component
final class FieldReminderRead {
    enum Group { PAST_DUE, TODAY, COMING_UP }

    record Plant(long id, String name, String location, String photoUrl, ZoneId zone, LocalDate today,
                 Map<FieldCareReminders.Kind, OffsetDateTime> lastCare, OffsetDateTime waterCheck,
                 Integer waterInterval, Integer fertilizerInterval, boolean waterDue, boolean waterOverdue,
                 boolean fertilizerDue, boolean pruningDue) {
        LocalDate localDate(OffsetDateTime date) {
            return date == null ? null : date.atZoneSameInstant(zone).toLocalDate();
        }
    }

    record Reminder(UUID id, long plantId, FieldCareReminders.Kind kind, LocalDate dueOn, LocalDate snoozedTo,
                    Integer repeatDays, boolean active, boolean legacy, boolean exactDue, long revision) {
        LocalDate shownOn() { return snoozedTo != null ? snoozedTo : dueOn; }
        boolean hasKnownDate() { return snoozedTo != null || exactDue; }
        Group group(LocalDate today) {
            return shownOn().isBefore(today) ? Group.PAST_DUE :
                   shownOn().isAfter(today) ? Group.COMING_UP : Group.TODAY;
        }
    }

    record Snapshot(Map<Long, Plant> plants, List<Reminder> reminders, Set<UUID> currentLegacy) {
        Plant plant(long id) {
            Plant p = plants.get(id);
            if (p == null) throw new IllegalArgumentException("Plant not found.");
            return p;
        }
        Reminder active(UUID id) {
            return reminders.stream().filter(r -> r.id().equals(id)).findFirst()
                    .orElseThrow(() -> new IllegalArgumentException("That reminder has already changed. Refresh and try again."));
        }
    }

    private final JdbcTemplate db;
    private final HistorySummaryDayZoneResolver zones;

    FieldReminderRead(JdbcTemplate db, HistorySummaryDayZoneResolver zones) {
        this.db = db;
        this.zones = zones;
    }

    static final String PLANTS = """
      select p.id, coalesce(nullif(p.name,''),p.species_label,'Unnamed plant') plant_name,
             p.location,p.latitude,p.longitude,
             case when i.storage_type='LOCAL' then '/images/'||i.storage_path
                  when i.storage_type='URL' then i.storage_path end as photo_url,
             s.field_next_water_check_at,s.watering_due,s.watering_overdue,s.fertilizer_due,s.pruning_due,
             a.watering_frequency,a.fertilizer_frequency,
             (select max(e.watered_at) from plant_watering_events e where e.plant_id=p.id) watered_at,
             (select max(e.fertilized_at) from plant_fertilizer_events e where e.plant_id=p.id) fertilized_at,
             (select max(e.pruned_at) from plant_prune_events e where e.plant_id=p.id) pruned_at,
             (select max(e.created_at) from plant_history_entries e where e.plant_id=p.id and e.note_text='Soil checked') checked_at
      from plants p
      left join plant_reminder_state s on s.plant_id=p.id
      left join plant_images i on i.plant_id=p.id and i.id=p.primary_image_id
      left join lateral (select watering_frequency,fertilizer_frequency from plant_analyses
                         where plant_id=p.id and analysis_type='REGISTRATION' and status='COMPLETED'
                         order by created_at desc,id desc limit 1) a on true
      where p.status='ACTIVE'
      """;

    Snapshot snapshot(Long plantId) {
        String plantWhere = plantId == null ? "" : " and p.id=?";
        Object[] args = plantId == null ? new Object[0] : new Object[]{plantId};
        Instant now = Instant.now();
        var plants = new LinkedHashMap<Long, Plant>();
        db.query(PLANTS + plantWhere + " order by lower(coalesce(nullif(p.name,''),p.species_label,'Unnamed plant')),p.id", (ResultSet rs) -> {
            Map<FieldCareReminders.Kind, OffsetDateTime> care = new EnumMap<>(FieldCareReminders.Kind.class);
            for (var kind : FieldCareReminders.Kind.values()) {
                care.put(kind, ts(rs, switch (kind) {
                    case CHECK -> "checked_at"; case WATER -> "watered_at";
                    case FERTILIZE -> "fertilized_at"; case PRUNE -> "pruned_at";
                }));
            }
            ZoneId zone = zones.resolveZone(rs.getObject("latitude", Double.class), rs.getObject("longitude", Double.class));
            long id = rs.getLong("id");
            plants.put(id, new Plant(id, rs.getString("plant_name"), rs.getString("location"),
                    rs.getString("photo_url"), zone, now.atZone(zone).toLocalDate(), care,
                    ts(rs, "field_next_water_check_at"), FieldNotes.intervalDays(rs.getString("watering_frequency")),
                    FieldNotes.intervalDays(rs.getString("fertilizer_frequency")), rs.getBoolean("watering_due"),
                    rs.getBoolean("watering_overdue"), rs.getBoolean("fertilizer_due"), rs.getBoolean("pruning_due")));
        }, args);
        var persisted = new HashMap<UUID, Reminder>();
        db.query("select * from field_care_reminders" + (plantId == null ? "" : " where plant_id=?"),
                (ResultSet rs) -> {
                    Reminder r = readReminder(rs);
                    persisted.put(r.id(), r);
                }, args);
        var visible = new ArrayList<Reminder>();
        var currentLegacy = new HashSet<UUID>();
        for (Plant plant : plants.values()) {
            for (Reminder legacy : inferred(plant)) {
                currentLegacy.add(legacy.id());
                Reminder effective = persisted.getOrDefault(legacy.id(), legacy);
                if (effective.active()) visible.add(effective);
            }
        }
        for (Reminder r : persisted.values()) {
            if (!r.legacy() && r.active() && plants.containsKey(r.plantId())) visible.add(r);
        }
        visible.sort(Comparator.comparing(Reminder::shownOn).thenComparing(Reminder::plantId)
                .thenComparing(Reminder::kind).thenComparing(Reminder::id));
        return new Snapshot(plants, visible, currentLegacy);
    }

    boolean hasDue(long plantId) {
        var snapshot = snapshot(plantId);
        Plant p = snapshot.plants().get(plantId);
        return p != null && snapshot.reminders().stream().anyMatch(r -> r.group(p.today()) != Group.COMING_UP);
    }

    private static List<Reminder> inferred(Plant p) {
        var rows = new ArrayList<Reminder>(3);
        // Concrete Field Notes dates take precedence. Older flags remain authoritative when no date exists.
        if (p.waterCheck() != null) {
            rows.add(legacy(p, FieldCareReminders.Kind.WATER, p.localDate(p.waterCheck()), true, p.waterInterval()));
        } else if (p.waterOverdue() || p.waterDue()) {
            rows.add(legacy(p, FieldCareReminders.Kind.WATER, p.today().minusDays(p.waterOverdue() ? 1 : 0), false, null));
        }
        var lastFertilized = p.localDate(p.lastCare().get(FieldCareReminders.Kind.FERTILIZE));
        var nextFertilize = lastFertilized != null && p.fertilizerInterval() != null
                ? lastFertilized.plusDays(p.fertilizerInterval()) : null;
        if (p.fertilizerDue()) {
            boolean known = nextFertilize != null && !nextFertilize.isAfter(p.today());
            rows.add(legacy(p, FieldCareReminders.Kind.FERTILIZE, known ? nextFertilize : p.today(), known,
                    known ? p.fertilizerInterval() : null));
        } else if (nextFertilize != null) {
            // Following an actual log, the numeric cadence gives the next occurrence even if an older worker
            // has not recomputed the flags. This is the existing care schedule, never an AI health signal.
            rows.add(legacy(p, FieldCareReminders.Kind.FERTILIZE, nextFertilize, true, p.fertilizerInterval()));
        }
        if (p.pruningDue()) rows.add(legacy(p, FieldCareReminders.Kind.PRUNE, p.today(), false, null));
        return rows;
    }

    private static Reminder legacy(Plant p, FieldCareReminders.Kind kind, LocalDate date, boolean exact, Integer repeat) {
        String signature = "planted-legacy-v1:" + p.id() + ":" + kind + ":" + p.lastCare().get(kind)
                + ":" + (kind == FieldCareReminders.Kind.WATER ? p.waterCheck() : "");
        UUID key = UUID.nameUUIDFromBytes(signature.getBytes(StandardCharsets.UTF_8));
        return new Reminder(key, p.id(), kind, date, null, repeat, true, true, exact, 0);
    }

    static Reminder readReminder(ResultSet rs) throws SQLException {
        return new Reminder(rs.getObject("id",UUID.class), rs.getLong("plant_id"),
                FieldCareReminders.Kind.valueOf(rs.getString("kind")), rs.getObject("due_on",LocalDate.class),
                rs.getObject("snoozed_to",LocalDate.class), rs.getObject("repeat_days",Integer.class),
                rs.getBoolean("active"), rs.getBoolean("legacy"), rs.getBoolean("exact_due"), rs.getLong("revision"));
    }

    private static OffsetDateTime ts(ResultSet rs, String column) throws SQLException {
        return rs.getObject(column, OffsetDateTime.class);
    }
}
