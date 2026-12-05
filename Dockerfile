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
# Java only uses the file when its compressed-pointer setting matches the real start's. A 75% heap of a
# big build machine (over 32 GB) turns those pointers off, while Render's 512 MB server has them on, so the
# practice start gets a small fixed heap. A second start then checks the file can be used (-Xshare:on).
ENV JAVA_OPTS="-XX:MaxRAMPercentage=75 -XX:+UseSerialGC"
RUN MITU_DATA_DIR=/tmp/practice GEMINI_API_KEY= java $JAVA_OPTS -Xmx384m -XX:ArchiveClassesAtExit=mitu.jsa \
      -Dspring.context.exit=onRefresh -jar mitu.jar \
 && rm -rf /tmp/practice \
 && if MITU_DATA_DIR=/tmp/check GEMINI_API_KEY= java $JAVA_OPTS -Xmx384m -XX:SharedArchiveFile=mitu.jsa -Xshare:on \
         -Dspring.context.exit=onRefresh -jar mitu.jar > /tmp/check.log 2>&1; \
    then echo "mitu.jsa: usable"; \
    else echo "mitu.jsa: NOT usable"; grep -i "shar\|cds\|archive" /tmp/check.log | head -5; fi \
 && rm -rf /tmp/check /tmp/check.log
USER mitu
ENV PORT=8080
EXPOSE 8080
# If mitu.jsa ever doesn't match, Java starts normally without it (just slower), never fails.
ENTRYPOINT ["sh", "-c", "exec java $JAVA_OPTS -XX:SharedArchiveFile=mitu.jsa -jar mitu.jar"]
