# 🔭 SkySieve AI — Verifiable Astronomical Triage Observatory

**Live Observatory:** https://skysieve-ai-five.vercel.app/

**SkySieve AI** triages live candidates already published by **NASA JPL CNEOS Scout** and **ZTF / ALeRCE**, runs deterministic cross-matching and visibility calculations, and uses an LLM strictly to explain triggered Skeptic rules and draft a concise Reporter dossier from collected evidence.

## 5-Stage Pipeline Architecture

| Stage | What the code actually does | Uses LLM? | Verification Links |
| :--- | :--- | :--- | :--- |
| **1. Scout** | Polls JPL Scout (Mode S + Mode E ephemeris) and ALeRCE v1 (`/objects` + `/detections`), separating Scout `H` and `V` magnitudes and plotting only real detections. | No | Scout API, Scout Web, ALeRCE Web, ALeRCE Detections/Probabilities |
| **2. Cross-Match** | Runs real 3.0″ cone searches against **SIMBAD TAP** and **ESA Gaia DR3 TAP** with caching, rate-limit handling, and explicit `"not run"` reporting if skipped/failed. | No | Direct SIMBAD web & TAP JSON URLs; Gaia DR3 TAP query URL |
| **3. Orbit Linker** | Uses `astronomy-engine` to compute `+12h` RA/Dec from real directional motion (`dRA`, `dDec`), plus local target altitude, Sun twilight, Moon phase/separation, and 24h dark observability for the observer's coordinates. | No | Step-by-step calculation notes in UI |
| **4. Skeptic** | Evaluates deterministic rules: detection count, ALeRCE Real/Bogus (`rb`/`drb`), astrometric RMS/arc or scatter, and SIMBAD/Gaia coincidence. | **Explainer only** (from rule JSON) | Per-rule verification URLs |
| **5. Reporter** | Drafts a short dossier strictly from structured evidence collected by Stages 1–4. | **Writer only** (from evidence JSON) | Real prompt/completion token counts & cost logged |

## Status and Limitations

- Prioritizes candidates already published by **NASA JPL Scout** and **ZTF / ALeRCE**.
- **Does not confirm discoveries** and **cannot submit observations to the Minor Planet Center (MPC)**.
- Does **not** run Pan-STARRS TAP queries, MPC checker, or LEO satellite orbital propagation.
- Compute & Token Scaling estimates are labeled **Projection (not measured)** unless backed by actual logged LLM calls in the current session.

## Follow-up list and daily log

`/api/scan?mode=ztf&format=csv` lists the ZTF alerts of the current sweep with the answer of SIMBAD, Gaia and SkyBoT for each. `follow_up` is `yes` only when all three were queried and returned no match; `pending` means nothing matched but some catalog did not answer. `not_run` or an error means the catalog was not consulted. A GitHub Actions job saves it once a day in `observations/`. **No match is not a discovery**: each object still needs independent follow-up.

## License

[MIT](LICENSE)
