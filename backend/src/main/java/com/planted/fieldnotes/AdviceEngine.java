package com.planted.fieldnotes;

/** Only this update's photo, note and a short plant-care context leave the host. */
interface AdviceEngine {
    enum Kind { SOIL, LIGHT, GENERAL }
    record Suggestion(Kind kind, String text) {}
    Suggestion suggest(String context, String note, byte[] photo, String mime);

    class Unavailable extends RuntimeException {
        final boolean retryable;
        Unavailable(boolean retryable) { super("Care analysis is unavailable"); this.retryable = retryable; }
    }

    final class CreditBalanceExhausted extends Unavailable {
        CreditBalanceExhausted() { super(false); }
    }
}
