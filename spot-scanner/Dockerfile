# Worker image only. The web UI is deployed on Netlify (see netlify.toml).
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
# tsx is a devDependency and is needed to run the worker
RUN npm ci --include=dev
COPY src ./src
COPY drizzle ./drizzle
COPY prompts ./prompts
COPY tsconfig.json ./tsconfig.json
CMD ["npm", "run", "worker"]
