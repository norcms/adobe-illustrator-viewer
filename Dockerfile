FROM node:24-alpine AS build
WORKDIR /src/Browser
COPY Browser/package*.json ./
RUN npm ci --omit=optional --ignore-scripts --no-fund --no-audit
COPY Web/ ../Web/
COPY Browser/ ./
RUN node build.mjs && node test.mjs

FROM nginx:1.28-alpine
COPY Browser/nginx.conf /etc/nginx/nginx.conf
COPY --from=build /src/Browser/dist/ /srv/layerpeek/
USER nginx
EXPOSE 8080
HEALTHCHECK --interval=20s --timeout=3s --start-period=3s --retries=3 CMD wget -q -O /dev/null http://127.0.0.1:8080/health || exit 1
ENTRYPOINT ["nginx", "-g", "daemon off;"]
