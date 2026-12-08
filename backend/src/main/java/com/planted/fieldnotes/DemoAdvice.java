package com.planted.fieldnotes;

import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

/** Deliberately synthetic; only installed on an explicit fixture profile, never makes network requests. */
@Component @Profile("field-notes-demo")
class DemoAdvice implements AdviceEngine {
    public String suggest(String context,String note,byte[] photo,String mime) {
        if("[fixture:offline]".equals(note)) throw new Unavailable(true);
        return "Demo suggestion: check the soil before deciding whether to water.";
    }
}
