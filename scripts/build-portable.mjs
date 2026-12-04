import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const OUT_ROOT = path.join(ROOT_DIR, 'dist-package');
const BUNDLE_DIR = path.join(OUT_ROOT, 'Deezer-Canonicalizer');
const ZIP_PATH = path.join(OUT_ROOT, 'Deezer-Canonicalizer.zip');

// Verify pre-built frontend exists
const distIndex = path.join(ROOT_DIR, 'client', 'dist', 'index.html');
if (!fs.existsSync(distIndex)) {
  console.error('ERROR: client/dist/index.html not found. Run `npm run build` first.');
  process.exit(1);
}

// Clean previous package output
fs.rmSync(BUNDLE_DIR, { recursive: true, force: true });
fs.rmSync(ZIP_PATH, { force: true });
fs.mkdirSync(BUNDLE_DIR, { recursive: true });

function copyRel(relPath) {
  const src = path.join(ROOT_DIR, relPath);
  const dst = path.join(BUNDLE_DIR, relPath);
  if (!fs.existsSync(src)) {
    throw new Error(`Missing required path: ${relPath}`);
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.cpSync(src, dst, { recursive: true });
}

// Backend (zero external npm dependencies)
copyRel('server');
copyRel('shared');

// Frontend: pre-built production bundle + full React/Vite UX source code (excluding node_modules)
copyRel(path.join('client', 'dist'));
copyRel(path.join('client', 'src'));
copyRel(path.join('client', 'index.html'));
copyRel(path.join('client', 'package.json'));
copyRel(path.join('client', 'package-lock.json'));
copyRel(path.join('client', 'vite.config.js'));

// Icon & Launcher / Installer scripts
copyRel(path.join('assets', 'canonicalizer.ico'));
copyRel(path.join('scripts', 'launch.ps1'));
copyRel(path.join('scripts', 'create-shortcut.ps1'));
copyRel(path.join('scripts', 'install.ps1'));
copyRel(path.join('scripts', 'make-icon.mjs'));

// Top-level double-click installers & docs
copyRel('Install-Deezer-Canonicalizer.bat');
copyRel('Start Deezer Canonicalizer.bat');
copyRel('package.json');
copyRel('.env.example');
copyRel('README.md');

// Plain-English setup guide right inside the portable folder
const setupTxt = `DEEZER CANONICALIZER — QUICK SETUP GUIDE (WINDOWS)
===================================================

Everything needed to run the local server and full web UI is inside this folder!
(Your personal API keys and local database were intentionally left out so it starts clean.)

STEP 1: Copy this folder to a permanent spot on the PC
  For example: C:\\Apps\\Deezer-Canonicalizer  or  Documents\\Deezer-Canonicalizer
  (Don't run it from inside a .zip file — extract/unzip it first!)

STEP 2: Double-click "Install-Deezer-Canonicalizer.bat"
  - Checks if Node.js 24 LTS (or 22.13+) is installed.
  - If Node.js is missing or too old, it offers to install Node.js LTS
    automatically via Windows (winget) or opens https://nodejs.org/ for you.
  - Creates the custom-icon "Deezer Canonicalizer" shortcut on your Desktop.
  - Launches the local server and opens http://localhost:3456 in your browser!

STEP 3: Daily Use
  - Double-click the "Deezer Canonicalizer" icon on your Desktop (or
    "Start Deezer Canonicalizer.bat" in this folder) anytime to launch.
  - Optional AI Supercharger: Click the gear icon (Settings) in the top-left
    of the app to paste a Gemini, OpenAI, or Anthropic API key (stored only
    locally in data\\cache.db on that PC).
  - When done, you can close the minimized "Deezer Canonicalizer Server"
    taskbar window whenever you want to stop the local server.

OPTIONAL — EDITING / REBUILDING THE FRONTEND UX CODE
  The web UI is already pre-built in client\\dist\\ so normal use requires ZERO
  npm installs. If you ever modify files inside client\\src\\, run:
    cd client
    npm install
    npm run build
`;

fs.writeFileSync(path.join(BUNDLE_DIR, 'SETUP-INSTRUCTIONS.txt'), setupTxt, 'utf8');

// Create a convenient .zip archive using built-in Windows PowerShell Compress-Archive
if (process.platform === 'win32') {
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      `$ProgressPreference = 'SilentlyContinue'; Compress-Archive -Path '${BUNDLE_DIR}' -DestinationPath '${ZIP_PATH}' -Force`,
    ],
    { stdio: 'inherit' }
  );
}

function folderStats(dir) {
  let files = 0;
  let bytes = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const sub = folderStats(full);
      files += sub.files;
      bytes += sub.bytes;
    } else {
      files++;
      bytes += fs.statSync(full).size;
    }
  }
  return { files, bytes };
}

const stats = folderStats(BUNDLE_DIR);
const zipSize = fs.existsSync(ZIP_PATH) ? fs.statSync(ZIP_PATH).size : 0;

console.log('\nPortable package created successfully!');
console.log(`  Folder: ${BUNDLE_DIR} (${stats.files} files, ${(stats.bytes / 1024).toFixed(1)} KB)`);
if (zipSize > 0) {
  console.log(`  Zip:    ${ZIP_PATH} (${(zipSize / 1024).toFixed(1)} KB)`);
}
