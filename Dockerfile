FROM node:24-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY server.js bank.js video.js ./
ENV HOST=0.0.0.0 PORT=8080
USER node
EXPOSE 8080
CMD ["node","server.js"]
