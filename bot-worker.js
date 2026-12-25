"use strict";

// PATCH PRISMARINE-CHAT BEFORE MINEFLAYER LOADS IT
// prismarine-chat returns a new ChatMessage class on each loader(registry) call,
// so wrapping the cached module export ensures mineflayer's bot.registry instance
// also gets the safe ChatMessage.fromNetwork wrapper.
const prismarineChatPath = require.resolve("prismarine-chat");
const rawPrismarineChat = require(prismarineChatPath);
if (!rawPrismarineChat.__safeFromNetworkPatched) {
    const wrappedPrismarineChat = function (registryOrVersion) {
        const ChatMessage = rawPrismarineChat(registryOrVersion);
        if (
            ChatMessage &&
            typeof ChatMessage.fromNetwork === "function" &&
            !ChatMessage.__safeFromNetworkPatched
        ) {
            const origFromNetwork = ChatMessage.fromNetwork.bind(ChatMessage);
            ChatMessage.fromNetwork = function (type, params) {
                try {
                    return origFromNetwork(type, params);
                } catch (err) {
                    if (
                        err &&
                        typeof err.message === "string" &&
                        err.message.includes("unknown chat format code")
                    ) {
                        return new ChatMessage("");
                    }
                    throw err;
                }
            };
            ChatMessage.__safeFromNetworkPatched = true;
        }
        return ChatMessage;
    };
    Object.assign(wrappedPrismarineChat, rawPrismarineChat);
    wrappedPrismarineChat.__safeFromNetworkPatched = true;
    require.cache[prismarineChatPath].exports = wrappedPrismarineChat;
}
require("prismarine-chat")("1.21.4");

const mineflayer = require("mineflayer");
const { pathfinder, Movements, goals } = require("mineflayer-pathfinder");
const { processNbtMessage } = require("prismarine-chat");
const prismarineRegistry = require("prismarine-registry");
const fs = require("fs");
const path = require("path");
const net = require("net");
const dns = require("dns");

// CONSOLE FILTER
const originalConsoleLog = console.log;
const originalConsoleInfo = console.info;
const originalConsoleWarn = console.warn;

function isChunkSpam(args) {
    const text = args
        .map((arg) => {
            try {
                return typeof arg === "string" ? arg : JSON.stringify(arg);
            } catch {
                return String(arg);
            }
        })
        .join(" ")
        .toLowerCase();

    return (
        /read\s+\d+\s+chunks?/i.test(text) ||
        /loaded\s+\d+\s+chunks?/i.test(text) ||
        /loading\s+\d+\s+chunks?/i.test(text) ||
        /received\s+\d+\s+chunks?/i.test(text) ||
        /chunks?\s+loaded/i.test(text)
    );
}

console.log = (...args) => {
    if (!isChunkSpam(args)) originalConsoleLog(...args);
};
console.info = (...args) => {
    if (!isChunkSpam(args)) originalConsoleInfo(...args);
};
console.warn = (...args) => {
    if (!isChunkSpam(args)) originalConsoleWarn(...args);
};

// UNCAUGHT EXCEPTION GUARD (ignore unsupported 1.21.4 chat format packets & stray ECONNRESET)
process.on("uncaughtException", (err) => {
    const code = err && typeof err.code === "string" ? err.code : "";
    const msg = err && typeof err.message === "string" ? err.message : String(err || "");
    if (msg.includes("unknown chat format code")) {
        console.warn(`[BOT] Ignored unsupported chat packet: ${msg}`);
        return;
    }
    if (code === "ECONNRESET" || msg.toUpperCase().includes("ECONNRESET")) {
        const name = (process.env.BOT_USERNAME || "bot").trim() || "bot";
        console.warn(`[BOT] ${name} connection reset by server (ECONNRESET)`);
        return;
    }
    console.error("[BOT] Uncaught exception:", err && err.stack ? err.stack : err);
    process.exit(1);
});

// HELPERS
function parseTrustList(envValue, fallback) {
    if (!envValue || !envValue.trim()) return fallback;
    const seen = new Set();
    const out = [];
    for (const part of envValue.split(",")) {
        const name = part.trim();
        if (!name || !/^[A-Za-z0-9_]{3,16}$/.test(name)) continue;
        const lower = name.toLowerCase();
        if (!seen.has(lower)) {
            seen.add(lower);
            out.push(name);
        }
    }
    return out;
}

function sanitizeTrustArray(list) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const out = [];
    for (const entry of list) {
        if (typeof entry !== "string") continue;
        const name = entry.trim();
        if (!/^[A-Za-z0-9_]{3,16}$/.test(name)) continue;
        const lower = name.toLowerCase();
        if (!seen.has(lower)) {
            seen.add(lower);
            out.push(name);
        }
    }
    return out;
}

function resolveDataDir() {
    const preferred = process.env.DATA_DIR || (fs.existsSync("/data") ? "/data" : __dirname);
    try {
        fs.mkdirSync(preferred, { recursive: true });
        return preferred;
    } catch {
        return __dirname;
    }
}

// SERVER & NETWORK CONFIGURATION FROM ENV
const MC_HOST = (process.env.MC_HOST || "").trim();
const MC_PORT = Number(process.env.MC_PORT);
const MC_VERSION = (process.env.MC_VERSION || "1.21.4").trim();

const BOT_USERNAME = (process.env.BOT_USERNAME || "").trim();
const BOT_PASSWORD = process.env.BOT_PASSWORD || "";
const RAW_BOT_AUTH = (process.env.BOT_AUTH || "offline").trim().toLowerCase();
const BOT_AUTH = RAW_BOT_AUTH === "microsoft" ? "microsoft" : "offline";
const rawBindIp = (process.env.BIND_IP || "").trim();
const BIND_IP = rawBindIp && rawBindIp !== "0.0.0.0" ? rawBindIp : "";
const DISPLAY_IP = BIND_IP || "0.0.0.0";

const BOT_SKIN = (process.env.BOT_SKIN || "").trim();
const TPA_TRUST_LIST = parseTrustList(process.env.TPA_TRUST_LIST, []);
const TPAHERE_TRUST_LIST = parseTrustList(process.env.TPAHERE_TRUST_LIST, []);
const DATA_DIR = resolveDataDir();
const MSA_CACHE_DIR = path.join(DATA_DIR, "msa-cache");
const DEATH_LOG_PATH = path.join(DATA_DIR, "death_log.txt");

if (!BOT_USERNAME) {
    console.error("[BOT] Missing required environment variable: BOT_USERNAME");
    process.exit(1);
}

if (!MC_HOST) {
    console.error("[BOT] Missing required environment variable: MC_HOST");
    process.exit(1);
}

if (!Number.isInteger(MC_PORT) || MC_PORT < 1 || MC_PORT > 65535) {
    console.error("[BOT] Missing or invalid environment variable: MC_PORT");
    process.exit(1);
}

// CONNECTION SETTINGS
const RECONNECT_DELAY_MS = 15000;
const RATE_LIMIT_DELAY_MS = 15000;
const CONNECTION_ALLOWED_REJOIN_DELAY_MS = 10000;
const CONNECTION_FAILED_BACKOFF_MS = [60000, 90000, 120000];
const CONNECTION_ATTEMPT_TIMEOUT_MS = 30000;
const ADJACENT_OFFSETS = [
    [0, 0, -1],
    [1, 0, 0],
    [-1, 0, 0],
    [0, 0, 1],
];

const config = {
    username: BOT_USERNAME,
    password: BOT_PASSWORD,
    localAddress: BIND_IP || null,
    tpatrustList: TPA_TRUST_LIST,
    tpaheretrustList: TPAHERE_TRUST_LIST,
    tpaSet: new Set(TPA_TRUST_LIST.map((n) => n.toLowerCase())),
    tpahereSet: new Set(TPAHERE_TRUST_LIST.map((n) => n.toLowerCase())),
};

