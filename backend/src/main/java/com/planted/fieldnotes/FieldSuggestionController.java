package com.planted.fieldnotes;

import java.util.UUID;

import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api/field-notes/plants/{plantId}/suggestions/{suggestionId}")
public class FieldSuggestionController {
    private final JdbcTemplate db;
    private final FieldCareReminders reminders;

    FieldSuggestionController(JdbcTemplate db, FieldCareReminders reminders) {
        this.db = db;
        this.reminders = reminders;
    }

    @DeleteMapping
    @ResponseStatus(HttpStatus.NO_CONTENT)
    @Transactional
    public void dismiss(@PathVariable long plantId, @PathVariable UUID suggestionId) {
        if (db.update("""
            update field_updates set suggestion_action='DISMISSED'
            where id=? and plant_id=? and status='SAVED' and suggestion is not null
            """, suggestionId, plantId) == 0) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Suggestion not found");
        }
    }

    @PostMapping("/remind")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    @Transactional
    public void scheduleCheck(@PathVariable long plantId, @PathVariable UUID suggestionId) {
        var plants = db.queryForList("select id from plants where id=? and status='ACTIVE' for update", plantId);
        if (plants.isEmpty()) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Plant not found");
        }
        var result = db.queryForList("""
            select suggestion_action from field_updates
            where id=? and plant_id=? and status='SAVED' and suggestion is not null and suggestion_kind is not null
            for update
            """, suggestionId, plantId);
        if (result.isEmpty()) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Actionable suggestion not found");
        }
        Object action = result.get(0).get("suggestion_action");
        if ("SCHEDULED".equals(action)) return;
        if ("DISMISSED".equals(action)) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Suggestion already dismissed");
        }
        reminders.addTomorrow(plantId, FieldCareReminders.Kind.CHECK, suggestionId);
        db.update("update field_updates set suggestion_action='SCHEDULED' where id=?", suggestionId);
    }
}
