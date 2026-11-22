package com.mitu.ai;

import io.swagger.v3.oas.annotations.OpenAPIDefinition;
import io.swagger.v3.oas.annotations.info.Info;
import io.swagger.v3.oas.annotations.info.License;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.context.properties.ConfigurationPropertiesScan;

/** MiTu AI Assistant: chat with your documents (RAG with page citations) and turn photos into art. */
@SpringBootApplication
@ConfigurationPropertiesScan
@OpenAPIDefinition(info = @Info(
        title = "MiTu AI API",
        version = "2.0",
        description = "Chat with your documents (hybrid RAG with page citations, streamed answers), "
                + "manage a private document workspace (send your workspace id in the X-Mitu-User header), "
                + "and turn photos into art.",
        license = @License(name = "MIT")))
public class MituApplication {
    public static void main(String[] args) {
        SpringApplication.run(MituApplication.class, args);
    }
}