const state = {
    bot: null,
    isConnecting: false,
    connected: false,
    shuttingDown: false,

    reconnectTimer: null,
    connectionTimer: null,
    connectionAttemptId: 0,

    deathPending: false,
    skinSet: false,
    authSent: false,
    authenticating: false,
    authTimer: null,

    connectionAllowed: false,
    expectedDisconnect: false,
    connectionFailedAttempts: 0,

    acceptedTpaRequests: new Map(),
    pingTimer: null,

    flyFollowTimer: null,
    flyFollowTarget: null,
    flyFollowWalkFallback: false,
    walkFollowTarget: null,
    flySpeed: 1.5,
    autoFlySpeed: true,

    jobQueue: [],
    activeJob: null,
    isRunningJobs: false,
    lastResult: "none",
    lastCmdKey: "",
    lastCmdTime: 0,
    publicChatDebugUntil: 0,
};

// IPC STATUS & METRICS REPORTING TO MANAGER
function sendStatus(status, detail = null) {
    if (typeof process.send === "function") {
        try {
            process.send({
                type: "status",
                username: config.username,
                status,
                detail,
                timestamp: new Date().toISOString(),
            });
        } catch {
            // Ignore closed IPC channel during shutdown
        }
    }
}

function sendMetrics(botInstance) {
    if (typeof process.send !== "function" || !botInstance) return;
    const ping = botInstance.player && Number.isFinite(botInstance.player.ping)
        ? Math.max(0, Math.round(botInstance.player.ping))
        : null;
    try {
        process.send({
            type: "metrics",
            username: config.username,
            ping,
        });
    } catch {}
}

function clearPingTimer() {
    if (state.pingTimer) {
        clearInterval(state.pingTimer);
        state.pingTimer = null;
    }
}

// TRUST CHECK
function isTrusted(username, trustSource) {
    const lower = String(username || "").toLowerCase();
    if (!lower) return false;
    if (trustSource instanceof Set) {
        return trustSource.has(lower);
    }
    if (!Array.isArray(trustSource)) return false;
    return trustSource.some(
        (name) => typeof name === "string" && name.toLowerCase() === lower
    );
}

// SOCKET ERROR CHECK
function isExpectedSocketError(error) {
    if (!error) return false;

    const text = String(error.message || error).toLowerCase();
    const socketClosed =
        text.includes("socketclosed") ||
        text.includes("socket closed") ||
        text.includes("socket is closed") ||
        text.includes("closed socket") ||
        text.includes("econnreset") ||
        text.includes("epipe");

    if (!socketClosed) return false;

    return Boolean(state.expectedDisconnect || state.connectionAllowed || state.shuttingDown);
}

// CONNECTION TIMER HELPERS
function clearConnectionTimer() {
    if (state.connectionTimer) {
        clearTimeout(state.connectionTimer);
        state.connectionTimer = null;
    }
}

function armConnectionTimer(attemptId, timeoutMs = CONNECTION_ATTEMPT_TIMEOUT_MS) {
    clearConnectionTimer();
    state.connectionTimer = setTimeout(() => {
        if (
            state.shuttingDown ||
            state.connectionAttemptId !== attemptId ||
            state.connected
        ) {
            return;
        }

        console.log(`[QUEUE] ${config.username} connection attempt timed out.`);
        state.isConnecting = false;
        state.authenticating = false;
        state.expectedDisconnect = true;

        if (state.bot) {
            try {
                state.bot.end("timeout");
            } catch {}
            state.bot = null;
        }

        sendStatus("Error", "Connection attempt timed out");
        scheduleReconnect(RECONNECT_DELAY_MS);
    }, timeoutMs);
}

function clearAuthTimer() {
    if (state.authTimer) {
        clearTimeout(state.authTimer);
        state.authTimer = null;
    }
}

// CREATE BOT (SRV-aware + async TCP connect handshake + optional localAddress binding)
function connectBot() {
    if (state.shuttingDown || state.isConnecting || state.connected) {
        return;
    }

    state.isConnecting = true;
    state.connected = false;
    state.skinSet = false;
    state.authSent = false;
    state.authenticating = false;
    clearAuthTimer();
    state.connectionAllowed = false;
    state.expectedDisconnect = false;
    state.connectionAttemptId += 1;
    const attemptId = state.connectionAttemptId;

    sendStatus("Connecting");
    console.log(
        `[BOT] Connecting ${config.username} -> ${MC_HOST}:${MC_PORT} (MC ${MC_VERSION}, auth=${BOT_AUTH}) via ${DISPLAY_IP}...`
    );

    armConnectionTimer(attemptId, CONNECTION_ATTEMPT_TIMEOUT_MS);

    let botInstance;

    try {
        const botOptions = {
            host: MC_HOST,
            port: MC_PORT,
            username: config.username,
            version: MC_VERSION,
            auth: BOT_AUTH,
            checkTimeoutInterval: 60000,
            keepAlive: true,
            connect: (client) => {
                dns.resolveSrv(`_minecraft._tcp.${MC_HOST}`, (err, records) => {
                    const targetHost =
                        !err && records && records.length > 0 ? records[0].name : MC_HOST;
                    const targetPort =
                        !err && records && records.length > 0 ? records[0].port : MC_PORT;

                    const socketOptions = {
                        host: targetHost,
                        port: targetPort,
                    };

                    if (BIND_IP && BIND_IP !== "0.0.0.0") {
                        socketOptions.localAddress = BIND_IP;
                    }

                    const socket = net.connect(socketOptions);

                    socket.once("connect", () => {
                        client.setSocket(socket);
                        client.emit("connect");
                    });

                    socket.on("error", (socketErr) => {
                        client.emit("error", socketErr);
                    });
                });
            },
        };

        if (BOT_AUTH === "microsoft") {
            fs.mkdirSync(MSA_CACHE_DIR, { recursive: true, mode: 0o700 });
            try {
                fs.chmodSync(MSA_CACHE_DIR, 0o700);
            } catch {}
            botOptions.profilesFolder = MSA_CACHE_DIR;
            botOptions.onMsaCode = (data) => {
                const uri = data?.verification_uri || "https://www.microsoft.com/link";
                const code = data?.user_code || "";
                console.log(`[AUTH-MSA] Open ${uri} and enter code: ${code}`);
            };
        }

        botInstance = mineflayer.createBot(botOptions);
        botInstance.loadPlugin(pathfinder);
    } catch (error) {
        state.isConnecting = false;
        clearConnectionTimer();
        console.error(`[BOT] ${config.username} create error: ${error.message}`);
        sendStatus("Error", error.message);
        scheduleReconnect(RECONNECT_DELAY_MS);
        return;
    }

    state.bot = botInstance;
    setupBotEvents(botInstance, attemptId);
}

// RAW JSON CHAT TEXT PARSER
let mcLang = {};
try {
    mcLang = prismarineRegistry(MC_VERSION)?.language || {};
} catch {
    mcLang = {};
}

function formatTranslation(template, withArgs = []) {
    let i = 0;
    return String(template).replace(/%(?:(\d+)\$)?(s|%)/g, (match, indexStr) => {
        if (match === "%%") return "%";
        const idx = indexStr ? parseInt(indexStr, 10) - 1 : i++;
        return withArgs[idx] !== undefined ? withArgs[idx] : "";
    });
}

