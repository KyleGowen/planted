package com.planted.fieldnotes;

import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

import java.util.List;

/** Deliberately synthetic; only installed on an explicit fixture profile, never makes network requests. */
@Component
@Profile("field-notes-demo")
class DemoAdvice implements AdviceEngine, PlantIdentification {
    public Suggestion suggest(String context, String note, byte[] photo, String mime) {
        if ("[fixture:offline]".equals(note)) throw new Unavailable(true);
        return new Suggestion(Kind.SOIL, "Demo suggestion: check the soil before deciding whether to water.");
    }

    public Proposal identify(List<Photo> photos, String clues) {
        if ("[fixture:credits-exhausted]".equals(clues)) throw new CreditBalanceExhausted();
        if ("[fixture:no-match]".equals(clues)) {
            return new Proposal(List.of(), true, "Photograph a leaf where it joins the stem.");
        }
        if ("[fixture:two-views]".equals(clues) && photos.size() == 2) {
            return new Proposal(List.of(
                new Candidate("Monstera adansonii", Rank.SPECIES, "Look for oval holes within the leaf.")
            ), false, null);
        }
        return new Proposal(List.of(
            new Candidate("Monstera deliciosa", Rank.SPECIES, "Look for splits at the leaf edge."),
            new Candidate("Monstera adansonii", Rank.SPECIES, "Look for oval holes within the leaf."),
            new Candidate("Philodendron", Rank.GENUS, "Check how each new leaf emerges.")
        ), true, "Show one mature leaf and its attachment to the stem.");
    }
}
