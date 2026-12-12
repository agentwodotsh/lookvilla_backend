FROM node:22-alpine

WORKDIR /app

RUN apk add --no-cache libc6-compat wget

COPY package.json ./
RUN npm install --omit=dev

COPY tsconfig.json ./
COPY src ./src

RUN mkdir -p /data/uploads

ENV NODE_ENV=production
ENV PORT=4000
ENV UPLOADS_DIR=/data/uploads

EXPOSE 4000

CMD ["npm", "start"]
