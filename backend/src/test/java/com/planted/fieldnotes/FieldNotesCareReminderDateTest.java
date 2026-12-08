package com.planted.fieldnotes;

import org.junit.jupiter.api.Test;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneId;

import static org.assertj.core.api.Assertions.assertThat;

class FieldNotesCareReminderDateTest {
    @Test void localCalendarDayNotUtcDateOrExactHour(){
        Instant now=Instant.parse("2026-07-16T05:30:00Z");
        ZoneId pacific=ZoneId.of("America/Los_Angeles");
        // It is still July 15 on the Pacific coast; this check is later on that same day.
        assertThat(FieldNotes.onOrBeforeLocalToday(OffsetDateTime.parse("2026-07-16T06:30:00Z"),now,pacific)).isTrue();
        // Two instants on July 16 UTC can fall on different local dates.
        assertThat(FieldNotes.onOrBeforeLocalToday(OffsetDateTime.parse("2026-07-16T07:30:00Z"),now,pacific)).isFalse();
        assertThat(FieldNotes.onOrBeforeLocalToday(OffsetDateTime.parse("2026-07-15T06:30:00Z"),now,pacific)).isTrue();
    }
}
