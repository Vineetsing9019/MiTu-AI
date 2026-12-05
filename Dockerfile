# ---- build ----
FROM eclipse-temurin:21-jdk AS build
WORKDIR /app
COPY .mvn .mvn
COPY mvnw pom.xml ./
RUN chmod +x mvnw && ./mvnw -B -q dependency:go-offline
COPY src src
# The jar is unpacked (mitu.jar + lib/): Java starts faster from it, and it is what Class Data Sharing needs.
RUN ./mvnw -B -q -DskipTests package \
 && cp target/mitu-ai-*.jar mitu.jar \
 && java -Djarmode=tools -jar mitu.jar extract --destination /app/run

# ---- run ----
FROM eclipse-temurin:21-jre
WORKDIR /app
RUN useradd --system mitu && mkdir -p /app/data && chown mitu /app/data
COPY --from=build /app/run ./
# Class Data Sharing: one practice start records every class Spring loads into mitu.jsa, so each real
# start maps them from that file instead of reading and checking them again (about 45% faster to start).
# The practice start stops as soon as the app is built (no AI key, no web traffic, its data thrown away).
ENV JAVA_OPTS="-XX:MaxRAMPercentage=75 -XX:+UseSerialGC"
RUN MITU_DATA_DIR=/tmp/practice GEMINI_API_KEY= java $JAVA_OPTS -XX:ArchiveClassesAtExit=mitu.jsa \
      -Dspring.context.exit=onRefresh -jar mitu.jar \
 && rm -rf /tmp/practice
USER mitu
ENV PORT=8080
EXPOSE 8080
# If mitu.jsa ever doesn't match, Java starts normally without it (just slower), never fails.
ENTRYPOINT ["sh", "-c", "exec java $JAVA_OPTS -XX:SharedArchiveFile=mitu.jsa -jar mitu.jar"]
