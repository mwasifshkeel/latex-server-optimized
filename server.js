const express = require("express");
const cors = require("cors");
const morgan = require("morgan");
const { execSync, spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const { v4: uuidv4 } = require("uuid");
const crypto = require("crypto");

const app = express();
const PORT = process.env.PORT || 3001;
const API_KEY = process.env.API_KEY || "development-key";

// Simple in-memory cache for compiled PDFs
const pdfCache = new Map();
const MAX_CACHE_SIZE = 50; // Store up to 50 compiled PDFs
const CACHE_TTL = 1000 * 60 * 60; // 1 hour

// Middleware
app.use(
  cors({
    origin: process.env.ALLOWED_ORIGINS?.split(",") || "*",
    methods: ["POST", "GET"],
    allowedHeaders: ["Content-Type", "X-API-Key"],
  }),
);
app.use(express.json({ limit: "10mb" }));

// Request logging
app.use(
  morgan(
    ":method :url :status :res[content-length] - :response-time ms :date[iso]",
  ),
);

// Health check endpoint
app.get("/health", (req, res) => {
  res.json({
    status: "healthy",
    timestamp: new Date().toISOString(),
    pdflatex: checkPdflatex(),
    cache: {
      size: pdfCache.size,
      maxSize: MAX_CACHE_SIZE
    }
  });
});

// Check if pdflatex is available
function checkPdflatex() {
  try {
    execSync("pdflatex --version", { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
}

// Cache management functions
function getCacheKey(latex) {
  return crypto.createHash("md5").update(latex).digest("hex");
}

function getFromCache(key) {
  const cached = pdfCache.get(key);
  if (!cached) return null;
  
  // Check if cache entry has expired
  if (Date.now() - cached.timestamp > CACHE_TTL) {
    pdfCache.delete(key);
    return null;
  }
  
  return cached.pdf;
}

function addToCache(key, pdfBuffer) {
  // Implement simple LRU - remove oldest if cache is full
  if (pdfCache.size >= MAX_CACHE_SIZE) {
    const firstKey = pdfCache.keys().next().value;
    pdfCache.delete(firstKey);
  }
  
  pdfCache.set(key, {
    pdf: pdfBuffer,
    timestamp: Date.now()
  });
}

// API Key validation middleware
function validateApiKey(req, res, next) {
  const apiKey = req.headers["x-api-key"];

  // Skip API key check in development
  if (process.env.NODE_ENV === "development") {
    return next();
  }

  if (!apiKey || apiKey !== API_KEY) {
    return res.status(401).json({ error: "Invalid or missing API key" });
  }

  next();
}

// Main compilation endpoint
app.post("/compile", validateApiKey, async (req, res) => {
  const { latex } = req.body;

  if (!latex) {
    return res.status(400).json({ error: "LaTeX content is required" });
  }

  // Check cache first
  const cacheKey = getCacheKey(latex);
  const cachedPdf = getFromCache(cacheKey);
  
  if (cachedPdf) {
    console.log("Serving from cache");
    res.set({
      "Content-Type": "application/pdf",
      "Content-Disposition": 'attachment; filename="resume.pdf"',
      "Content-Length": cachedPdf.length,
      "X-Cache": "HIT"
    });
    return res.send(cachedPdf);
  }

  const jobId = uuidv4();
  const workDir = path.join("/tmp", `latex-${jobId}`);
  const texFile = path.join(workDir, "document.tex");
  const pdfFile = path.join(workDir, "document.pdf");
  const auxFile = path.join(workDir, "document.aux");

  try {
    // Create working directory
    fs.mkdirSync(workDir, { recursive: true });

    // Write LaTeX file
    fs.writeFileSync(texFile, latex, "utf8");

    // Run pdflatex with optimized settings
    const pdflatexBaseArgs = [
      "-interaction=nonstopmode",
      "-halt-on-error",
      "-output-directory=" + workDir,
    ];

    // First pass - check if we need a second pass
    await runPdflatex([...pdflatexBaseArgs, texFile], workDir);
    
    // Check if second pass is needed by looking for aux file changes
    let needsSecondPass = false;
    if (fs.existsSync(auxFile)) {
      const auxContent = fs.readFileSync(auxFile, "utf8");
      // Check for references, citations, or labels that need resolution
      needsSecondPass = /\\citation|\\@writefile|\\newlabel/.test(auxContent);
    }

    // Second pass only if needed
    if (needsSecondPass) {
      await runPdflatex([...pdflatexBaseArgs, texFile], workDir);
    }

    // Check if PDF was created
    if (!fs.existsSync(pdfFile)) {
      // Read log file for error details
      const logFile = path.join(workDir, "document.log");
      let errorDetails = "PDF generation failed";
      if (fs.existsSync(logFile)) {
        const log = fs.readFileSync(logFile, "utf8");
        // Extract error messages
        const errorMatch = log.match(/^!.*$/gm);
        if (errorMatch) {
          errorDetails = errorMatch.join("\n");
        }
      }
      throw new Error(errorDetails);
    }

    // Read and cache PDF
    const pdfBuffer = fs.readFileSync(pdfFile);
    addToCache(cacheKey, pdfBuffer);
    
    res.set({
      "Content-Type": "application/pdf",
      "Content-Disposition": 'attachment; filename="resume.pdf"',
      "Content-Length": pdfBuffer.length,
      "X-Cache": "MISS"
    });
    res.send(pdfBuffer);
  } catch (error) {
    console.error("Compilation error:", error.message);
    res.status(500).json({
      error: "Compilation failed",
      details: error.message,
    });
  } finally {
    // Cleanup
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {}
  }
});

// Run pdflatex as a promise with optimizations
function runPdflatex(args, cwd) {
  return new Promise((resolve, reject) => {
    const process = spawn("pdflatex", args, {
      cwd,
      timeout: 30000, // Reduced to 30 second timeout for faster failure
      stdio: ["ignore", "pipe", "pipe"] // Don't need stdin
    });

    let stderr = "";

    // We don't need to collect stdout for performance
    process.stdout.on("data", () => {});

    process.stderr.on("data", (data) => {
      stderr += data.toString();
    });

    process.on("close", (code) => {
      // pdflatex may return non-zero but still produce PDF
      // Only reject on actual errors
      if (code === null) {
        reject(new Error("Process timed out"));
      } else {
        resolve({ stderr, code });
      }
    });

    process.on("error", (err) => {
      reject(err);
    });
  });
}

// Warm-up LaTeX on server start to cache packages
async function warmupLatex() {
  console.log("Warming up LaTeX compiler...");
  const warmupDir = path.join("/tmp", "latex-warmup");
  const warmupTex = path.join(warmupDir, "warmup.tex");
  
  // Minimal resume-like document to load common packages
  const warmupLatex = `\\documentclass[letterpaper,11pt]{article}
\\usepackage{latexsym}
\\usepackage[empty]{fullpage}
\\usepackage{titlesec}
\\usepackage[usenames,dvipsnames]{color}
\\usepackage{enumitem}
\\usepackage[hidelinks]{hyperref}
\\usepackage{fancyhdr}
\\usepackage[english]{babel}
\\usepackage{tabularx}
\\begin{document}
Warmup compilation
\\end{document}`;

  try {
    fs.mkdirSync(warmupDir, { recursive: true });
    fs.writeFileSync(warmupTex, warmupLatex, "utf8");
    
    const args = [
      "-interaction=batchmode",
      "-halt-on-error",
      "-output-directory=" + warmupDir,
      warmupTex
    ];
    
    await runPdflatex(args, warmupDir);
    console.log("✓ LaTeX warm-up completed successfully");
  } catch (error) {
    console.warn("LaTeX warm-up failed (non-critical):", error.message);
  } finally {
    try {
      fs.rmSync(warmupDir, { recursive: true, force: true });
    } catch {}
  }
}

// Start server
app.listen(PORT, async () => {
  console.log(`LaTeX compilation server running on port ${PORT}`);
  console.log(`pdflatex available: ${checkPdflatex()}`);
  
  // Warm up LaTeX in background
  warmupLatex().catch(err => console.error("Warmup error:", err));
});
