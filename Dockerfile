FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY llms.txt openapi.yaml robots.txt sitemap.xml ard.json agent.json server.json ./
COPY .well-known ./.well-known
COPY admin.html customer.html customer-en.html index.html index-en.html demo.html ./
ENV NODE_ENV=production
USER node
EXPOSE 3000
CMD ["node", "src/server.js"]
