FROM rust@sha256:93ce27a88655056a51dbdd8f5f2d7ddc071c7b0070fb288a37b5a285fc83971e AS dev
ENV DEBIAN_FRONTEND=noninteractive
# 阿里云 ECS 可传 APT_MIRROR=http://mirrors.cloud.aliyuncs.com（内网源）加速。
ARG APT_MIRROR=https://deb.debian.org
RUN sed -i "s,http://deb.debian.org,${APT_MIRROR},g" /etc/apt/sources.list.d/debian.sources && apt-get update && apt-get install -y --no-install-recommends \
    libmupdf-dev=1.21.1+ds2-1+deb12u1 python3-fitz=1.21.1+ds1-1+b4 \
    libsdl2-dev libmujs-dev libgumbo-dev libjbig2dec0-dev libharfbuzz-dev libleptonica-dev \
    xz-utils fonts-noto-cjk && rm -rf /var/lib/apt/lists/*
ARG RUSTUP_DIST_SERVER=https://static.rust-lang.org
RUN RUSTUP_DIST_SERVER=${RUSTUP_DIST_SERVER} rustup component add rustfmt clippy
# GitHub 慢时可传 GITHUB_DOWNLOAD 指向按相同路径存放发布文件的地址。
ARG GITHUB_DOWNLOAD=https://github.com
RUN curl -fsSL --retry 3 ${GITHUB_DOWNLOAD}/casey/just/releases/download/1.40.0/just-1.40.0-$(uname -m)-unknown-linux-musl.tar.gz -o /tmp/just.tgz && tar -xzf /tmp/just.tgz -C /usr/local/bin just && rm /tmp/just.tgz
RUN curl -fsSL --retry 3 ${GITHUB_DOWNLOAD}/tectonic-typesetting/tectonic/releases/download/tectonic%400.17.0/tectonic-0.17.0-$(uname -m)-unknown-linux-musl.tar.gz -o /tmp/tectonic.tgz && tar -xzf /tmp/tectonic.tgz -C /usr/local/bin tectonic && rm /tmp/tectonic.tgz
WORKDIR /workspace
RUN apt-get update && apt-get install -y --no-install-recommends valgrind=1:3.19.0-1 && rm -rf /var/lib/apt/lists/*
ARG NODE_VERSION=24.12.0
ARG PNPM_VERSION=10.25.0
ARG NPM_REGISTRY=https://registry.npmjs.org
RUN arch=$(dpkg --print-architecture | sed s/amd64/x64/) && curl --retry 3 -fsSL ${NPM_REGISTRY}/node-linux-$arch/-/node-linux-$arch-${NODE_VERSION}.tgz | tar -xz -C /usr/local --strip-components=1 package/bin/node && node --version
RUN mkdir -p /opt/pnpm && curl --retry 3 -fsSL ${NPM_REGISTRY}/pnpm/-/pnpm-${PNPM_VERSION}.tgz | tar -xz -C /opt/pnpm --strip-components=1 && ln -s /opt/pnpm/bin/pnpm.cjs /usr/local/bin/pnpm && pnpm --version
RUN apt-get update && apt-get install -y --no-install-recommends mupdf-tools=1.21.1+ds2-1+deb12u1 chromium=156.0.8078.149-1~deb12u1 && rm -rf /var/lib/apt/lists/*
RUN apt-get update && apt-get install -y --no-install-recommends libxxhash-dev=0.8.1-1 && rm -rf /var/lib/apt/lists/*
RUN apt-get update && apt-get install -y --no-install-recommends libvips-tools=8.14.1-3+deb12u3 librsvg2-bin=2.54.7+dfsg-1~deb12u2 && rm -rf /var/lib/apt/lists/*
ENV PATH="/cache/tex-base-2026/bin:${PATH}"

# scripts/dev image assembles this build context in a disposable directory.
FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e AS runtime
COPY ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
ARG APT_MIRROR=https://deb.debian.org
RUN sed -i "s,http://deb.debian.org,${APT_MIRROR},g" /etc/apt/sources.list.d/debian.sources && apt-get update && apt-get install -y --no-install-recommends \
    xz-utils fontconfig libsdl2-2.0-0 libicu72 libxxhash0 file mupdf-tools libvips-tools librsvg2-bin && rm -rf /var/lib/apt/lists/*
COPY bin/ /usr/local/bin/
COPY tex-base-2026/ /opt/tex-base-2026/
COPY build/ /build/
ENV LEAF_TEXPRESSO=/usr/local/bin/texpresso LEAF_TEX_SEED=/opt/tex-base-2026 PATH="/opt/tex-base-2026/bin:${PATH}" \
    XDG_CACHE_HOME=/cache LEAF_HOST=0.0.0.0 LEAF_PORT=41800
WORKDIR /build
CMD ["node", "server.mjs", "/library"]
