FROM node:22-slim

WORKDIR /app

# Install gemini CLI globally if needed by the MCP server
RUN npm install -g @google/gemini-cli || true

COPY package*.json ./
RUN npm ci --omit=dev || npm install --omit=dev

COPY . .
RUN npm run build || true

ENV PORT=8080
ENV HOST=0.0.0.0

EXPOSE 8080

CMD ["node", "dist/index.js"]
