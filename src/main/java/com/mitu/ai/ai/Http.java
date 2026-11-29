package com.mitu.ai.ai;

import org.springframework.http.client.ClientHttpRequestFactory;
import org.springframework.http.client.JdkClientHttpRequestFactory;

import java.net.http.HttpClient;
import java.time.Duration;
import java.util.concurrent.Executors;

/**
 * One shared HTTP client for every outside call (Gemini, Wikipedia, Google News).
 *
 * <p>The old clients opened a new connection, with a new TLS handshake, for almost every request. Java's
 * {@link HttpClient} keeps connections open and speaks HTTP/2, so a question reuses the connection the last
 * one opened and saves a few hundred milliseconds each time. Its work runs on virtual threads.
 */
public final class Http {

    private static final HttpClient CLIENT = HttpClient.newBuilder()
            .version(HttpClient.Version.HTTP_2)
            .connectTimeout(Duration.ofSeconds(5))
            .followRedirects(HttpClient.Redirect.NORMAL)
            .executor(Executors.newVirtualThreadPerTaskExecutor())
            .build();

    private Http() {}

    /** A request factory on the shared client; {@code read} is the most a response may take. */
    public static ClientHttpRequestFactory factory(Duration read) {
        JdkClientHttpRequestFactory f = new JdkClientHttpRequestFactory(CLIENT);
        f.setReadTimeout(read);
        return f;
    }
}
