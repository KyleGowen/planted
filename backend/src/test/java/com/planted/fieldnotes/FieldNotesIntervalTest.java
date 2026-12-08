package com.planted.fieldnotes;

import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;

class FieldNotesIntervalTest {
    @Test void mapsKnownIntervalsWithoutInventingAClockForQualitativeGuidance(){
        assertThat(FieldNotes.intervalDays("weekly")).isEqualTo(7);
        assertThat(FieldNotes.intervalDays("every 14 days")).isEqualTo(14);
        assertThat(FieldNotes.intervalDays("3 weeks")).isEqualTo(21);
        assertThat(FieldNotes.intervalDays("twice weekly")).isEqualTo(3);
        assertThat(FieldNotes.intervalDays("when the soil feels dry")).isNull();
        assertThat(FieldNotes.intervalDays(null)).isNull();
    }
}