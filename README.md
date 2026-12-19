# MINEFLEET

A web panel for managing (Dashboard) & running a multiple Minecraft bots (1.21.4) from your PC, Vps or any remote macchine (Aws Ec2 was used to test).

## Features
- **Multi-IP Support:** Auto-detects host IPv4 addresses (skips loopback, Docker bridges, and Tailscale) with a configurable bots-per-IP limit (`0` = Unlimited).
- **Live Console & Broadcast:** Stream full chat and `[pm]` whispers per bot, send commands as one bot, or broadcast to all online bots at once. (still work in progress for perbot chat - still bug if 2 bots on same ip one bot chat are getting silent on server chat).
- **In-Game Automation:** Built-in `mineflayer-pathfinder` commands for trusted players (`!flyfollow`, `!walkfollow`, `!flyspeed`, `!flystop`, `!goto`, `!setrespawn`, `!drop`, `!status`, `!stop`).
- **Two-Tier TPA Whitelist:** Manage global and per-bot `/tpa` and `/tpahere` permissions live without restarting bots or service.
- **Others thigns down**
- **Dark & Light Mode:** Minimal black-and-white UI built for both desktop and mobile screens.
- **Secure by Default:** Login protection with brute-force lockout and encrypted local password storage.

---

## Quick Start

### Option A — Docker (Best for Linux VPS / single-IP PCs)
```bash
git clone https://github.com/Ajayrx/Minecraft-dashboard-for-multi-bots.git
cd Minecraft-dashboard-for-multi-bots
mkdir -p data && chmod 700 data
docker compose up -d --build

Option B — Direct Node.js (Best for Windows with multiple IPs)
Requires Node.js 22+.
```bash
git clone https://github.com/Ajayrx/Minecraft-dashboard-for-multi-bots.git
cd Minecraft-dashboard-for-multi-bots
npm install
npm start

- Bulk summary read if want to know more


## Features

- **Automatic IP Discovery & Multi-IP Load Balancing:** Scans active outbound host IPv4 network interfaces (`os.networkInterfaces()`, excluding loopback `127.x`, Docker internal bridges `172.17.x`, and VPN/Tailscale CGNAT `100.64.0.0/10`) and merges them with `BIND_IPS` from `.env` (falling back to `0.0.0.0`). Enforces configurable `MAX_BOTS_PER_IP` (default `10`, or `0` for Unlimited) with **Auto-Assign** (fewest active bots, skipping reserved IPs), manual IP selection, a live **IP Capacity Meter**, and a **Rescan IPs** button.
- **Single & Batch Bot Deployer:** Launch individual bots or batch-deploy `Prefix_01`..`Prefix_10` with one click, plus **Start All Saved**, **Stop Fleet**, and **Restart Fleet** controls.
- **Configurable Default & Custom Servers:** Set a global **Default Server** (`Host` & `Port`) in `.env` or live in the web UI (saved to `/data/settings.json`), or launch individual bots against any custom `Host:Port` simultaneously.
- **Live Bot Behavior & TPA Trust List:** Configure `MC_VERSION`, `BOT_SKIN`, `TPA_TRUST_LIST`, and `TPAHERE_TRUST_LIST` in `.env` or edit them live in the dashboard (`/data/settings.json`) with zero hardcoded player names in Git.
- **One-Click Saved Bots:** Launched bots save `{ username, serverHost, serverPort, bindIp }` to `/data/saved-bots.json` for fast re-launching. Plaintext passwords are **never** written to `/data/saved-bots.json`.
- **Live Terminal Log Viewer:** Real-time per-bot log streaming (SSE) with status tracking (`Online`, `Connecting`, `Stopped`, `Error`), Start / Stop / Restart / Delete controls, and an interactive chat/command bar.
- **Session Login & Brute-Force Protection:** Protected by a dark-themed login page and signed `HttpOnly`, `SameSite=Strict` session cookies with 5-minute lockout after 5 failed attempts. If `ADMIN_PASS` is left blank in `.env`, a strong random password is auto-generated on startup and printed once in the server logs.

---

## Option A — Docker (Recommended for single-IP home PCs and multi-IP Linux VPS)

By default, `docker-compose.yml` binds the dashboard safely to `127.0.0.1:${PORT:-3000}` with non-root (`USER node`) and dropped Linux capabilities, so it runs out-of-the-box on **Windows Docker Desktop**, **macOS**, **Linux**, or any single-IP VPS without exposing the panel to the public internet:

```bash
# 1. Clone the repository
git clone https://github.com/<your-username>/<your-repo>.git
cd <your-repo>

# 2. Create your environment file
cp .env.example .env
# Edit .env to set ADMIN_USER, ADMIN_PASS, SESSION_SECRET, DEFAULT_MC_HOST, MAX_BOTS_PER_IP, etc.

# 3. Create the persistent data directory (owned by UID 1000 for non-root USER node) and start
mkdir -p data && chmod 700 data
docker compose up -d --build
```

If you left `ADMIN_PASS` blank in `.env`, check the startup logs once to copy your generated password:

```bash
docker compose logs bot-manager
```

