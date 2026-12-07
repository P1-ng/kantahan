FROM node:20-alpine
WORKDIR /app
COPY package.json server.js channels.txt ./
COPY catalog ./catalog
COPY public ./public
ENV PORT=8080 MEDIA_DIR=/app/media DATA_DIR=/app/data
EXPOSE 8080
CMD ["node", "server.js"]
