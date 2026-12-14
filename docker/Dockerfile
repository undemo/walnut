FROM rust@sha256:93ce27a88655056a51dbdd8f5f2d7ddc071c7b0070fb288a37b5a285fc83971e
ENV DEBIAN_FRONTEND=noninteractive
RUN sed -i 's,http://,https://,g' /etc/apt/sources.list.d/debian.sources && apt-get update && apt-get install -y --no-install-recommends \
    libmupdf-dev=1.21.1+ds2-1+deb12u1 python3-fitz=1.21.1+ds1-1+b4 \
    libsdl2-dev libmujs-dev libgumbo-dev libjbig2dec0-dev libharfbuzz-dev libleptonica-dev \
    texlive-xetex texlive-lang-chinese texlive-publishers texlive-fonts-recommended fonts-noto-cjk && rm -rf /var/lib/apt/lists/*
RUN rustup component add rustfmt clippy
RUN curl -fsSL --retry 3 https://github.com/casey/just/releases/download/1.40.0/just-1.40.0-aarch64-unknown-linux-musl.tar.gz -o /tmp/just.tgz && tar -xzf /tmp/just.tgz -C /usr/local/bin just && rm /tmp/just.tgz
RUN curl -fsSL --retry 3 https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%400.17.0/tectonic-0.17.0-aarch64-unknown-linux-musl.tar.gz -o /tmp/tectonic.tgz && tar -xzf /tmp/tectonic.tgz -C /usr/local/bin tectonic && rm /tmp/tectonic.tgz
WORKDIR /workspace
RUN apt-get update && apt-get install -y --no-install-recommends valgrind=1:3.19.0-1 && rm -rf /var/lib/apt/lists/*
ARG NODE_VERSION=24.12.0
ARG PNPM_VERSION=10.25.0
RUN curl --retry 3 -fsSL https://registry.npmjs.org/node-linux-arm64/-/node-linux-arm64-${NODE_VERSION}.tgz | tar -xz -C /usr/local --strip-components=1 package/bin/node && node --version
RUN mkdir -p /opt/pnpm && curl --retry 3 -fsSL https://registry.npmjs.org/pnpm/-/pnpm-${PNPM_VERSION}.tgz | tar -xz -C /opt/pnpm --strip-components=1 && ln -s /opt/pnpm/bin/pnpm.cjs /usr/local/bin/pnpm && pnpm --version
RUN apt-get update && apt-get install -y --no-install-recommends mupdf-tools=1.21.1+ds2-1+deb12u1 chromium=156.0.8078.129-1~deb12u1 && rm -rf /var/lib/apt/lists/*
RUN apt-get update && apt-get install -y --no-install-recommends libxxhash-dev=0.8.1-1 && rm -rf /var/lib/apt/lists/*
RUN apt-get update && apt-get install -y --no-install-recommends biber=2.18-1 texlive-bibtex-extra=2022.20230122-4 && rm -rf /var/lib/apt/lists/*
RUN apt-get update && apt-get install -y --no-install-recommends libvips-tools=8.14.1-3+deb12u3 librsvg2-bin=2.54.7+dfsg-1~deb12u2 && rm -rf /var/lib/apt/lists/*
RUN apt-get update && apt-get install -y --no-install-recommends texlive-science=2022.20230122-4 texlive-plain-generic=2022.20230122-4 lmodern=2.005-1 cm-super=0.3.4-17 && rm -rf /var/lib/apt/lists/*
