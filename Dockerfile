FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
RUN mkdir -p public && cp node_modules/@simplewebauthn/browser/dist/bundle/index.umd.min.js public/passkey.js
COPY src ./src
COPY llms.txt openapi.yaml robots.txt sitemap.xml ard.json agent.json server.json ./
COPY .well-known ./.well-known
COPY admin.html customer.html customer-en.html index.html index-en.html demo.html ./
COPY admin-manifest.webmanifest admin-sw.js admin-icon.svg ./
ENV NODE_ENV=production
USER node
EXPOSE 3000
CMD ["node", "src/server.js"]
