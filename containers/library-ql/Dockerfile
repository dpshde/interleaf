# syntax=docker/dockerfile:1
# Single-source native Rust container linking crates/interleaf-core directly (ADR 0003 / ADR 0014).

FROM --platform=linux/amd64 rust:1.86-slim-bookworm@sha256:57d415bbd61ce11e2d5f73de068103c7bd9f3188dc132c97cef4a8f62989e944 AS builder

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    git \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /src
COPY crates/ /src/crates/

# Compile single-source Rust server linking crates/interleaf-core directly
# (thin LTO + 16 CGUs cuts Docker compile time ~3x; unit tests run in CI & `bun run check`).
RUN CARGO_PROFILE_RELEASE_LTO=thin CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16 \
    cargo build --release --locked --manifest-path /src/crates/Cargo.toml -p interleaf-library-server \
    && mkdir -p /out \
    && cp /src/crates/target/release/interleaf-library-server /out/interleaf-library-server

COPY src/data/corpus.json /src/corpus.json

# Fetch pinned dpshde/interleaf-library commit SHA (no floating branch) and pre-shard onto local disk
ARG INTERLEAF_LIBRARY_SHA=405dacf52501b1de8b2418f45b9fc450bfdd556b
RUN git init /tmp/lib \
    && git -C /tmp/lib remote add origin https://github.com/dpshde/interleaf-library.git \
    && git -C /tmp/lib fetch --depth 1 origin "${INTERLEAF_LIBRARY_SHA}" \
    && git -C /tmp/lib checkout --detach FETCH_HEAD \
    && [ "$(git -C /tmp/lib rev-parse HEAD)" = "${INTERLEAF_LIBRARY_SHA}" ] \
    && /out/interleaf-library-server --build-shards /tmp/lib /src/corpus.json /out/data \
    && rm -rf /tmp/lib

FROM --platform=linux/amd64 debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c AS runtime

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY --from=builder /out/interleaf-library-server /usr/local/bin/interleaf-library-server
COPY --from=builder /out/data /app/data

ENV PORT=8789
ENV INTERLEAF_DATA_DIR=/app/data

EXPOSE 8789

CMD ["/usr/local/bin/interleaf-library-server"]
