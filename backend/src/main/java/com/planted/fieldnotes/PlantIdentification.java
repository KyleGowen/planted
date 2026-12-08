package com.planted.fieldnotes;

interface PlantIdentification {
    record Proposal(String species, boolean tentative) {}
    Proposal identify(byte[] photo, String mime);
}
