package com.planted.fieldnotes;

/** Service boundary. Only this update's note, photo and a short, local care context leave the host. */
interface AdviceEngine {
    String suggest(String context, String note, byte[] photo, String mime);
    class Unavailable extends RuntimeException {
        final boolean retryable;
        Unavailable(boolean retryable) { super("Care analysis is unavailable"); this.retryable=retryable; }
    }
}
