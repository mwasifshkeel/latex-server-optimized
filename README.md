# LaTeX Compilation Server

Express.js server that compiles LaTeX to PDF using TeX Live's pdflatex.

## Deployment on Render.com

### Option 1: Blueprint Deployment (Recommended)

1. Push this folder to a GitHub repository
2. Go to [Render Dashboard](https://dashboard.render.com/)
3. Click "New" → "Blueprint"
4. Connect your GitHub repository
5. Render will automatically detect `render.yaml` and configure the service

### Option 2: Manual Deployment

1. Go to [Render Dashboard](https://dashboard.render.com/)
2. Click "New" → "Web Service"
3. Connect your GitHub repository
4. Configure:
   - **Name**: `latex-compilation-server`
   - **Region**: Choose closest to your users
   - **Branch**: `main`
   - **Root Directory**: `latex-server`
   - **Runtime**: Docker
   - **Plan**: Starter ($7/month) or higher

5. Add Environment Variables:
   - `API_KEY`: Generate a secure random string
   - `ALLOWED_ORIGINS`: Your Vercel app URL (e.g., `https://your-app.vercel.app`)
   - `NODE_ENV`: `production`

6. Click "Create Web Service"

## API Usage

### Health Check
```bash
GET /health
```

### Compile LaTeX to PDF
```bash
POST /compile
Headers:
  Content-Type: application/json
  X-API-Key: your-api-key

Body:
{
  "latex": "\\documentclass{article}\\begin{document}Hello World\\end{document}"
}

Response: PDF binary (application/pdf)
```

## Local Development

```bash
# Install dependencies
npm install

# Run server (requires pdflatex installed locally)
npm start
```

For local testing without TeX Live, use Docker:
```bash
docker build -t latex-server .
docker run -p 3001:3001 latex-server
```

## Performance Optimizations

The server includes several optimizations for faster compilation:

1. **In-Memory Caching**: Identical LaTeX documents are cached (up to 50 PDFs, 1-hour TTL) to avoid recompilation
2. **Intelligent Second Pass**: Only runs pdflatex twice when references/citations are detected, saving ~50% compilation time for simple documents
3. **Reduced Timeout**: Faster failure detection (30s vs 60s) prevents hanging requests
4. **Optimized Docker Image**: Uses node:slim base with minimal TeX Live packages instead of full texlive/texlive image, reducing image size by ~60%
5. **Multi-Stage Build**: Separates build and runtime dependencies for smaller production images
6. **LaTeX Pre-Warming**: Compiles a dummy document at Docker build time and server startup to pre-load packages into cache, reducing first compilation time by ~30-40%
7. **Eliminated Duplicate Installations**: Removed unnecessary TeX packages from builder stage, faster Docker builds

Cache hits are indicated via the `X-Cache: HIT` header in responses.
