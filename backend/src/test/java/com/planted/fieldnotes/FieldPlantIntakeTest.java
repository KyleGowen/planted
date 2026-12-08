package com.planted.fieldnotes;

import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;

import java.util.Base64;
import java.util.UUID;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class FieldPlantIntakeTest {
    private static final byte[] PNG = Base64.getDecoder().decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4ZkAAAAASUVORK5CYII=");

    @Test void detectsPhotoFromContentRatherThanFileNameOrClaimedMime() throws Exception {
        var file = new MockMultipartFile("photo", "fake.txt", "text/plain", PNG);
        assertThat(FieldPlantIntake.read(file).mime()).isEqualTo("image/png");
        assertThat(FieldPlantIntake.read(file).bytes()).isEqualTo(PNG);
    }

    @Test void rejectsWrongMediaBeforeReadingAnyPlantData() {
        var file = new MockMultipartFile("photo", "plant.png", "image/png", "<svg onload=\"x\"/>".getBytes());
        assertThatThrownBy(() -> FieldPlantIntake.read(file))
            .isInstanceOf(IllegalArgumentException.class).hasMessageContaining("JPEG or PNG");
    }

    @Test void identificationDoesNotWriteAnything() throws Exception {
        var db = mock(JdbcTemplate.class);
        var model = mock(PlantIdentification.class);
        var intake = new FieldPlantIntake(db, model, "fixture");
        var file = new MockMultipartFile("photo", "plant.png", "image/png", PNG);
        var proposal = new PlantIdentification.Proposal("Tentative plant", true);
        when(model.identify(any(), eq("image/png"))).thenReturn(proposal);
        assertThat(intake.identify(file)).isEqualTo(proposal);
        verifyNoInteractions(db);
    }

    @Test void requiresEitherSpeciesOrExplicitUnknownWithoutCallingTheModel() {
        var db = mock(JdbcTemplate.class);
        var model = mock(PlantIdentification.class);
        var intake = new FieldPlantIntake(db, model, "fixture");
        var file = new MockMultipartFile("photo", "plant.png", "image/png", PNG);
        assertThatThrownBy(() -> intake.save(UUID.randomUUID(), file, "My plant", "", null, null, false))
            .isInstanceOf(IllegalArgumentException.class).hasMessageContaining("leave it unknown");
        assertThatThrownBy(() -> intake.save(UUID.randomUUID(), file, "", "", null, null, true))
            .isInstanceOf(IllegalArgumentException.class).hasMessageContaining("Give the plant a name");
        verifyNoInteractions(db, model);
    }
}
