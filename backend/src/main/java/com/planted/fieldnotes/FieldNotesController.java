package com.planted.fieldnotes;

import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import java.io.IOException;
import java.util.*;

@RestController @RequestMapping("/api/field-notes")
public class FieldNotesController {
    private final FieldNotes notes;
    private final FieldCareReminders careReminders;
    FieldNotesController(FieldNotes notes,FieldCareReminders careReminders){this.notes=notes;this.careReminders=careReminders;}
    @GetMapping("/plants") public List<Map<String,Object>> plants(){return notes.plants();}
    @GetMapping("/archived-plants") public List<Map<String,Object>> archivedPlants(){return notes.archivedPlants();}
    @GetMapping("/plants/{plant}") public Map<String,Object> plant(@PathVariable long plant){return notes.detail(plant);}
    public record PlantDetails(String name, String room, String description, String species) {}
    @PutMapping("/plants/{plant}/details")
    public ResponseEntity<Map<String,Object>> editDetails(@PathVariable long plant,@RequestBody PlantDetails request){
        return ResponseEntity.of(notes.editDetails(plant, request.name(), request.room(), request.description(), request.species()));
    }
    @PostMapping(value="/plants/{plant}/updates",consumes=MediaType.MULTIPART_FORM_DATA_VALUE)
    @ResponseStatus(HttpStatus.ACCEPTED)
    public FieldNotes.Job submit(@PathVariable long plant,@RequestParam UUID requestId,@RequestParam(required=false) String note,@RequestParam(required=false) MultipartFile photo) throws IOException{return notes.submit(plant,requestId,note,photo);}
    @PostMapping("/plants/{plant}/updates/{id}/retry") @ResponseStatus(HttpStatus.ACCEPTED)
    public void retry(@PathVariable long plant,@PathVariable UUID id){notes.retry(plant,id);}
    @DeleteMapping("/plants/{plant}/updates/{id}")
    public ResponseEntity<Void> dismiss(@PathVariable long plant,@PathVariable UUID id){
        return switch(notes.dismiss(plant,id)){
            case DISMISSED -> ResponseEntity.noContent().build();
            case NOT_FOUND -> ResponseEntity.notFound().build();
            case NOT_FAILED -> ResponseEntity.status(HttpStatus.CONFLICT).build();
        };
    }
    @PostMapping("/plants/{plant}/watered") public Map<String,UUID> water(@PathVariable long plant,@RequestParam UUID requestId){careReminders.quickWater(plant,requestId);return Map.of("id",requestId);}
    @DeleteMapping("/plants/{plant}/watered/{id}") @ResponseStatus(HttpStatus.NO_CONTENT)
    public void undo(@PathVariable long plant,@PathVariable UUID id){careReminders.undoQuickWater(plant,id);}
    @GetMapping("/photos/{id}")
    public ResponseEntity<byte[]> media(@PathVariable UUID id){
        return notes.media(id).map(m->ResponseEntity.ok().cacheControl(CacheControl.maxAge(java.time.Duration.ofHours(1)).cachePrivate())
            .header("X-Content-Type-Options","nosniff").contentType(MediaType.parseMediaType(m.mime())).body(m.bytes())).orElseGet(()->ResponseEntity.notFound().build());
    }
}
