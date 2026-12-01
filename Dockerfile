FROM node:22-alpine
WORKDIR /app
RUN addgroup -S nodejs -g 1001 && adduser -S nodejs -u 1001 -G nodejs
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
RUN chown -R nodejs:nodejs /app
COPY --chown=nodejs:nodejs . .
USER nodejs
# DATABASE_URL (Neon, pooled) and JWT_SECRET are passed in at run time.
ENV NODE_ENV=production PORT=3000
EXPOSE 3000
CMD ["node", "server.js"]
