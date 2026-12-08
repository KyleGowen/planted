package com.planted.fieldnotes;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import java.util.Map;
import java.util.UUID;

@RestController
@RequestMapping("/api/field-notes/reminders")
public class FieldCareRemindersController {
    private final FieldCareReminders service;
    FieldCareRemindersController(FieldCareReminders service) { this.service = service; }

    @GetMapping
    public FieldCareReminders.Schedule list() { return service.list(); }

    @PostMapping @ResponseStatus(HttpStatus.CREATED)
    public Map<String,UUID> add(@RequestBody FieldCareReminders.Create req) {
        return Map.of("id",service.add(req));
    }

    @PostMapping("/{id}/actions")
    public FieldCareReminders.Operation act(@PathVariable UUID id,@RequestBody FieldCareReminders.Act req) {
        return service.act(id,req);
    }

    @PostMapping("/clear-overdue")
    public FieldCareReminders.Operation clear(@RequestBody FieldCareReminders.Request req) {
        return service.clearOverdue(req.requestId());
    }

    @PostMapping("/operations/{id}/undo")
    public FieldCareReminders.Operation undo(@PathVariable UUID id) { return service.undo(id); }

    @PostMapping("/plants/{plant}/log")
    public FieldCareReminders.Operation log(@PathVariable long plant,@RequestBody FieldCareReminders.DirectLog req) {
        return service.directLog(plant,req);
    }
}
