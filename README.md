# IGLOOcentralHUB — Hybrid Low-Latency Remote Esports Production System

**IGLOOcentralHUB** is a custom, low-latency remote esports production, observer capture, and broadcast graphics system built for **OBS Studio** and **vMix** on top of **NodeCG**.

> **Core Hybrid Law ("Brain" vs. "Eyes"):**
> * **The VPS ("The Brain"):** Runs NodeCG Replicant state synchronization, WebRTC SDP/ICE signaling (`/igloo-signaling`), vMix GT Two-Way Sync (`/igloo-vmix-sync`), and static HTML/CSS/JS dashboard & overlay serving. **Zero video bytes or server-side graphics rendering ever touch the VPS.**
> * **Direct Peer-to-Peer ("The Eyes"):** All video/audio streams travel directly P2P via **SRT-tuned Dual-Track WebRTC** (`12–20 Mbps` `1080p60` `maintain-resolution` direct to the Production PC's OBS Browser Sources + `650 Kbps` `360p30` preview track to the 2–5 person Operator Mesh Grid).

---

## Quick Start

```bash
npm install
npm run build
npm test

# Start the Standalone NodeCG-Compatible Host Server (default port 9090):
npm run standalone-dev
```

Once running, open:
1. **Remote Operator Hub Dashboard:**  
   `http://localhost:9090/bundles/igloo-central-hub/dashboard/operator-hub.html`
2. **Observer 1080p60 Capture & Dual-Track WebRTC Sender:**  
   `http://localhost:9090/bundles/igloo-central-hub/dashboard/observer-sender.html`
3. **Production PC OBS Browser Source Receiver (per Observer Slot):**  
   `http://localhost:9090/bundles/igloo-central-hub/graphics/obs-receiver.html?slot=obs-1&room=main-production&bufferMs=350`
4. **Master Client-Side Animated Broadcast Overlay (1920x1080 OBS/vMix Browser Source):**  
   `http://localhost:9090/bundles/igloo-central-hub/graphics/master-overlay.html`

---

## Running Inside a Full NodeCG v2 Instance

This repository is structured as a valid **NodeCG v2 Bundle** (`igloo-central-hub`):

```bash
cd /path/to/nodecg/bundles
git clone https://github.com/Pr1vat8/IGLOOcentralHUB.git igloo-central-hub
cd igloo-central-hub
npm install && npm run build
```

---

## Local Production PC: Two-Way vMix GT Sync Bridge

To keep local **vMix GT Titles** (HTTP XML API port `8088` & TCP API port `8099`) in two-way sync with the VPS NodeCG Replicants and HTML overlays:

```bash
IGLOO_VPS_WS_URL="wss://your-oracle-vps.example.com/igloo-vmix-sync" \
IGLOO_AUTH_TOKEN="your-secret-token" \
VMIX_HTTP_URL="http://127.0.0.1:8088" \
VMIX_TCP_HOST="127.0.0.1" \
VMIX_TCP_PORT="8099" \
npm run vmix-bridge
```

Edit field mappings in [`src/vmix-bridge/mapping.config.json`](./src/vmix-bridge/mapping.config.json).

---

## Modular Game Profiles Included

* **VALORANT / VALORANT Mobile** (`valorant`): Map veto, round counter, spike status, economy state, agent composition.
* **Call of Duty: Mobile** (`codm`): Hardpoint / Search & Destroy / Control scoreboards, hill status & timer, Control lives.
* **Mobile Legends: Bang Bang** (`mlbb`): 5v5 draft pick/ban bar, kills, gold in `k`, turrets, Turtle & Lord timers/states.
* **League of Legends: Wild Rift** (`wildrift`): Champion select bar, kills, gold, elemental drakes, Baron Nashor & Elder Dragon status.

See [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) for the complete system architecture and protocol diagrams.
