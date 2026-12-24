FROM node:22-alpine
ENV NODE_ENV=production TZ=Africa/Accra UPLOAD_DIR=/data/uploads BACKUP_DIR=/data/backups PORT=3000
RUN apk add --no-cache tzdata wget
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY views ./views
COPY public ./public
RUN mkdir -p /data/uploads /data/backups && chown -R node:node /data
USER node
EXPOSE 3000
VOLUME ["/data/uploads", "/data/backups"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s CMD wget -qO- http://127.0.0.1:3000/health || exit 1
CMD ["node", "src/server.js"]
