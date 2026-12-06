FROM node:22-alpine
WORKDIR /app
COPY orbit-mcp-provider/package.json ./
RUN npm install --omit=dev
COPY orbit-mcp-provider/src ./src
ENV NODE_ENV=production
EXPOSE 10000
CMD ["npm", "start"]
