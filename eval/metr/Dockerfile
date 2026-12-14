FROM oven/bun:1.4.4-debian AS base

# Install Docker CLI + Compose plugin
RUN apt-get update && \
    apt-get install -y ca-certificates curl gnupg && \
    install -m 0755 -d /etc/apt/keyrings && \
    curl -fsSL https://download.docker.com/linux/debian/gpg | gpg --dearmor -o /etc/apt/keyrings/docker.gpg && \
    chmod a+r /etc/apt/keyrings/docker.gpg && \
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/debian bookworm stable" \
      > /etc/apt/sources.list.d/docker.list && \
    apt-get update && \
    apt-get install -y docker-ce-cli docker-compose-plugin && \
    rm -rf /var/lib/apt/lists/*

# Install Python (for TaskFamily)
RUN apt-get update && \
    apt-get install -y python3 python3-pip && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy gym source and generate Prisma clients
COPY . .
RUN bun install --frozen-lockfile && bun run db:generate && \
    useradd -m -s /bin/bash agent && \
    chown -R root:root /app && \
    chmod -R a+rX /app/specs && \
    chmod -R go-rwx /app/eval /app/data /app/services /app/packages /app/tests /app/scripts /app/docs
