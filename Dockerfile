FROM node:26-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# Everything the server needs is bundled into dist.
FROM node:26-slim
WORKDIR /app
ENV NODE_ENV=production PORT=8000
COPY --from=build /app/dist ./dist
COPY package.json ./
# The news archive and translation models. Mount a volume here to keep them.
RUN mkdir /data && chown node /data
ENV ARCHIVE_DIR=/data/news TRANSLATE_DIR=/data/models
VOLUME /data
USER node
EXPOSE 8000
HEALTHCHECK CMD node -e "fetch('http://localhost:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "--disable-warning=ExperimentalWarning", "dist/server.js"]
