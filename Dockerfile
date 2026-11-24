FROM eclipse-temurin:25-jdk-alpine

RUN apk add --no-cache nodejs npm \
    && addgroup -S sandbox \
    && adduser -S -G sandbox -h /tmp sandbox

WORKDIR /app
COPY server.js __FormacaoDebugDriver.java ./
RUN javac __FormacaoDebugDriver.java \
    && chown -R root:root /app \
    && chmod -R a+rX /app

USER sandbox

ENV PORT=8080
EXPOSE 8080

CMD ["node", "server.js"]
