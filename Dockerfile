# Not yet built or run anywhere: Docker is not installed on the dev machine.
FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server ./server
COPY public ./public
COPY admin ./admin
ENV NODE_ENV=production DATA_DIR=/data PORT=3000 COOKIE_SECURE=1
VOLUME /data
EXPOSE 3000
USER node
CMD ["node", "server/index.js"]
