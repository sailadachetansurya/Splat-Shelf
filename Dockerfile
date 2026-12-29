FROM node:24-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .
RUN npm run build

ENV HOST=0.0.0.0
ENV PORT=4173
ENV DATA_DIR=/data
ENV SEED_MODE=demo
ENV INSTANCE_NAME=SplatShelf

VOLUME ["/data"]
EXPOSE 4173

CMD ["node", "server/index.js"]
