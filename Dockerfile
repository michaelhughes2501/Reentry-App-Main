FROM node:22-alpine
WORKDIR /app
RUN addgroup -S nodejs -g 1001 && adduser -S nodejs -u 1001 -G nodejs && mkdir -p /app/data && chown -R nodejs:nodejs /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --chown=nodejs:nodejs . .
USER nodejs
ENV NODE_ENV=production PORT=3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.status===200?0:1)).catch(()=>process.exit(1))"
EXPOSE 3000
CMD ["node", "server.js"]
