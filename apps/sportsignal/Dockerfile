# SportSignal — zero-dependency Node.js app
FROM node:22-alpine

WORKDIR /app

# no npm dependencies, only source
COPY package.json ./
COPY server.js ./
COPY core ./core
COPY public ./public

RUN mkdir -p /app/data
ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