function extractFullChatText(node) {
    function appendChunk(acc, chunk) {
        if (!chunk) return acc;
        if (!acc) return chunk;
        if (!/[\s\[(<{]$/.test(acc) && !/^[\s\])}>,.;:?']/.test(chunk)) {
            return `${acc} ${chunk}`;
        }
        return acc + chunk;
    }

    function traverse(part) {
        if (part === null || part === undefined) return "";
        if (typeof part === "string" || typeof part === "number") return String(part);
        if (typeof part !== "object") return String(part);
        const src = part.json && typeof part.json === "object" ? part.json : part;
        let out = "";

        if (typeof src.text === "string" || typeof src.text === "number") {
            out = String(src.text);
        } else if (typeof src[""] === "string" || typeof src[""] === "number") {
            out = String(src[""]);
        } else if (typeof src.translate === "string") {
            const withArgs = Array.isArray(src.with) ? src.with.map(traverse) : [];
            let format = Object.hasOwn(mcLang, src.translate) ? mcLang[src.translate] : null;
            if (format === null && typeof src.fallback === "string") {
                format = src.fallback;
            }
            if (format === null) {
                format = src.translate;
            }
            if (format === src.translate && !/%(?:\d+\$)?s/.test(format) && withArgs.length > 0) {
                out = [format, ...withArgs.filter(Boolean)].join(" ");
            } else {
                out = formatTranslation(format, withArgs);
            }
        } else if (typeof src.selector === "string") {
            out = src.selector;
        } else if (typeof src.keybind === "string") {
            out = src.keybind;
        } else if (src.score && typeof src.score === "object" && src.score.name && src.score.objective) {
            out = `<score:${src.score.name}:${src.score.objective}>`;
        }

        if (Array.isArray(src.extra)) {
            for (const child of src.extra) {
                out = appendChunk(out, traverse(child));
            }
        }
        if (typeof src.translate !== "string" && Array.isArray(src.with)) {
            for (const child of src.with) {
                out = appendChunk(out, traverse(child));
            }
        }
        return out;
    }

    let extracted = traverse(node);
    if (!extracted && node && typeof node.toString === "function") {
        extracted = node.toString();
    }

    return String(extracted || "")
        .replace(/§[0-9a-fk-or]/gi, "")
        .replace(/\\n/g, " ")
        .replace(/\r?\n/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

function extractTpaMetadata(node) {
    const clickCommands = [];
    const translateKeys = [];
    const hoverTexts = [];
    const candidateNames = [];

    function scan(part) {
        if (!part || typeof part !== "object") return;
        const src = part.json && typeof part.json === "object" ? part.json : part;

        if (typeof src.translate === "string" && src.translate.trim()) {
            translateKeys.push(src.translate.trim());
        }

        const click = src.clickEvent || src.click_event;
        if (click && typeof click === "object" && typeof click.value === "string") {
            if (!click.action || click.action === "run_command" || click.action === "suggest_command") {
                clickCommands.push(click.value.trim());
            }
        }

        const hover = src.hoverEvent || src.hover_event;
        if (hover && typeof hover === "object") {
            const payload = hover.contents !== undefined ? hover.contents : hover.value;
            if (payload !== undefined) {
                const hText = extractFullChatText(payload);
                if (hText) hoverTexts.push(hText);
            }
        }

        if (Array.isArray(src.with)) {
            for (const child of src.with) {
                const argText = extractFullChatText(child);
                if (/^[A-Za-z0-9_]{3,16}$/.test(argText)) {
                    candidateNames.push(argText);
                }
                scan(child);
            }
        }
        if (Array.isArray(src.extra)) {
            for (const child of src.extra) {
                scan(child);
            }
        }
    }

    scan(node);
    return {
        clickCommands,
        translateKeys,
        hoverText: hoverTexts.join(" "),
        candidateNames,
    };
}

// CHAT LOGGER + AUTHME + SKIN (runs directly inside the [CHAT:system] listener before spawn)
function setupChatAndAuthHandling(botInstance, attemptId) {
    state.authSent = false;
    state.authenticating = false;
    clearAuthTimer();

    function setSkinOnce() {
        if (!BOT_SKIN || state.skinSet) return;
        state.skinSet = true;

        setTimeout(() => {
            if (state.shuttingDown || !state.bot || state.bot !== botInstance) {
                return;
            }

            try {
                botInstance.chat(`/skin set ${BOT_SKIN}`);
            } catch (error) {
                state.skinSet = false;
                if (!isExpectedSocketError(error)) {
                    console.error(`[SKIN] ${config.username}: ${error.message}`);
                }
            }
        }, 2500);
    }

    botInstance.on("message", (jsonMsg, position) => {
        const text = extractFullChatText(jsonMsg);
        if (!text) return;
        console.log(`[CHAT:${position}] ${text}`);

        // DEATH MESSAGE
        if (
            state.deathPending &&
            text.toLowerCase().includes(config.username.toLowerCase())
        ) {
            logDeath(config.username, text.trim());
            state.deathPending = false;
        }

        // REGISTER & LOGIN (offline/cracked AuthMe only; fires right next to [CHAT:system] even before spawn)
        if (BOT_AUTH === "microsoft") return;
        if (state.shuttingDown || state.bot !== botInstance) return;
        if (position === "chat") return;

        const cleanMsg = text.replace(/§[0-9a-fk-or]/gi, "").replace(/\s+/g, " ").trim();
        const authPassword = config.password || process.env.BOT_PASSWORD || "";
        console.log(
            "[AUTH-DEBUG] Checking msg:",
            cleanMsg,
            "| authSent:",
            state.authSent,
            "| hasPassword:",
            Boolean(authPassword)
        );

        const lowerMsg = cleanMsg.toLowerCase();
        const isRegisterPrompt =
            lowerMsg.includes("/register") ||
            lowerMsg.includes("create your account") ||
            lowerMsg.includes("please register");
        const isLoginPrompt =
            !isRegisterPrompt &&
            (lowerMsg.includes("/login") ||
                lowerMsg.includes("please login") ||
                lowerMsg.includes("please log in"));

        if (!isRegisterPrompt && !isLoginPrompt) return;

        // Extend [QUEUE] timeout and mark authenticating so the worker isn't killed mid-auth before spawn
        if (!state.connected && state.connectionAttemptId === attemptId && !state.authenticating) {
            state.authenticating = true;
            console.log(`[QUEUE] ${config.username} auth prompt received; extending connection timeout to 60s.`);
            armConnectionTimer(attemptId, 60000);
            sendStatus("Connecting", "Authenticating...");
        }

        if (state.authSent) return;

        if (!authPassword) {
            state.authSent = true;
            console.warn(
                `[AUTH] Warning: BOT_PASSWORD is empty or undefined for ${config.username}; cannot send ${isRegisterPrompt ? "/register" : "/login"}.`
            );
            return;
        }

        state.authSent = true;
        clearAuthTimer();
        state.authTimer = setTimeout(() => {
            state.authTimer = null;
            if (state.shuttingDown || state.bot !== botInstance) {
                return;
            }

            try {
                if (isRegisterPrompt) {
                    console.log(`[AUTH] Sending /register for ${config.username}...`);
                    botInstance.chat(`/register ${authPassword} ${authPassword}`);
                    setSkinOnce();
                } else {
                    console.log(`[AUTH] Sending /login for ${config.username}...`);
                    botInstance.chat(`/login ${authPassword}`);
                    setSkinOnce();
                }
            } catch (error) {
                state.authSent = false;
                if (!isExpectedSocketError(error)) {
                    console.error(
                        `[AUTH] ${config.username} ${isRegisterPrompt ? "register" : "login"} error: ${error.message}`
                    );
                }
            }
        }, 500);
    });
}

// DEATH LOG
function logDeath(username, reason) {
    const timestamp = new Date().toISOString();
    const output = `[${timestamp}] ${username} DEATH: ${reason}`;

    console.log(output);

    try {
        fs.appendFileSync(DEATH_LOG_PATH, output + "\n", "utf8");
    } catch (error) {
        console.error(`[BOT] Failed to write death log: ${error.message}`);
    }
}

// MOVEMENT, FOLLOW & JOB QUEUE HELPERS
function isPassable(bot, pos) {
    if (!bot || !pos) return false;
    const block = bot.blockAt(pos);
    return Boolean(block && block.boundingBox === "empty");
}

function isSpaceClear(bot, pos) {
    if (!bot || !pos) return false;
    return isPassable(bot, pos) && isPassable(bot, pos.offset(0, 1, 0));
}

function getCloseSideTarget(bot, targetPos) {
    const base = targetPos.floored();
    let best = null;
    let bestDist = Infinity;

    for (const [dx, dy, dz] of ADJACENT_OFFSETS) {
        const candidate = base.offset(dx, dy, dz);
        if (!isSpaceClear(bot, candidate)) continue;
        const center = candidate.offset(0.5, 0, 0.5);
        const dist = bot.entity.position.distanceTo(center);
        if (dist < bestDist) {
            bestDist = dist;
            best = center;
        }
    }

    if (best) return best;

    const above1 = base.offset(0, 1, 0);
    if (isSpaceClear(bot, above1)) return above1.offset(0.5, 0, 0.5);

    const above2 = base.offset(0, 2, 0);
    if (isSpaceClear(bot, above2)) return above2.offset(0.5, 0, 0.5);

    return targetPos.offset(0, 1, 0);
}

function findPlayerEntity(bot, targetUsername) {
    if (!bot || !bot.players || !targetUsername) return null;
    const lower = targetUsername.toLowerCase();
    for (const name of Object.keys(bot.players)) {
        if (name.toLowerCase() === lower) {
            const p = bot.players[name];
            if (p && p.entity) {
                return { username: name, entity: p.entity };
            }
        }
    }
    return null;
}

function replyToPlayer(bot, targetPlayer, text) {
    const clean = String(text || "").replace(/[\x00-\x1F\x7F]/g, " ").trim().slice(0, 220);
    if (!clean) return;
    console.log(`[TASK:${config.username}] ${clean}`);

    if (
        !targetPlayer ||
        !/^[A-Za-z0-9_]{1,16}$/.test(targetPlayer) ||
        !bot ||
        !state.connected ||
        state.shuttingDown ||
        state.bot !== bot
    ) {
        return;
    }

    try {
        bot.chat(`/msg ${targetPlayer} ${clean}`);
    } catch (error) {
        if (!isExpectedSocketError(error)) {
            console.error(`[TASK:${config.username}] Reply error: ${error.message}`);
        }
    }
}

function stopFlyFollow(bot) {
    if (state.flyFollowTimer) {
        clearInterval(state.flyFollowTimer);
        state.flyFollowTimer = null;
    }
    state.flyFollowTarget = null;
    state.flyFollowWalkFallback = false;
    state.walkFollowTarget = null;
    try {
        if (bot && bot.pathfinder) {
            bot.pathfinder.setGoal(null);
        }
    } catch {}
}

function stopAllTasks(bot) {
    stopFlyFollow(bot);
    state.jobQueue.length = 0;

    if (state.activeJob && state.activeJob.controller) {
        try {
            state.activeJob.controller.abort();
        } catch {}
    }
    state.activeJob = null;
    state.isRunningJobs = false;

    if (!bot) return;
    try {
        if (bot.pathfinder) bot.pathfinder.setGoal(null);
    } catch {}
    try {
        bot.stopDigging();
    } catch {}
    try {
        if (bot.creative) bot.creative.stopFlying();
    } catch {}
}

function startFlyFollow(bot, targetUsername) {
    const found = findPlayerEntity(bot, targetUsername);
    if (!found) {
        return { error: `Player "${targetUsername}" is not visible in range.` };
    }

    stopAllTasks(bot);
    state.flyFollowTarget = found.username;
    state.flyFollowWalkFallback = false;

    try {
        if (bot.creative) bot.creative.startFlying();
    } catch {}

    let lastPlayerPos = found.entity.position.clone();
    let lastBotPos = bot.entity.position.clone();
    let stuckTicks = 0;

    state.flyFollowTimer = setInterval(() => {
        if (state.shuttingDown || !state.connected || state.bot !== bot || !state.flyFollowTarget) {
            stopFlyFollow(bot);
            return;
        }

        const currentFound = findPlayerEntity(bot, state.flyFollowTarget);
        if (!currentFound || !currentFound.entity) {
            return;
        }

        const targetEntity = currentFound.entity;

        if (state.flyFollowWalkFallback) {
            const directDist = bot.entity.position.distanceTo(targetEntity.position);
            if (directDist <= 2.5) {
                state.flyFollowWalkFallback = false;
                stuckTicks = 0;
                try {
                    bot.pathfinder.setGoal(null);
                    if (bot.creative) bot.creative.startFlying();
                } catch {}
            }
            return;
        }

        const goalPos = getCloseSideTarget(bot, targetEntity.position);
        const dist = bot.entity.position.distanceTo(goalPos);

        let stepSpeed = state.flySpeed;
        if (state.autoFlySpeed) {
            const playerStep = lastPlayerPos ? targetEntity.position.distanceTo(lastPlayerPos) : 0;
            const catchUp = dist > 4 ? Math.min(3, (dist - 4) * 0.15) : 0;
            stepSpeed = Math.max(0.5, Math.min(20, playerStep * 1.15 + catchUp + 0.5));
        }
        lastPlayerPos = targetEntity.position.clone();

        if (dist <= 1.2) {
            stuckTicks = 0;
            lastBotPos = bot.entity.position.clone();
            try {
                if (bot.entity.velocity) bot.entity.velocity.set(0, 0, 0);
            } catch {}
            return;
        }

        const moveDist = Math.min(dist, stepSpeed);
        const delta = goalPos.minus(bot.entity.position).scaled(moveDist / dist);
        let nextPos = bot.entity.position.plus(delta);

        if (!isSpaceClear(bot, nextPos.floored())) {
            const upPos = nextPos.offset(0, 1, 0);
            const downPos = nextPos.offset(0, -1, 0);
            if (isSpaceClear(bot, upPos.floored())) {
                nextPos = upPos;
            } else if (isSpaceClear(bot, downPos.floored())) {
                nextPos = downPos;
            }
        }

        try {
            bot.entity.position.set(nextPos.x, nextPos.y, nextPos.z);
            if (bot.entity.velocity) bot.entity.velocity.set(0, 0, 0);
            bot.lookAt(targetEntity.position.offset(0, 1.6, 0), true).catch(() => {});
        } catch {}

        const moved = bot.entity.position.distanceTo(lastBotPos);
        if (moved < 0.15) {
            stuckTicks += 1;
        } else {
            stuckTicks = 0;
        }
        lastBotPos = bot.entity.position.clone();

        if (stuckTicks >= 30) {
            state.flyFollowWalkFallback = true;
            stuckTicks = 0;
            try {
                if (bot.creative) bot.creative.stopFlying();
                bot.pathfinder.setGoal(new goals.GoalFollow(targetEntity, 1), true);
            } catch {}
        }
    }, 50);

    return { ok: true, target: found.username };
}

async function startWalkFollow(bot, targetUsername) {
    const found = findPlayerEntity(bot, targetUsername);
    if (!found) {
        return { error: `Player "${targetUsername}" is not visible in range.` };
    }

    stopAllTasks(bot);
    state.walkFollowTarget = found.username;

    if (!bot.entity.onGround) {
        try {
            if (bot.creative) bot.creative.stopFlying();
        } catch {}

        for (let i = 0; i < 30; i++) {
            if (
                state.shuttingDown ||
                !state.connected ||
                state.bot !== bot ||
                state.walkFollowTarget !== found.username
            ) {
                return { aborted: true };
            }
            if (bot.entity.onGround) break;
            await new Promise((r) => setTimeout(r, 100));
        }
    }

    if (
        state.shuttingDown ||
        !state.connected ||
        state.bot !== bot ||
        state.walkFollowTarget !== found.username
    ) {
        return { aborted: true };
    }

    const refreshed = findPlayerEntity(bot, found.username);
    if (!refreshed) {
        state.walkFollowTarget = null;
        return { error: `Player "${found.username}" moved out of range.` };
    }

    try {
        bot.pathfinder.setGoal(new goals.GoalFollow(refreshed.entity, 1), true);
    } catch (error) {
        state.walkFollowTarget = null;
        return { error: error.message };
    }

    return { ok: true, target: refreshed.username };
}

function walkToGoal(bot, goal, signal, timeoutMs = 25000) {
    return new Promise((resolve, reject) => {
        if (!bot || !bot.pathfinder) {
            reject(new Error("Pathfinder is not initialized."));
            return;
        }
        if (signal && signal.aborted) {
            reject(new Error("Aborted"));
            return;
        }

        let finished = false;
        let timer = null;

        const cleanup = () => {
            if (timer) {
                clearTimeout(timer);
                timer = null;
            }
            bot.removeListener("goal_reached", onReached);
            bot.removeListener("path_update", onPathUpdate);
            if (signal) signal.removeEventListener("abort", onAbort);
        };

        const finishOk = () => {
            if (finished) return;
            finished = true;
            cleanup();
            try {
                bot.pathfinder.setGoal(null);
            } catch {}
            resolve();
        };

        const finishErr = (msg) => {
            if (finished) return;
            finished = true;
            cleanup();
            try {
                bot.pathfinder.setGoal(null);
            } catch {}
            reject(new Error(msg));
        };

        const onReached = () => finishOk();
        const onPathUpdate = (r) => {
            if (r && r.status === "noPath") {
                finishErr("No valid path to target.");
            }
        };
        const onAbort = () => finishErr("Aborted");

        timer = setTimeout(() => finishErr(`Pathfinding timed out after ${timeoutMs / 1000}s.`), timeoutMs);

        bot.on("goal_reached", onReached);
        bot.on("path_update", onPathUpdate);
        if (signal) signal.addEventListener("abort", onAbort, { once: true });

        try {
            bot.pathfinder.setGoal(goal, false);
        } catch (err) {
            finishErr(err.message);
        }
    });
}

async function runJobQueue(bot) {
    if (state.isRunningJobs) return;
    state.isRunningJobs = true;

    while (state.jobQueue.length > 0 && !state.shuttingDown && state.connected && state.bot === bot) {
        const job = state.jobQueue.shift();
        const controller = new AbortController();
        state.activeJob = { label: job.label, controller };

        try {
            const resultMsg = await job.run(controller.signal);
            if (!controller.signal.aborted) {
                state.lastResult = resultMsg || `${job.label} completed`;
                replyToPlayer(bot, job.requester, state.lastResult);
            }
        } catch (error) {
            if (!controller.signal.aborted && error.message !== "Aborted") {
                state.lastResult = `${job.label} failed: ${error.message}`;
                replyToPlayer(bot, job.requester, state.lastResult);
            }
        } finally {
            state.activeJob = null;
        }
    }

    state.isRunningJobs = false;
}

function enqueueJob(bot, job) {
    state.jobQueue.push(job);
    runJobQueue(bot);
}

// SECURE INCOMING TPA HANDLER
function setupIncomingTpaAutoAccept(botInstance) {
    state.acceptedTpaRequests = state.acceptedTpaRequests || new Map();

    botInstance.on("message", (jsonMsg, position) => {
        const text = extractFullChatText(jsonMsg);
        if (!text) return;

        const requestToThemMatch = text.match(
            /(?:^|\s)([A-Za-z0-9_]{1,16})\s+(?:wants to teleport you to them|wants you to teleport to them|has requested that you teleport to them)\b/i
        );
        const requestToBotMatch = text.match(
            /(?:^|\s)([A-Za-z0-9_]{1,16})\s+(?:wants to be teleport(?:ed)? to you|has requested to teleport to you)\b/i
        );

        let requester = null;
        let relevantTrustList = null;
        let requestType = null;
        let requireBothTrust = false;

        if (requestToThemMatch) {
            requester = requestToThemMatch[1];
            relevantTrustList = config.tpahereSet;
            requestType = "TPA-HERE";
        } else if (requestToBotMatch) {
            requester = requestToBotMatch[1];
            relevantTrustList = config.tpaSet;
            requestType = "TPA";
        } else if (position === "system") {
            // Fallback for custom translation-key TPA prompts with clickable /tpaccept buttons
            const meta = extractTpaMetadata(jsonMsg);
            const acceptCmd = meta.clickCommands.find((cmd) =>
                /^\/(?:tpaccept|tpyes)(?:\s+[A-Za-z0-9_]{1,16})?$/i.test(cmd)
            );
            if (!acceptCmd) return;

            const cmdTargetMatch = acceptCmd.match(/^\/(?:tpaccept|tpyes)\s+([A-Za-z0-9_]{3,16})$/i);
            const textNameMatch = text.match(/^([A-Za-z0-9_]{3,16})\b/);
            requester =
                (cmdTargetMatch && cmdTargetMatch[1]) ||
                meta.candidateNames.find(
                    (n) => !/^(?:accept|decline|deny|yes|no|click|here)$/i.test(n)
                ) ||
                (textNameMatch && textNameMatch[1]) ||
                null;

            if (!requester) return;

            const combinedContext = `${text} ${meta.translateKeys.join(" ")} ${meta.hoverText}`.toLowerCase();
            if (/(?:^|[\s._-])tpa[-_]?here(?:$|[\s._-])|teleport you to them|teleport to them/.test(combinedContext)) {
                relevantTrustList = config.tpahereSet;
                requestType = "TPA-HERE";
            } else if (/teleport to you|be teleported to you/.test(combinedContext)) {
                relevantTrustList = config.tpaSet;
                requestType = "TPA";
            } else {
                // Unknown wording (e.g. resource-pack key): only accept if trusted for BOTH
                requireBothTrust = true;
                requestType = "TPA/TPA-HERE";
            }

            console.log(
                `[TPA-DEBUG] System TPA fallback matched requester="${requester}" type="${requestType}" text="${text}"`
            );
        } else {
            return;
        }

        if (position !== "system") {
            console.log(
                `[SECURITY] REJECTED ${requestType}: message position "${position}", requester "${requester}".`
            );
            return;
        }

        const trusted = requireBothTrust
            ? isTrusted(requester, config.tpaSet) && isTrusted(requester, config.tpahereSet)
            : isTrusted(requester, relevantTrustList);

        if (!trusted) {
            console.log(
                `[SECURITY] BLOCKED: ${requester} is not in ${requestType} whitelist.`
            );
            return;
        }

        if (state.shuttingDown || !state.connected || state.bot !== botInstance) {
            console.log(`[SECURITY] BLOCKED: bot is not in a valid connected state.`);
            return;
        }

        const now = Date.now();
        const key = `${requestType}:${requester.toLowerCase()}`;
        const previousTime = state.acceptedTpaRequests.get(key) || 0;

        if (now - previousTime < 5000) return;

        const stillTrusted = requireBothTrust
            ? isTrusted(requester, config.tpaSet) && isTrusted(requester, config.tpahereSet)
            : isTrusted(requester, relevantTrustList);

        if (!stillTrusted) {
            console.log(`[SECURITY] SECOND CHECK BLOCKED: ${requester}.`);
            return;
        }

        if (state.shuttingDown || !state.connected || state.bot !== botInstance) {
            return;
        }

        state.acceptedTpaRequests.set(key, now);

        try {
            botInstance.chat(`/tpaccept ${requester}`);
            console.log(
                `[TPA-AUTO] ${config.username} -> /tpaccept ${requester} [${requestType}]`
            );
        } catch (error) {
            state.acceptedTpaRequests.delete(key);
            if (!isExpectedSocketError(error)) {
                console.error(
                    `[TPA-AUTO] Failed to accept ${requester}: ${error.message}`
                );
            }
        }
    });
}

// TRUSTED COMMAND HANDLER
async function handleTrustedCommand(botInstance, sender, rawCommand) {
    if (!sender || typeof rawCommand !== "string") return;
    if (sender.toLowerCase() === config.username.toLowerCase()) return;
    if (!isTrusted(sender, config.tpaSet)) {
        console.log(`[SECURITY] Ignored command from untrusted player "${sender}": ${rawCommand}`);
        return;
    }
    if (state.shuttingDown || !state.connected || state.bot !== botInstance) return;

    const trimmed = rawCommand.trim();
    if (!trimmed.startsWith("!")) return;

    const now = Date.now();
    const cmdKey = `${sender.toLowerCase()}:${trimmed.toLowerCase()}`;
    if (state.lastCmdKey === cmdKey && now - state.lastCmdTime < 1000) {
        return;
    }
    state.lastCmdKey = cmdKey;
    state.lastCmdTime = now;

    const parts = trimmed.split(/\s+/);
    const cmd = parts[0].toLowerCase();
    const args = parts.slice(1);

    if (cmd === "!flyfollow") {
        state.autoFlySpeed = true;
        const res = startFlyFollow(botInstance, sender);
        if (res.error) {
            state.lastResult = res.error;
            replyToPlayer(botInstance, sender, res.error);
        } else {
            state.lastResult = `fly-following ${res.target}`;
            replyToPlayer(botInstance, sender, `Fly-following ${res.target} (auto speed).`);
        }
        return;
    }

    if (cmd === "!flyspeed") {
        const arg = (args[0] || "").toLowerCase();
        if (arg === "auto") {
            state.autoFlySpeed = true;
            state.lastResult = "fly speed set to auto";
            replyToPlayer(botInstance, sender, "Fly speed set to auto.");
            return;
        }
        const val = Number(arg);
        if (!arg || !Number.isFinite(val) || val < 0.5 || val > 50) {
            replyToPlayer(botInstance, sender, "Usage: !flyspeed <0.5..50 | auto>");
            return;
        }
        state.autoFlySpeed = false;
        state.flySpeed = val;
        state.lastResult = `fly speed set to ${val}`;
        replyToPlayer(botInstance, sender, `Manual fly speed set to ${val} blocks/tick.`);
        return;
    }

    if (cmd === "!walkfollow") {
        const res = await startWalkFollow(botInstance, sender);
        if (res.aborted) return;
        if (res.error) {
            state.lastResult = res.error;
            replyToPlayer(botInstance, sender, res.error);
        } else {
            state.lastResult = `walk-following ${res.target}`;
            replyToPlayer(botInstance, sender, `Walk-following ${res.target}.`);
        }
        return;
    }

    if (cmd === "!flystop") {
        stopFlyFollow(botInstance);
        state.lastResult = "stopped following";
        replyToPlayer(botInstance, sender, "Stopped fly/walk follow.");
        return;
    }

    if (cmd === "!setrespawn") {
        stopFlyFollow(botInstance);
        enqueueJob(botInstance, {
            label: "setrespawn",
            requester: sender,
            run: async (signal) => {
                const bed = botInstance.findBlock({
                    matching: (block) => botInstance.isABed(block),
                    maxDistance: 64,
                });
                if (!bed) {
                    throw new Error("No bed found within 64 blocks.");
                }
                await walkToGoal(
                    botInstance,
                    new goals.GoalLookAtBlock(bed.position, botInstance.world),
                    signal,
                    25000
                );
                if (signal.aborted) throw new Error("Aborted");
                await botInstance.activateBlock(bed);
                return `Respawn point set at ${bed.position.x} ${bed.position.y} ${bed.position.z}.`;
            },
        });
        replyToPlayer(botInstance, sender, "Queued: finding bed and setting respawn.");
        return;
    }

    if (cmd === "!goto") {
        if (args.length < 3) {
            replyToPlayer(botInstance, sender, "Usage: !goto <x> <y> <z>");
            return;
        }
        const x = Number(args[0]);
        const y = Number(args[1]);
        const z = Number(args[2]);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
            replyToPlayer(botInstance, sender, "Usage: !goto <x> <y> <z> (numeric coordinates).");
            return;
        }
        stopFlyFollow(botInstance);
        enqueueJob(botInstance, {
            label: `goto ${Math.round(x)} ${Math.round(y)} ${Math.round(z)}`,
            requester: sender,
            run: async (signal) => {
                await walkToGoal(botInstance, new goals.GoalNear(x, y, z, 1), signal, 45000);
                return `Arrived near ${Math.round(x)} ${Math.round(y)} ${Math.round(z)}.`;
            },
        });
        replyToPlayer(
            botInstance,
            sender,
            `Queued: walking to ${Math.round(x)} ${Math.round(y)} ${Math.round(z)}.`
        );
        return;
    }

    if (cmd === "!drop") {
        if (args.length < 2) {
            replyToPlayer(botInstance, sender, "Usage: !drop <item> <count>");
            return;
        }
        const rawItem = args[0].toLowerCase().replace(/^minecraft:/, "");
        const requestedCount = parseInt(args[1], 10);
        if (!rawItem || !Number.isInteger(requestedCount) || requestedCount < 1) {
            replyToPlayer(botInstance, sender, "Usage: !drop <item> <positive_count>");
            return;
        }
        const matchingItems = botInstance.inventory
            .items()
            .filter((item) => item && item.name && item.name.toLowerCase() === rawItem);
        const totalAvailable = matchingItems.reduce((sum, item) => sum + item.count, 0);
        if (totalAvailable === 0) {
            replyToPlayer(botInstance, sender, `No "${rawItem}" found in inventory.`);
            return;
        }
        const sampleItem = matchingItems[0];
        const targetCount = Math.min(requestedCount, totalAvailable);
        const itemId = sampleItem.type ?? sampleItem.id;

        enqueueJob(botInstance, {
            label: `drop ${targetCount}x ${sampleItem.name}`,
            requester: sender,
            run: async (signal) => {
                if (signal.aborted) throw new Error("Aborted");
                await botInstance.toss(itemId, null, targetCount);
                return `Dropped ${targetCount}x ${sampleItem.name}.`;
            },
        });
        replyToPlayer(botInstance, sender, `Queued: dropping ${targetCount}x ${sampleItem.name}.`);
        return;
    }

    if (cmd === "!status") {
        let activeState = "idle";
        if (state.flyFollowTarget) {
            activeState = state.flyFollowWalkFallback
                ? `fly-follow (walk fallback: ${state.flyFollowTarget})`
                : `fly-following ${state.flyFollowTarget}`;
        } else if (state.walkFollowTarget) {
            activeState = `walk-following ${state.walkFollowTarget}`;
        } else if (state.activeJob) {
            activeState = state.activeJob.label;
        }
        replyToPlayer(
            botInstance,
            sender,
            `State: ${activeState} | Queue: ${state.jobQueue.length} | Last: ${state.lastResult}`
        );
        return;
    }

    if (cmd === "!stop") {
        stopAllTasks(botInstance);
        state.lastResult = "stopped by command";
        replyToPlayer(botInstance, sender, "Stopped flying, active tasks, and cleared queue.");
    }
}

function setupCommandListener(botInstance) {
    botInstance.on("message", (jsonMsg) => {
        const text = extractFullChatText(jsonMsg);
        if (!text) return;

        let match = text.match(
            /\[pm\]\s*\[([A-Za-z0-9_]{1,16})\s*(?:->|→)\s*[A-Za-z0-9_]{1,16}\]\s*(![a-z]+(?:\s+.*)?)$/i
        );
        if (!match) {
            match = text.match(/<([A-Za-z0-9_]{1,16})>\s*(![a-z]+(?:\s+.*)?)$/i);
        }
        if (!match) {
            match = text.match(/([A-Za-z0-9_]{1,16})[:\s»>\]]+\s*(![a-z]+(?:\s+.*)?)$/i);
        }

        if (match) {
            handleTrustedCommand(botInstance, match[1], match[2]).catch((err) => {
                console.error(`[TASK:${config.username}] Command error: ${err.message}`);
            });
        }
    });

    botInstance.on("whisper", (username, message) => {
        const clean = typeof message === "string" ? message.trim() : "";
        if (clean.startsWith("!")) {
            handleTrustedCommand(botInstance, username, clean).catch((err) => {
                console.error(`[TASK:${config.username}] Whisper command error: ${err.message}`);
            });
        }
    });
}

// AUTO RESPAWN
function setupAutoRespawn(botInstance) {
    botInstance.on("death", () => {
        stopAllTasks(botInstance);
        state.deathPending = true;
        console.log(`[BOT] ${config.username} died. Waiting for death reason...`);

        setTimeout(() => {
            if (state.deathPending) {
                logDeath(
                    config.username,
                    "Death reason was not provided by the server."
                );
                state.deathPending = false;
            }
        }, 2000);

        setTimeout(() => {
            if (state.shuttingDown || state.bot !== botInstance) return;

            try {
                botInstance.respawn();
            } catch (error) {
                if (!isExpectedSocketError(error)) {
                    console.error(
                        `[BOT] ${config.username} respawn error: ${error.message}`
                    );
                }
            }
        }, 1000);
    });
}

// RECONNECT
function scheduleReconnect(delay = RECONNECT_DELAY_MS) {
    if (
        state.shuttingDown ||
        state.reconnectTimer ||
        state.isConnecting ||
        state.connected
    ) {
        return;
    }

    console.log(`[BOT] ${config.username} reconnecting in ${delay / 1000}s...`);

    state.reconnectTimer = setTimeout(() => {
        state.reconnectTimer = null;
        if (state.shuttingDown || state.isConnecting || state.connected) {
            return;
        }
        connectBot();
    }, delay);
}

// KICK REASON PARSER
function extractKickReason(reason) {
    try {
        if (typeof reason === "string") {
            try {
                return extractKickReason(JSON.parse(reason));
            } catch {
                return reason;
            }
        }

        if (!reason) return "Unknown";

        if (typeof reason === "object") {
            if (
                reason.type &&
                reason.value !== undefined &&
                typeof processNbtMessage === "function"
            ) {
                try {
                    const normalizedJson = processNbtMessage(reason);
                    if (normalizedJson) {
                        return extractKickReason(JSON.parse(normalizedJson));
                    }
                } catch {}
            }
            let output = "";
            if (typeof reason.text === "string") output += reason.text;
            if (Array.isArray(reason.extra)) {
                for (const part of reason.extra) {
                    output += extractKickReason(part);
                }
            }
            if (output) return output;
            return JSON.stringify(reason);
        }

        return String(reason);
    } catch {
        return String(reason);
    }
}

const CHAT_DEBUG_PACKETS = new Set([
    "system_chat",
    "profileless_chat",
    "disguised_chat",
    "hide_message",
    "delete_chat",
    "kick_disconnect",
    "disconnect",
]);

function sanitizeOutgoingChat(raw) {
    return String(raw || "")
        .replace(/[\x00-\x1F\x7F]/g, "")
        .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, "")
        .trim()
        .slice(0, 256);
}

