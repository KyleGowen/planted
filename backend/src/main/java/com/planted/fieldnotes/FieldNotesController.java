package com.planted.fieldnotes;

import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import java.io.IOException;
import java.util.*;

@RestController @RequestMapping("/api/field-notes")
public class FieldNotesController {
    private final FieldNotes notes;
    FieldNotesController(FieldNotes notes){this.notes=notes;}
    @GetMapping("/plants") public List<Map<String,Object>> plants(){return notes.plants();}
    @GetMapping("/plants/{plant}") public Map<String,Object> plant(@PathVariable long plant){return notes.detail(plant);}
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
    @PostMapping("/plants/{plant}/watered") public Map<String,UUID> water(@PathVariable long plant,@RequestParam UUID requestId){notes.water(plant,requestId);return Map.of("id",requestId);}
    @DeleteMapping("/plants/{plant}/watered/{id}") @ResponseStatus(HttpStatus.NO_CONTENT)
    public void undo(@PathVariable long plant,@PathVariable UUID id){notes.undo(plant,id);}
    @GetMapping("/photos/{id}")
    public ResponseEntity<byte[]> media(@PathVariable UUID id){
        return notes.media(id).map(m->ResponseEntity.ok().header("X-Content-Type-Options","nosniff").contentType(MediaType.parseMediaType(m.mime())).body(m.bytes())).orElseGet(()->ResponseEntity.notFound().build());
    }
}
