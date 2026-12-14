package com.planted.fieldnotes;

import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.util.Map;
import java.util.UUID;

@RestController
@RequestMapping("/api/field-notes")
class FieldPlantIntakeController {
    private final FieldPlantIntake intake;

    FieldPlantIntakeController(FieldPlantIntake intake) {
        this.intake = intake;
    }

    @PostMapping(value = "/plants/identify", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    ResponseEntity<?> identify(@RequestParam MultipartFile photo,
            @RequestParam(required = false) MultipartFile detailPhoto,
            @RequestParam(required = false) String clues) throws IOException {
        try {
            return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(intake.identify(photo, detailPhoto, clues));
        } catch (AdviceEngine.CreditBalanceExhausted e) {
            return ResponseEntity.status(HttpStatus.PAYMENT_REQUIRED).cacheControl(CacheControl.noStore())
                    .body(Map.of("error", "The OpenAI API credit balance is empty. Add credits to resume suggestions."));
        } catch (AdviceEngine.Unavailable e) {
            return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).cacheControl(CacheControl.noStore())
                    .body(Map.of("error", "Photo identification isn't available. You can enter the species yourself."));
        }
    }

    @PostMapping(value = "/plants", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @ResponseStatus(HttpStatus.CREATED)
    Map<String, Long> create(@RequestParam UUID requestId, @RequestParam MultipartFile photo,
            @RequestParam(required = false) String name,
            @RequestParam(required = false) String species,
            @RequestParam(required = false) String location,
            @RequestParam(required = false) String note,
            @RequestParam(defaultValue = "false") boolean unknownSpecies) throws IOException {
        return Map.of("id", intake.save(requestId, photo, name, species, location, note, unknownSpecies));
    }

    @GetMapping("/creation-photos/{id}")
    ResponseEntity<byte[]> media(@PathVariable UUID id) {
        return intake.media(id).map(photo ->
            ResponseEntity.ok().header("X-Content-Type-Options", "nosniff")
                .cacheControl(CacheControl.noStore())
                .contentType(MediaType.parseMediaType(photo.mime())).body(photo.bytes()))
            .orElseGet(() -> ResponseEntity.notFound().build());
    }
}