function decodeDebugComponent(rawComponent) {
    if (rawComponent === undefined || rawComponent === null) return "";
    try {
        const normalized =
            typeof processNbtMessage === "function" &&
            typeof rawComponent === "object" &&
            rawComponent.type &&
            rawComponent.value !== undefined
                ? JSON.parse(processNbtMessage(rawComponent))
                : rawComponent;
        const text = extractFullChatText(normalized);
        if (text) return text;
    } catch {}
    try {
        return JSON.stringify(rawComponent, (_, v) => (typeof v === "bigint" ? v.toString() : v));
    } catch {
        return String(rawComponent);
    }
}

function setupPublicChatDebugListener(botInstance) {
    if (!botInstance || !botInstance._client || typeof botInstance._client.on !== "function") {
        return;
    }

    botInstance._client.on("packet", (data, meta) => {
        if (!meta || !CHAT_DEBUG_PACKETS.has(meta.name)) return;
        if (Date.now() > state.publicChatDebugUntil) return;

        let summary = "";
        try {
            if (meta.name === "system_chat" && data?.content !== undefined) {
                summary = decodeDebugComponent(data.content);
            } else if (
                (meta.name === "profileless_chat" || meta.name === "disguised_chat") &&
                data?.message !== undefined
            ) {
                summary = decodeDebugComponent(data.message);
            } else if (
                (meta.name === "kick_disconnect" || meta.name === "disconnect") &&
                data?.reason !== undefined
            ) {
                summary = decodeDebugComponent(data.reason) || extractKickReason(data.reason);
            } else {
                summary = JSON.stringify(data, (_, v) => (typeof v === "bigint" ? v.toString() : v));
            }
        } catch {
            summary = String(data);
        }

        console.log(`[CHAT-DEBUG] Server packet (${meta.name}): ${summary}`);
    });
}

