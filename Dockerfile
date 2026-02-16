# Multi-stage build for smaller image size
FROM node:20-slim as builder

# Create app directory
WORKDIR /app

# Copy package files first (better layer caching)
COPY package*.json ./

# Install dependencies
RUN npm ci --omit=dev --no-audit --no-fund

# Production stage
FROM node:20-slim

# Install only runtime dependencies (minimal TeX packages)
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
    texlive-latex-base \
    texlive-latex-extra \
    texlive-fonts-recommended \
    curl \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/* /tmp/* /var/tmp/*

WORKDIR /app

# Pre-warm LaTeX: Create a dummy document and compile it
# This loads packages into cache for faster subsequent compilations
RUN echo '\\documentclass[letterpaper,11pt]{article}\n\
\\usepackage{latexsym}\n\
\\usepackage[empty]{fullpage}\n\
\\usepackage{titlesec}\n\
\\usepackage{marvosym}\n\
\\usepackage[usenames,dvipsnames]{color}\n\
\\usepackage{verbatim}\n\
\\usepackage{enumitem}\n\
\\usepackage[hidelinks]{hyperref}\n\
\\usepackage{fancyhdr}\n\
\\usepackage[english]{babel}\n\
\\usepackage{tabularx}\n\
\\begin{document}\n\
Warmup\n\
\\end{document}' > /tmp/warmup.tex \
    && cd /tmp \
    && pdflatex -interaction=batchmode -halt-on-error warmup.tex > /dev/null 2>&1 || true \
    && rm -f /tmp/warmup.* \
    && echo "LaTeX pre-warmed"

# Copy node_modules from builder
COPY --from=builder /app/node_modules ./node_modules

# Copy server code
COPY . .

# Expose port
EXPOSE 3001

# Set environment variables
ENV NODE_ENV=production
ENV PORT=3001

# Health check with faster interval
HEALTHCHECK --interval=15s --timeout=5s --start-period=5s --retries=2 \
    CMD curl -f http://localhost:3001/health || exit 1

# Start server
CMD ["node", "server.js"]