Open `http://localhost:3000` (or `http://<your-server-ip>:3000`) in your browser and sign in.

### Multi-IP Linux VPS / AWS EC2 Mode (`network_mode: host`)

If you are running on a **Linux VPS / EC2** with multiple secondary private/Elastic IPs:

1. Open `docker-compose.yml`, comment out `ports:`, and uncomment `network_mode: host` so the container can directly see and bind outbound sockets to all host network interfaces without Docker NAT.
2. Optionally list additional IPs in `BIND_IPS` in `.env` (or let the built-in interface scanner auto-detect them, and click **Rescan IPs** if you attach a new Elastic IP later).
3. Rebuild and restart: `docker compose up -d --build`.

### Updating Later

Because `.env` and `./data` (`/data`) are excluded from Git and mounted externally, you can pull code updates cleanly without losing saved bots or settings:

```bash
git pull
docker compose up -d --build
```

---

## Option B — Direct Node.js (Recommended for Windows PC / Windows EC2 with multiple Elastic IPs)

On **Windows PC** or **Windows EC2** hosts with multiple secondary private/Elastic IPs, Docker Desktop runs Linux containers inside a virtual network layer (`Hyper-V` / `WSL2`) and cannot use Linux `network_mode: host` to bind outbound sockets directly to Windows host Elastic IPs. Running Node.js directly on Windows binds natively to every host IPv4 interface:

Requires **Node.js 20+**.

```bash
cp .env.example .env
npm install
npm start
```

Open `http://localhost:3000` in your browser (`npm start` runs `node server.js`).

---

## Remote Phone Access via Tailscale (Recommended)

You do **not** need to open port `3000` publicly in your firewall or AWS Security Group to manage bots from your phone:

1. Install [Tailscale](https://tailscale.com/) on your server (EC2 / Linux / PC) and on your phone, signed into the same Tailscale account.
2. In `docker-compose.yml`, replace `"127.0.0.1:${PORT:-3000}:${PORT:-3000}"` with `"<your-tailscale-ip>:${PORT:-3000}:${PORT:-3000}"` (or set `HOST=<your-tailscale-ip>` in `.env` if running Node directly or using `network_mode: host`) so the server listens exclusively on localhost or your private Tailscale interface (`100.x.y.z`).
3. Find your server's Tailscale IP:
   ```bash
   tailscale ip -4
   ```
4. Keep port `3000` closed to the public internet in your firewall / AWS Security Group (allow only your Tailscale traffic or keep Tailscale running directly on the host).
5. On your phone's browser, open `http://<tailscale-ip>:3000` (for example `http://100.x.y.z:3000`) and sign in. The dashboard layout automatically adapts to mobile screens.

---

## Configuration (`.env`)

| Variable | Default | Description |
| :--- | :--- | :--- |
| `ADMIN_USER` | `admin` | Dashboard login username. |
| `ADMIN_PASS` | *(auto-generated)* | Dashboard login password. If blank, a random password is generated on startup and printed once in console logs. |
| `SESSION_SECRET` | *(auto-generated)* | Optional HMAC session signing key (>= 32 chars). If blank, generated randomly via `crypto.randomBytes(32)` per run. |
| `HOST` | `0.0.0.0` | Listen address (`0.0.0.0` enables localhost, LAN, and Tailscale `100.x.y.z` access). |
| `PORT` | `3000` | Port the web dashboard listens on. |
| `DEFAULT_MC_HOST` | *(blank)* | Initial default Minecraft server hostname/IP (e.g., `mc.example.com`). Editable in the UI. |
| `DEFAULT_MC_PORT` | *(blank)* | Initial default Minecraft server port (e.g., `25565`). Editable in the UI. |
| `MC_VERSION` | `1.21.4` | Default Minecraft protocol version (editable live in the UI). |
| `BIND_IPS` | *(auto-scan)* | Extra comma-separated IPs merged with auto-detected host IPv4 interfaces; falls back to `0.0.0.0` if none found. |
| `MAX_BOTS_PER_IP` | `10` | Maximum concurrent active bots allowed per IP (`0` = Unlimited; editable live in the UI via `/data/settings.json`). |
| `BOT_SKIN` | *(blank)* | Optional skin name for `/skin set <name>` after login; editable in the UI. |
| `TPA_TRUST_LIST` | *(blank)* | Comma-separated player usernames allowed to auto-accept `/tpa` (e.g., `Player1,Player2`); editable in the UI. |
| `TPAHERE_TRUST_LIST` | *(blank)* | Comma-separated player usernames allowed to auto-accept `/tpahere` (e.g., `Player1,Player2`); editable in the UI. |
| `BOT_PASS_<username>` | *(unset)* | Optional per-bot AuthMe password (e.g., `BOT_PASS_Bot_1=...`) for one-click restarts after container reboot. |

---

## Security Notes

- Never commit `.env` or `data/` to Git (both are ignored in `.gitignore` and `.dockerignore`).
- Set strong `ADMIN_USER` and `ADMIN_PASS` values in `.env` for persistent deployments, and prefer private access over Tailscale or an HTTPS reverse proxy (such as Caddy or Nginx).