// BOT EVENTS
function setupBotEvents(botInstance, attemptId) {
    setupChatAndAuthHandling(botInstance, attemptId);
    setupIncomingTpaAutoAccept(botInstance);
    setupCommandListener(botInstance);
    setupAutoRespawn(botInstance);
    setupPublicChatDebugListener(botInstance);

    // SPAWN
    botInstance.once("spawn", () => {
        if (state.shuttingDown || state.connectionAttemptId !== attemptId) return;

        state.isConnecting = false;
        state.authenticating = false;
        state.connected = true;
        state.connectionAllowed = false;
        state.expectedDisconnect = false;
        state.connectionFailedAttempts = 0;
        clearConnectionTimer();

        // Offline-mode bots cannot produce valid Mojang chat signatures; ensure signing stays disabled
        if (BOT_AUTH === "offline" && botInstance._client) {
            botInstance._client.profileKeys = null;
            botInstance._client._session = null;
        }

        try {
            const movements = new Movements(botInstance);
            movements.canDig = false;
            movements.allow1by1towers = false;
            movements.allowParkour = false;
            movements.scafoldingBlocks = [];
            botInstance.pathfinder.setMovements(movements);
            botInstance.pathfinder.thinkTimeout = 2000;
        } catch (error) {
            console.error(`[PATHFINDER] ${config.username} init error: ${error.message}`);
        }

        sendStatus("Online");
        sendMetrics(botInstance);
        clearPingTimer();
        state.pingTimer = setInterval(() => {
            if (state.bot === botInstance && state.connected && !state.shuttingDown) {
                sendMetrics(botInstance);
            }
        }, 10000);
        console.log(`[BOT] ${config.username} joined (${DISPLAY_IP}).`);
    });

    // KICKED
    botInstance.on("kicked", (reason) => {
        if (state.connectionAttemptId !== attemptId) return;

        stopAllTasks(botInstance);
        state.isConnecting = false;
        state.authenticating = false;
        state.connected = false;
        state.authSent = false;
        state.expectedDisconnect = true;
        clearAuthTimer();
        clearConnectionTimer();
        clearPingTimer();

        let rawKickStr = "";
        try {
            rawKickStr = typeof reason === "string" ? reason : JSON.stringify(reason || "");
        } catch {
            rawKickStr = String(reason || "");
        }

        const kickText =
            extractKickReason(reason)
                .replace(/§[0-9a-fk-or]/gi, "")
                .replace(/\\n/g, " ")
                .replace(/\r?\n/g, " ")
                .replace(/\s+/g, " ")
                .trim() || "Unknown";

        console.log(`[BOT] ${config.username} kicked: ${kickText}`);

        const lowerKickText = kickText.toLowerCase();
        const lowerRawKick = rawKickStr.toLowerCase();

        // CONNECTION ALLOWED
        const connectionAllowed =
            lowerKickText.includes("connection allowed") &&
            (lowerKickText.includes("you can now rejoin") ||
                lowerKickText.includes("rejoin to connect"));

        if (connectionAllowed) {
            state.connectionFailedAttempts = 0;
            if (state.bot === botInstance) state.bot = null;
            state.connectionAllowed = true;
            sendStatus("Connecting", "Connection allowed; rejoining...");
            return;
        }

        // CONNECTION FAILED (anti-bot/proxy cooldown: back off 60s -> 90s -> 120s max)
        if (
            lowerKickText.includes("connection failed") ||
            lowerRawKick.includes("connection failed")
        ) {
            const backoffIdx = Math.min(
                state.connectionFailedAttempts,
                CONNECTION_FAILED_BACKOFF_MS.length - 1
            );
            const delayMs = CONNECTION_FAILED_BACKOFF_MS[backoffIdx];
            state.connectionFailedAttempts += 1;
            if (state.bot === botInstance) state.bot = null;
            sendStatus(
                "Connecting",
                `Connection failed kick; backing off ${delayMs / 1000}s...`
            );
            scheduleReconnect(delayMs);
            return;
        }

        // RATE LIMIT
        if (
            lowerKickText.includes("logging in too fast") ||
            lowerKickText.includes("try again later")
        ) {
            console.log(`[QUEUE] ${config.username} rate-limited.`);
            if (state.bot === botInstance) state.bot = null;
            sendStatus("Connecting", "Rate limited; retrying...");
            scheduleReconnect(RATE_LIMIT_DELAY_MS);
            return;
        }

        // OTHER KICK
        if (state.bot === botInstance) state.bot = null;
        sendStatus("Error", `Kicked: ${kickText}`);
        scheduleReconnect(RECONNECT_DELAY_MS);
    });

    // ERROR
    botInstance.on("error", (error) => {
        if (state.connectionAttemptId !== attemptId) return;

        state.isConnecting = false;
        clearConnectionTimer();

        const isEconnReset =
            error &&
            (error.code === "ECONNRESET" ||
                String(error.message || "").toLowerCase().includes("econnreset"));

        if (isEconnReset) {
            console.log(`[BOT] ${config.username} connection reset by server (ECONNRESET)`);
            if (!state.expectedDisconnect && !state.reconnectTimer && !state.connected) {
                sendStatus("Connecting", "Connection reset (ECONNRESET); reconnecting...");
                scheduleReconnect(RECONNECT_DELAY_MS);
            }
            return;
        }

        if (isExpectedSocketError(error)) return;

        console.error(`[BOT] ${config.username} error: ${error?.message || error}`);
        sendStatus("Error", error?.message || String(error));

        if (!state.connected && !state.expectedDisconnect && !state.reconnectTimer) {
            scheduleReconnect(RECONNECT_DELAY_MS);
        }
    });

    // END / DISCONNECT
    botInstance.on("end", (reason) => {
        if (state.connectionAttemptId !== attemptId) return;

        stopAllTasks(botInstance);
        state.isConnecting = false;
        state.authenticating = false;
        state.connected = false;
        state.authSent = false;
        clearAuthTimer();
        clearConnectionTimer();
        clearPingTimer();

        if (state.bot === botInstance) state.bot = null;

        if (state.shuttingDown) {
            sendStatus("Stopped");
            return;
        }

        // CONNECTION ALLOWED
        if (state.connectionAllowed) {
            state.connectionAllowed = false;
            state.expectedDisconnect = false;
            scheduleReconnect(CONNECTION_ALLOWED_REJOIN_DELAY_MS);
            return;
        }

        // NORMAL DISCONNECT
        if (reason && String(reason) !== "socketClosed") {
            console.log(`[BOT] ${config.username} disconnected: ${reason}`);
        }

        state.expectedDisconnect = false;
        if (!state.reconnectTimer) {
            sendStatus("Connecting", reason ? `Disconnected: ${reason}` : "Reconnecting...");
        }
        scheduleReconnect(RECONNECT_DELAY_MS);
    });
}

