FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY tsconfig.json ./
COPY src ./src
RUN mkdir -p /data && chown node:node /data
USER node
CMD ["npx", "tsx", "src/index.ts"]
