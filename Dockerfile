FROM node:22-slim

WORKDIR /app

# Install gemini CLI globally if needed by the MCP server
RUN npm install -g @google/gemini-cli || true

COPY package*.json ./
# Full install: typescript (tsc) is a devDependency and is required
# by `npm run build`. Omitting dev deps left dist/ unbuilt.
RUN npm ci || npm install

COPY . .
# Fail the image build if compilation fails instead of shipping
# a container with no dist/index.js.
RUN npm run build && npm prune --omit=dev && test -f dist/index.js

ENV PORT=8080
ENV HOST=0.0.0.0
EXPOSE 8080

# dist/index.js is a stdio MCP server and never binds a port, so run
# the HTTP bridge: it serves /health and forwards /mcp to the server.
CMD ["node", "render-http.mjs"]
