FROM eclipse-temurin:25-jdk-alpine

RUN apk add --no-cache nodejs npm

WORKDIR /app
COPY server.js .

ENV PORT=8080
EXPOSE 8080

CMD ["node", "server.js"]
