package com.planted.fieldnotes;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.planted.service.UserSettingsService;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.*;

import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class OpenAiAdviceContractTest {
    private final ObjectMapper json = new ObjectMapper();
    private final UserSettingsService settings = mock(UserSettingsService.class);
    private final AtomicInteger requests = new AtomicInteger();
    private final AtomicInteger status = new AtomicInteger(200);
    private final AtomicReference<String> authorization = new AtomicReference<>();
    private final AtomicReference<JsonNode> input = new AtomicReference<>();
    private final AtomicReference<String> completion = new AtomicReference<>();
    private HttpServer server;
    private OpenAiAdvice adapter;

    @BeforeEach void start() throws Exception {
        when(settings.getEffectiveOpenAiApiKey()).thenReturn("fixture-only");
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/v1/chat/completions", exchange -> {
            try {
                requests.incrementAndGet();
                authorization.set(exchange.getRequestHeaders().getFirst("Authorization"));
                input.set(json.readTree(exchange.getRequestBody()));
                var output = json.writeValueAsBytes(Map.of("choices", List.of(Map.of(
                    "finish_reason", "stop", "message", Map.of("content", completion.get())))));
                exchange.sendResponseHeaders(status.get(), output.length);
                exchange.getResponseBody().write(output);
            } finally {
                exchange.close();
            }
        });
        server.start();
        adapter = new OpenAiAdvice(json, settings, "gpt-4o", HttpClient.newHttpClient(),
            URI.create("http://127.0.0.1:" + server.getAddress().getPort() + "/v1/chat/completions"));
    }

    @AfterEach void stop() {
        if (server != null) server.stop(0);
    }

    @Test void requestsStrictCareAdviceWithOnlyTheProvidedContextAndPhoto() {
        completion.set("""
            {"kind":"SOIL","suggestion":"The yellow leaf alone is inconclusive. If the soil still feels damp, wait before watering."}
            """);
        var result = adapter.suggest("Synthetic plant; watered yesterday", "One yellow leaf", new byte[]{1, 2, 3}, "image/png");
        assertThat(result.kind()).isEqualTo(AdviceEngine.Kind.SOIL);
        assertThat(result.text()).contains("If the soil still feels damp");
        var payload = input.get();
        assertThat(authorization.get()).isEqualTo("Bearer fixture-only");
        assertThat(payload.path("model").asText()).isEqualTo("gpt-4o");
        assertThat(payload.at("/response_format/json_schema/strict").asBoolean()).isTrue();
        assertThat(payload.at("/response_format/json_schema/name").asText()).isEqualTo("plant_care");
        assertThat(payload.at("/messages/0/content").asText()).contains("Never rename");
        assertThat(payload.at("/messages/1/content/0/text").asText()).contains("Synthetic plant", "One yellow leaf");
        assertThat(payload.at("/messages/1/content/1/image_url/url").asText()).isEqualTo("data:image/png;base64,AQID");
    }

    @Test void returnsNoSuggestionWithoutInventingCareAndAcceptsTextOnly() {
        completion.set("""
            {"kind":"NONE","suggestion":null}
            """);
        assertThat(adapter.suggest("", "Looks the same", null, null)).isNull();
        assertThat(input.get().at("/messages/1/content").size()).isEqualTo(1);
    }

    @Test void identifiesPhotoWithoutAnyExistingPlantOrHistory() {
        completion.set("""
            {"species":"Monstera deliciosa","tentative":true}
            """);
        assertThat(adapter.identify(new byte[]{9}, "image/jpeg"))
            .isEqualTo(new PlantIdentification.Proposal("Monstera deliciosa", true));
        assertThat(input.get().at("/response_format/json_schema/name").asText()).isEqualTo("plant_identification");
        assertThat(input.get().at("/messages/1/content/0/text").asText()).doesNotContain("Existing plant", "owner");
        completion.set("""
            {"species":null,"tentative":true}
            """);
        assertThat(adapter.identify(new byte[]{9}, "image/jpeg")).isEqualTo(new PlantIdentification.Proposal(null, true));
    }

    @Test void detectsInvalidProviderOutputAndDoesNotTurnItIntoAnAction() {
        completion.set("""
            {"kind":"WATER_NOW","suggestion":"Already watered"}
            """);
        assertThatThrownBy(() -> adapter.suggest("", "Fixture", null, null))
            .isInstanceOfSatisfying(AdviceEngine.Unavailable.class, error -> assertThat(error.retryable).isTrue());
    }

    @Test void handlesThrottlingAndMissingCredentialSeparately() {
        completion.set("{}");
        status.set(429);
        assertThatThrownBy(() -> adapter.identify(new byte[]{9}, "image/jpeg"))
            .isInstanceOfSatisfying(AdviceEngine.Unavailable.class, error -> assertThat(error.retryable).isTrue());
        when(settings.getEffectiveOpenAiApiKey()).thenReturn("");
        assertThatThrownBy(() -> adapter.suggest("", "Fixture", null, null))
            .isInstanceOfSatisfying(AdviceEngine.Unavailable.class, error -> assertThat(error.retryable).isFalse());
        assertThat(requests.get()).isEqualTo(1);
    }
}
