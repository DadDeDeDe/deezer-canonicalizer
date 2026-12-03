# Deezer Canonicalizer

A local-first web app that scans your Deezer playlists, detects songs linked to compilations, remasters, deluxe editions, or pre-release singles, lets you visually compare and pick album covers, and exports exact Deezer track URLs for Soundiiz or TuneMyMusic.

## Quick Start

Requires **Node.js 24+** (uses built-in `node:sqlite`, zero database setup).

```bash
# 1. Install & build the web UI (first time only)
npm --prefix client install
npm run build

# 2. Start the local app
npm start
```

Open **http://localhost:3456** in your browser.

## How It Works
1. **Paste a public Deezer playlist URL** (desktop or mobile share link) in the sidebar.
2. **Deezer Public API + MusicBrainz** gather all available Deezer releases for each track and cross-check true historical release dates & types (cached permanently in `data/cache.db`).
3. **Optional AI Resolver:** Click the gear icon (top-left) to add a **Google Gemini**, **OpenAI**, or **Anthropic** API key for batched AI resolution on ambiguous tracks.
4. **Visual Cover Art Review:**
   - **Auto-Swaps:** Obvious compilations (*Greatest Hits*, *Punk-O-Rama*, etc.) are pre-swapped to the original studio album.
   - **Needs Your Call:** Remasters, deluxe editions, singles, and soundtracks let you click **Covers** to compare high-res album art side-by-side.
5. **Export to Deezer:** Click **Export**, copy the exact Deezer track URLs (automatically chunked into 200-track blocks for Soundiiz's free tier, or all at once), and import via **Soundiiz → Import Playlist → From Plain Text**.
