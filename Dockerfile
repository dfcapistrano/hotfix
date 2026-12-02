# Sem dependências: o Node 24 traz o SQLite embutido (node:sqlite).
FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    DB_PATH=/data/hotfix.db
COPY package.json index.html styles.css ./
COPY src ./src
COPY brand ./brand
COPY server ./server
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
CMD ["node", "server/index.js"]
