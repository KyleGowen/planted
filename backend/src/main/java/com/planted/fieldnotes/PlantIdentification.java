package com.planted.fieldnotes;

import com.fasterxml.jackson.annotation.JsonProperty;

import java.util.List;

interface PlantIdentification {
    record Photo(byte[] bytes, String mime) {}
    enum Rank { SPECIES, GENUS, FAMILY }
    record Candidate(String name, Rank rank, String distinguishingFeature) {}

    record Proposal(List<Candidate> candidates, boolean tentative, String nextPhoto) {
        // Older browser tabs understand only the single-species response.
        @JsonProperty("species")
        public String singleSpecies() {
            return !tentative && candidates.size() == 1 && candidates.get(0).rank() == Rank.SPECIES
                ? candidates.get(0).name() : null;
        }
    }

    Proposal identify(List<Photo> photos, String clues);
}