// IPC MESSAGES FROM MANAGER (chat commands & live TPA whitelist updates)
process.on("message", (msg) => {
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "update_tpa_lists") {
        if (Array.isArray(msg.tpaList)) {
            config.tpatrustList = sanitizeTrustArray(msg.tpaList);
            config.tpaSet = new Set(config.tpatrustList.map((n) => n.toLowerCase()));
        }
        if (Array.isArray(msg.tpahereList)) {
            config.tpaheretrustList = sanitizeTrustArray(msg.tpahereList);
            config.tpahereSet = new Set(config.tpaheretrustList.map((n) => n.toLowerCase()));
        }
        console.log(
            `[TPA-CONFIG] Updated live whitelists (TPA: ${config.tpaSet.size}, TPA-HERE: ${config.tpahereSet.size}).`
        );
        return;
    }
    if (msg.type === "chat" && typeof msg.message === "string") {
        const cleanMsg = sanitizeOutgoingChat(msg.message);
        if (!cleanMsg) {
            console.warn(`[CHAT-PACKET] ${config.username} skipped empty chat message.`);
            return;
        }
        if (state.bot && state.connected && !state.shuttingDown) {
            try {
                const isSlashCommand = cleanMsg.startsWith("/");
                if (!isSlashCommand) {
                    if (BOT_AUTH === "offline" && state.bot._client) {
                        state.bot._client.profileKeys = null;
                        state.bot._client._session = null;
                    }
                    const signed = Boolean(
                        state.bot._client &&
                        state.bot._client.profileKeys &&
                        state.bot._client._session
                    );
                    console.log(
                        `[CHAT-DEBUG] Sending as ${config.username} (signed=${signed}): "${cleanMsg}"`
                    );
                    state.publicChatDebugUntil = Date.now() + 4000;
                }
                console.log(`[CHAT-PACKET] ${config.username} -> bot.chat("${cleanMsg}")`);
                state.bot.chat(cleanMsg);
                console.log(`[CMD] Sent: ${cleanMsg}`);
            } catch (error) {
                console.error(
                    `[CHAT-PACKET] ${config.username} bot.chat() error: ${error.stack || error.message}`
                );
                console.error(`[CMD] Failed to send chat: ${error.message}`);
            }
        } else {
            console.warn(`[CHAT-PACKET] ${config.username} dropped chat (not connected): "${cleanMsg}"`);
        }
    }
});

// SHUTDOWN
function shutdown() {
    if (state.shuttingDown) return;

    state.shuttingDown = true;
    state.isConnecting = false;
    state.connected = false;
    state.authSent = false;
    state.connectionAllowed = false;
    state.expectedDisconnect = true;

    console.log(`[BOT] Shutting down ${config.username}...`);
    sendStatus("Stopped");

    if (state.reconnectTimer) {
        clearTimeout(state.reconnectTimer);
        state.reconnectTimer = null;
    }

    clearAuthTimer();
    clearConnectionTimer();
    clearPingTimer();
    stopAllTasks(state.bot);

    if (state.bot) {
        try {
            state.bot.quit();
        } catch {}
        state.bot = null;
    }

    setTimeout(() => process.exit(0), 150);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

// STARTUP
connectBot();
