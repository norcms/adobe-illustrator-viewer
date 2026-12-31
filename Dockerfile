FROM rust:1.95-slim-bookworm AS engine
RUN rustup target add wasm32-unknown-unknown
WORKDIR /src/Engine
COPY Engine/Cargo.toml Engine/Cargo.lock ./
COPY Engine/src/ ./src/
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    cargo build --locked --release --target wasm32-unknown-unknown

FROM node:24-alpine AS build
WORKDIR /src/Browser
COPY Browser/package*.json ./
RUN npm ci --omit=optional --ignore-scripts --no-fund --no-audit
COPY Browser/ ./
COPY Engine/NOTICES.txt /src/Engine/NOTICES.txt
COPY --from=engine /src/Engine/target/wasm32-unknown-unknown/release/ifv_engine.wasm /src/Engine/target/wasm32-unknown-unknown/release/ifv_engine.wasm
RUN node build.mjs && node test.mjs

FROM nginx:1.28-alpine
COPY Browser/nginx.conf /etc/nginx/nginx.conf
COPY --from=build /src/Browser/dist/ /srv/illustrator-file-viewer/
USER nginx
EXPOSE 8080
HEALTHCHECK --interval=20s --timeout=3s --start-period=3s --retries=3 CMD wget -q -O /dev/null http://127.0.0.1:8080/health || exit 1
ENTRYPOINT ["nginx", "-g", "daemon off;"]
