# 🔭 SkySieve AI — Autonomous 5-Agent Observatory for Public Sky Archives

[![Live Observatory](https://shields.io)](https://vercel.app)
[![License: MIT](https://shields.io)](LICENSE)
[![Program Target](https://shields.io)](https://macrogrants.com)

**SkySieve AI** is an autonomous multi-agent astronomical triage observatory built to continuously scan live public sky streams—**ZTF / ALeRCE (Caltech)** and **NASA JPL CNEOS Scout**—to isolate uncatalogued transients and time-critical Near-Earth Objects (NEOs) before their observation windows close.

> **Core Thesis:** Most newly submitted NEO tracklets and fast optical transients have an observational follow-up window of only **4 to 24 hours** before ephemeris uncertainty grows beyond standard telescope fields of view. SkySieve AI turns frontier LLM reasoning and automated cross-matching into a transparent, token-scalable discovery engine.

---

## 🧠 5-Agent Autonomous Swarm Architecture

Every candidate detected in `/api/scan` can be dispatched through a five-stage autonomous reasoning pipeline (`AgentSwarmPanel.tsx`):

1. **Scout Agent (`Ingestion & Photometry`)** — Queries live alerts from **ZTF / ALeRCE** and unconfirmed Minor Planet Center (MPC) tracklets from **NASA JPL CNEOS Scout**, normalizing sexagesimal coordinates (`HH:MM:SS`) into J2000 decimal degrees (`RA / Dec`).
2. **Cross-Matcher Agent (`Gaia DR3 · Pan-STARRS DR2 · SIMBAD · MPC`)** — Evaluates stationary stellar counterparts within a `3.0"` cone search radius to separate genuinely uncatalogued objects from known catalog sources.
3. **Orbit Linker & Urgency Agent (`Ephemeris Drift Predictor`)** — Estimates short-arc proper motion, plots `+12h` trajectory vectors on the celestial dome, and computes the remaining **Observation Window (in hours)**.
4. **Red-Team Skeptic Agent (`Adversarial Falsification`)** — Actively attempts to falsify each candidate against common false-positive modes (LEO/Starlink satellite glints, cosmic-ray streaks, PSF diffraction spikes, CCD crosstalk, and known AGN variability) to assign a **Skeptic Survival Score**.
5. **Reporter Agent (`IAU / MPC Dossier Synthesis`)** — Compiles a standardized **80-column Minor Planet Center (MPC) astrometry record** alongside a structured JSON evidence dossier and literature links.

---

## ✨ Key Capabilities

* **Interactive Aitoff All-Sky Celestial Projection (J2000):** Real-time 60fps `<canvas>` dome featuring the Galactic plane, Ecliptic curve, major constellations (*Orion, Ursa Major, Crux, Scorpius, Cygnus*), drag-to-rotate RA controls, scroll/button zoom (`1.0x–3.2x`), and `+12h` orbital motion vectors.
* **Multi-Spectrum FITS Cutouts (`CDS Hips2FITS`):** Instant sky cutouts centered on candidate coordinates (`0.18°` FOV) across **Optical (DSS2)**, **Infrared (2MASS)**, and **Ultraviolet (GALEX GR6/7)**.
* **Photometric Epoch Light Curves:** Automated epoch brightness visualization highlighting peak flare/detection events.
* **One-Click Scientific Export & External Tools:**
  * Copy or download **IAU MPC 80-column astrometry (`.txt`)**
  * Export complete **JSON Evidence Dossiers**
  * Direct coordinate deep-links to **ALeRCE / JPL Scout**, **Stellarium Web**, and **arXiv (`astro-ph`)**
* **Optional Web Audio Cosmic Sonar:** Real-time audio telemetry modulated by candidate anomaly scores.

---

## 📈 Compute & Token Scaling Law — `f(dollars) → Archival Discoveries`

SkySieve AI is engineered around a predictable compute-to-discovery scaling curve (~7,140 sky epochs triaged per `$1` of frontier model tokens and serverless workers):

| Grant Tier | Epochs / Tracklets Triaged | Estimated High-Confidence Survivors | Operational Scope |
| :--- | :--- | :--- | :--- |
| **$500** | ~3,570,000 objects | ~64,000 candidates | Continuous ZTF + NASA JPL Scout polling & basic triage |
| **$1,500** | ~10,710,000 objects | ~192,000 candidates | Full 5-agent swarm + Gaia/Pan-STARRS cross-match + Red-Team Skeptic |
| **$5,000** | ~35,700,000 objects | ~642,000 candidates | 24/7 autonomous overnight runs + automated MPC-80 submission pipeline |
| **$25,000** | ~178,500,000 objects | ~3,210,000 candidates | Historical archival re-mining (DECam / TESS / ZTF DR) for slow-moving TNOs & dwarf planet candidates |

---

## 🛠️ Tech Stack & Local Setup

* **Frontend:** React 18, TypeScript, Vite, Lucide Icons, HTML5 Canvas & Web Audio API
* **Backend:** Vercel Serverless Functions (`/api/scan`) querying live public astronomy APIs
* **Deployment:** https://skysieve-ai-five.vercel.app/

### Run Locally

```bash
git clone https://github.com/BondJamesOO7/skysieve-ai.git
cd skysieve-ai
npm install
npm run dev
```

---

## 📬 Contact & Grant Submission

Built by **BondJamesOO7** for the **Claudestronomy / Macrogrants** initiative.
* **Live Demo:** https://skysieve-ai-five.vercel.app/
* **Repository:** https://github.com/BondJamesOO7/skysieve-ai/
