"use strict";

require("dotenv").config();

const express = require("express");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const net = require("net");
const path = require("path");
const { spawn } = require("child_process");

// CONFIGURATION
const PORT = Number(process.env.PORT) || 3000;
const HOST = (process.env.HOST || "0.0.0.0").trim() || "0.0.0.0";

const ADMIN_USER = (process.env.ADMIN_USER || "").trim() || "admin";
const ENV_ADMIN_PASS = process.env.ADMIN_PASS || "";
const AUTH_PASSWORD_GENERATED = ENV_ADMIN_PASS.length === 0;
const EFFECTIVE_ADMIN_PASS = AUTH_PASSWORD_GENERATED
    ? crypto.randomBytes(18).toString("base64url")
    : ENV_ADMIN_PASS;

const SESSION_COOKIE_NAME = "mf_session";
const ENV_SESSION_SECRET = (process.env.SESSION_SECRET || "").trim();
const SESSION_SECRET_WARN = ENV_SESSION_SECRET.length > 0 && ENV_SESSION_SECRET.length < 32;
const SESSION_SECRET =
    ENV_SESSION_SECRET.length >= 32
        ? Buffer.from(ENV_SESSION_SECRET, "utf8")
        : crypto.randomBytes(32);
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_FAILED_LOGINS = 5;
const LOGIN_LOCKOUT_MS = 5 * 60 * 1000; // 5 minutes

const ENV_DEFAULT_MC_HOST = (process.env.DEFAULT_MC_HOST || "").trim();
const ENV_DEFAULT_MC_PORT_RAW = (process.env.DEFAULT_MC_PORT || "").trim();
const ENV_MC_VERSION = (process.env.MC_VERSION || "1.21.4").trim() || "1.21.4";
const ENV_BOT_SKIN = (process.env.BOT_SKIN || "").trim();
const ENV_TPA_TRUST_LIST = (process.env.TPA_TRUST_LIST || "").trim();
const ENV_TPAHERE_TRUST_LIST = (process.env.TPAHERE_TRUST_LIST || "").trim();

function parseMaxBotsPerIp(value) {
    if (value === undefined || value === null || String(value).trim() === "") {
        return null;
    }
    const str = String(value).trim();
    if (!/^\d+$/.test(str)) {
        return NaN;
    }
    const num = Number(str);
    return Number.isInteger(num) && num >= 0 ? num : NaN;
}

const ENV_MAX_BOTS_PER_IP = (() => {
    const parsed = parseMaxBotsPerIp(process.env.MAX_BOTS_PER_IP);
    return parsed !== null && !Number.isNaN(parsed) ? parsed : 10;
})();

const ENV_BIND_IPS = (process.env.BIND_IPS || "")
    .split(",")
    .map((ip) => ip.trim())
    .filter(Boolean);

const ENV_RESERVED_IPS = [
    ...new Set(
        (process.env.RESERVED_IPS || "")
            .split(",")
            .map((ip) => ip.trim())
            .filter(Boolean)
    ),
];

const DATA_DIR =
    process.env.DATA_DIR ||
    (fs.existsSync("/data") ? "/data" : path.join(__dirname, "data"));
const SAVED_BOTS_FILE = path.join(DATA_DIR, "saved-bots.json");
const BOT_SECRETS_FILE = path.join(DATA_DIR, "bot-secrets.json");
const SECRETS_KEY_FILE = path.join(DATA_DIR, ".secrets.key");
const SETTINGS_FILE = path.join(DATA_DIR, "settings.json");
const WORKER_PATH = path.join(__dirname, "bot-worker.js");

const MAX_LOG_LINES = 400;
const MAX_CHAT_LENGTH = 256;
const VALID_BOT_AUTHS = new Set(["offline", "microsoft"]);
const USERNAME_REGEX = /^[A-Za-z0-9_]{3,16}$/;
const SKIN_REGEX = /^[A-Za-z0-9_.-]{1,64}$/;
const HOST_REGEX = /^[A-Za-z0-9._:-]{1,253}$/;
const VERSION_REGEX = /^[A-Za-z0-9._-]{1,32}$/;
const CONTROL_CHARS_REGEX = /[\x00-\x1F\x7F]/;
const ANSI_REGEX = /\x1B\[[0-9;]*[A-Za-z]/g;

// ENSURE DATA DIRECTORY EXISTS
fs.mkdirSync(DATA_DIR, { recursive: true });

// IN-MEMORY STATE
let activeBindIps = [];
let bindIpMeta = new Map();

let settings = {
    defaultMcHost: "",
    defaultMcPort: null,
    mcVersion: ENV_MC_VERSION,
    botSkin: ENV_BOT_SKIN,
    maxBotsPerIp: ENV_MAX_BOTS_PER_IP,
    tpaTrustList: [],
    tpahereTrustList: [],
    reservedIps: [...ENV_RESERVED_IPS],
    botTpaPermissions: {},
};

function getActiveMaxBotsPerIp() {
    return Number.isInteger(settings.maxBotsPerIp) && settings.maxBotsPerIp >= 0
        ? settings.maxBotsPerIp
        : ENV_MAX_BOTS_PER_IP;
}

// Keyed by lowercase username -> bot record
const bots = new Map();
// Passwords kept in memory and optionally persisted encrypted in /data/bot-secrets.json
const runtimePasswords = new Map();
const savedPasswords = new Map();
// Global SSE subscribers for fleet state updates
const stateSubscribers = new Set();
// Brute-force login rate limiter keyed by client IP
const loginAttempts = new Map();

// HELPERS
function keyOf(username) {
    return String(username || "").trim().toLowerCase();
}

function sha256(value) {
    return crypto.createHash("sha256").update(String(value)).digest();
}

function safeEqual(a, b) {
    return crypto.timingSafeEqual(sha256(a), sha256(b));
}

function stripAnsi(text) {
    return String(text || "").replace(ANSI_REGEX, "");
}

function parseBotAuth(rawValue, fallback = "offline") {
    if (rawValue === undefined || rawValue === null || String(rawValue).trim() === "") {
        return { auth: fallback };
    }
    const normalized = String(rawValue).trim().toLowerCase();
    if (!VALID_BOT_AUTHS.has(normalized)) {
        return { error: 'Account Type (auth) must be "offline" or "microsoft".' };
    }
    return { auth: normalized };
}

function parsePort(value) {
    if (value === undefined || value === null || String(value).trim() === "") {
        return null;
    }
    const num = Number(String(value).trim());
    if (!Number.isInteger(num) || num < 1 || num > 65535) {
        return NaN;
    }
    return num;
}

function validateServerTarget(hostInput, portInput) {
    const host = typeof hostInput === "string" ? hostInput.trim() : "";
    const port = parsePort(portInput);

    if (!host || !HOST_REGEX.test(host)) {
        return { error: "Server host is required and must be a valid hostname or IP." };
    }

    if (port === null || Number.isNaN(port)) {
        return { error: "Server port must be an integer between 1 and 65535." };
    }

    return { serverHost: host, serverPort: port };
}

function normalizeTrustList(rawValue) {
    let entries = [];
    if (Array.isArray(rawValue)) {
        for (const item of rawValue) {
            if (typeof item !== "string") {
                return { error: "Trust list entries must be strings." };
            }
            const trimmed = item.trim();
            if (trimmed) entries.push(trimmed);
        }
    } else if (typeof rawValue === "string") {
        entries = rawValue
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
    } else if (rawValue !== undefined && rawValue !== null) {
        return { error: "Trust list must be an array or comma-separated string." };
    }

    const seen = new Set();
    const valid = [];
    for (const name of entries) {
        if (!USERNAME_REGEX.test(name)) {
            return {
                error: `Invalid player name "${name}" in trust list (must be 3–16 chars: letters, numbers, underscores).`,
            };
        }
        const lower = name.toLowerCase();
        if (!seen.has(lower)) {
            seen.add(lower);
            valid.push(name);
        }
    }
    return { list: valid };
}

function mergeUniqueUsernames(listA, listB) {
    const seen = new Set();
    const out = [];
    for (const item of [...(listA || []), ...(listB || [])]) {
        const name = String(item || "").trim();
        if (!USERNAME_REGEX.test(name)) continue;
        const lower = name.toLowerCase();
        if (!seen.has(lower)) {
            seen.add(lower);
            out.push(name);
        }
    }
    return out;
}

function normalizeBotTpaPermissions(rawMap) {
    if (rawMap === undefined || rawMap === null) return { map: {} };
    if (typeof rawMap !== "object" || Array.isArray(rawMap)) {
        return { error: "botTpaPermissions must be an object keyed by bot username." };
    }

    const out = {};
    const seenBots = new Map();
    for (const [rawBotName, perms] of Object.entries(rawMap)) {
        const botName = String(rawBotName || "").trim();
        if (!USERNAME_REGEX.test(botName)) {
            return { error: `Invalid bot name "${botName}" in botTpaPermissions.` };
        }
        if (!perms || typeof perms !== "object" || Array.isArray(perms)) {
            return { error: `Permissions for bot "${botName}" must be an object.` };
        }
        const tpaRes = normalizeTrustList(perms.tpa || []);
        if (tpaRes.error) return { error: `Bot ${botName} TPA: ${tpaRes.error}` };
        const tpahereRes = normalizeTrustList(perms.tpahere || []);
        if (tpahereRes.error) return { error: `Bot ${botName} TPA-HERE: ${tpahereRes.error}` };

        const lowerBot = botName.toLowerCase();
        const canonicalKey = seenBots.get(lowerBot) || botName;
        seenBots.set(lowerBot, canonicalKey);
        const prev = out[canonicalKey] || { tpa: [], tpahere: [] };
        out[canonicalKey] = {
            tpa: mergeUniqueUsernames(prev.tpa, tpaRes.list),
            tpahere: mergeUniqueUsernames(prev.tpahere, tpahereRes.list),
        };
    }
    return { map: out };
}

function findBotPermissionKey(botUsername) {
    const targetLower = keyOf(botUsername);
    const map = settings.botTpaPermissions || {};
    for (const k of Object.keys(map)) {
        if (keyOf(k) === targetLower) return k;
    }
    return null;
}

function getPerBotPermissions(botUsername) {
    const existingKey = findBotPermissionKey(botUsername);
    const entry = existingKey ? settings.botTpaPermissions[existingKey] : null;
    return {
        tpa: Array.isArray(entry?.tpa) ? [...entry.tpa] : [],
        tpahere: Array.isArray(entry?.tpahere) ? [...entry.tpahere] : [],
    };
}

function getEffectiveTpaLists(botUsername) {
    const perBot = getPerBotPermissions(botUsername);
    return {
        tpaList: mergeUniqueUsernames(settings.tpaTrustList, perBot.tpa),
        tpahereList: mergeUniqueUsernames(settings.tpahereTrustList, perBot.tpahere),
    };
}

function cloneSettings() {
    const clonedPerms = {};
    for (const [k, v] of Object.entries(settings.botTpaPermissions || {})) {
        clonedPerms[k] = {
            tpa: [...(v?.tpa || [])],
            tpahere: [...(v?.tpahere || [])],
        };
    }
    return {
        defaultMcHost: settings.defaultMcHost,
        defaultMcPort: settings.defaultMcPort,
        mcVersion: settings.mcVersion,
        botSkin: settings.botSkin,
        maxBotsPerIp: getActiveMaxBotsPerIp(),
        tpaTrustList: [...(settings.tpaTrustList || [])],
        tpahereTrustList: [...(settings.tpahereTrustList || [])],
        reservedIps: [...(settings.reservedIps || [])],
        botTpaPermissions: clonedPerms,
    };
}

function pushTpaListsToBot(bot) {
    if (!bot || !bot.process || bot.stopping) return false;
    const { tpaList, tpahereList } = getEffectiveTpaLists(bot.username);
    try {
        bot.process.send({
            type: "update_tpa_lists",
            tpaList,
            tpahereList,
        });
        appendLog(
            bot,
            "system",
            `[MANAGER] Synced TPA lists (TPA: ${tpaList.length}, TPA-HERE: ${tpahereList.length})`
        );
        return true;
    } catch {
        return false;
    }
}

function pushTpaListsToRunningBots(targetBotUsername = null) {
    const targetLower = targetBotUsername ? keyOf(targetBotUsername) : null;
    for (const bot of bots.values()) {
        if (!bot.process || bot.stopping) continue;
        if (targetLower && keyOf(bot.username) !== targetLower) continue;
        pushTpaListsToBot(bot);
    }
}

function getEnvPassword(username) {
    const exact = process.env[`BOT_PASS_${username}`];
    if (typeof exact === "string" && exact.length > 0) return exact;

    const upper = process.env[`BOT_PASS_${username.toUpperCase()}`];
    if (typeof upper === "string" && upper.length > 0) return upper;

    return null;
}

function getOrCreateSecretsKey() {
    if (fs.existsSync(SECRETS_KEY_FILE)) {
        const hex = fs.readFileSync(SECRETS_KEY_FILE, "utf8").trim();
        if (/^[0-9a-f]{64}$/i.test(hex)) {
            return Buffer.from(hex, "hex");
        }
    }
    const key = crypto.randomBytes(32);
    fs.writeFileSync(SECRETS_KEY_FILE, key.toString("hex") + "\n", {
        encoding: "utf8",
        mode: 0o600,
    });
    return key;
}

function encryptSecret(plaintext, key) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
        iv: iv.toString("base64url"),
        tag: tag.toString("base64url"),
        data: encrypted.toString("base64url"),
    };
}

function decryptSecret(record, key) {
    if (!record || !record.iv || !record.tag || !record.data) return null;
    const decipher = crypto.createDecipheriv(
        "aes-256-gcm",
        key,
        Buffer.from(record.iv, "base64url")
    );
    decipher.setAuthTag(Buffer.from(record.tag, "base64url"));
    const decrypted = Buffer.concat([
        decipher.update(Buffer.from(record.data, "base64url")),
        decipher.final(),
    ]);
    return decrypted.toString("utf8");
}

function loadSavedPasswords() {
    if (!fs.existsSync(BOT_SECRETS_FILE)) return;
    try {
        const key = getOrCreateSecretsKey();
        const raw = JSON.parse(fs.readFileSync(BOT_SECRETS_FILE, "utf8"));
        if (!raw || typeof raw !== "object") return;

        for (const [k, enc] of Object.entries(raw)) {
            try {
                const pw = decryptSecret(enc, key);
                if (typeof pw === "string" && pw.length > 0) {
                    savedPasswords.set(keyOf(k), pw);
                }
            } catch {
                // Skip corrupted or mismatched entry
            }
        }
        console.log(`[STORE] Loaded ${savedPasswords.size} cached bot credential(s) from ${DATA_DIR}`);
    } catch (error) {
        console.error(`[STORE] Failed to load ${BOT_SECRETS_FILE}: ${error.message}`);
    }
}

function savePasswordsToDisk() {
    try {
        const key = getOrCreateSecretsKey();
        const payload = {};
        for (const [k, pw] of savedPasswords.entries()) {
            payload[k] = encryptSecret(pw, key);
        }
        const tmpFile = `${BOT_SECRETS_FILE}.tmp`;
        fs.writeFileSync(tmpFile, JSON.stringify(payload, null, 2) + "\n", {
            encoding: "utf8",
            mode: 0o600,
        });
        fs.renameSync(tmpFile, BOT_SECRETS_FILE);
    } catch (error) {
        console.error(`[STORE] Failed to save ${BOT_SECRETS_FILE}: ${error.message}`);
    }
}

function resolvePassword(username, providedPassword, remember = true) {
    const key = keyOf(username);
    if (typeof providedPassword === "string" && providedPassword.length > 0) {
        runtimePasswords.set(key, providedPassword);
        if (remember !== false) {
            savedPasswords.set(key, providedPassword);
            savePasswordsToDisk();
        }
        return providedPassword;
    }

    if (runtimePasswords.has(key)) {
        return runtimePasswords.get(key);
    }

    if (savedPasswords.has(key)) {
        return savedPasswords.get(key);
    }

    return getEnvPassword(username);
}

function hasAvailablePassword(username) {
    const key = keyOf(username);
    return (
        runtimePasswords.has(key) ||
        savedPasswords.has(key) ||
        getEnvPassword(username) !== null
    );
}

function writeJsonAtomic(filePath, data) {
    const tmpFile = `${filePath}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2) + "\n", "utf8");
    fs.renameSync(tmpFile, filePath);
}

// NETWORK INTERFACE SCANNER
function isIgnoredInterfaceName(name) {
    const lower = String(name || "").toLowerCase();
    return (
        lower === "docker0" ||
        lower.startsWith("veth") ||
        lower.startsWith("br-") ||
        lower.includes("tailscale") ||
        lower.startsWith("utun") ||
        lower.startsWith("wg") ||
        lower.startsWith("tun") ||
        lower.startsWith("tap") ||
        lower.includes("vethernet (wsl)") ||
        lower.includes("dockernat")
    );
}

function isCgnatIp(ip) {
    const parts = String(ip || "").split(".").map(Number);
    return (
        parts.length === 4 &&
        parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) &&
        parts[0] === 100 &&
        parts[1] >= 64 &&
        parts[1] <= 127
    );
}

function isIgnoredAutoIp(ip) {
    return (
        ip.startsWith("127.") ||
        ip.startsWith("172.17.") ||
        ip.startsWith("169.254.") ||
        isCgnatIp(ip)
    );
}

function scanBindIps() {
    const merged = [];
    const meta = new Map();
    const seen = new Set();

    // 1. Add explicitly configured BIND_IPS from .env first
    for (const ip of ENV_BIND_IPS) {
        if (seen.has(ip)) continue;
        seen.add(ip);
        merged.push(ip);
        meta.set(ip, { source: "env", label: ".env" });
    }

    // 2. Scan active outbound IPv4 host interfaces via os.networkInterfaces()
    const interfaces = os.networkInterfaces();
    const detected = [];

    for (const [ifaceName, addresses] of Object.entries(interfaces)) {
        if (!Array.isArray(addresses) || isIgnoredInterfaceName(ifaceName)) {
            continue;
        }
        for (const info of addresses) {
            const isIpv4 = info && (info.family === "IPv4" || info.family === 4);
            if (!isIpv4 || info.internal) continue;

            const ip = String(info.address || "").trim();
            if (!ip || isIgnoredAutoIp(ip)) continue;

            detected.push({ ip, ifaceName });
            if (!seen.has(ip)) {
                seen.add(ip);
                merged.push(ip);
                meta.set(ip, {
                    source: "auto",
                    label: ifaceName,
                });
            }
        }
    }

    // 3. Fallback to 0.0.0.0 if nothing configured or detected
    if (merged.length === 0) {
        merged.push("0.0.0.0");
        meta.set("0.0.0.0", { source: "fallback", label: "Default route" });
    }

    activeBindIps = merged;
    bindIpMeta = meta;
    return {
        bindIps: [...activeBindIps],
        detectedCount: detected.length,
    };
}

// HOST SYSTEM METRICS (CPU / RAM / LOAD)
let lastCpuTotals = null;
let cachedCpuPercent = 0;

function sampleCpuTotals() {
    const cpus = os.cpus();
    let idle = 0;
    let total = 0;
    for (const cpu of cpus) {
        const times = cpu.times || {};
        idle += times.idle || 0;
        total +=
            (times.user || 0) +
            (times.nice || 0) +
            (times.sys || 0) +
            (times.idle || 0) +
            (times.irq || 0);
    }
    return { idle, total, count: cpus.length };
}

function updateCpuPercent() {
    const current = sampleCpuTotals();
    if (lastCpuTotals && current.total > lastCpuTotals.total) {
        const idleDiff = current.idle - lastCpuTotals.idle;
        const totalDiff = current.total - lastCpuTotals.total;
        const usage = Math.max(0, Math.min(100, Math.round((1 - idleDiff / totalDiff) * 100)));
        cachedCpuPercent = usage;
    }
    lastCpuTotals = current;
}

lastCpuTotals = sampleCpuTotals();

function getHostMetrics() {
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedMem = Math.max(0, totalMem - freeMem);
    const loadAvg = os.loadavg();
    return {
        cpuPercent: cachedCpuPercent,
        cpuCores: os.cpus().length,
        loadAvg1m: Number((loadAvg[0] || 0).toFixed(2)),
        memUsedBytes: usedMem,
        memTotalBytes: totalMem,
        memUsedGb: Number((usedMem / 1024 ** 3).toFixed(1)),
        memTotalGb: Number((totalMem / 1024 ** 3).toFixed(1)),
        memPercent: totalMem > 0 ? Math.round((usedMem / totalMem) * 100) : 0,
    };
}

// SESSION AUTH & BRUTE-FORCE PROTECTION
function parseCookies(cookieHeader) {
    const out = {};
    if (!cookieHeader || typeof cookieHeader !== "string") return out;

    for (const part of cookieHeader.split(";")) {
        const idx = part.indexOf("=");
        if (idx === -1) continue;
        const name = part.slice(0, idx).trim();
        const val = part.slice(idx + 1).trim();
        if (name) {
            try {
                out[name] = decodeURIComponent(val);
            } catch {
                out[name] = val;
            }
        }
    }
    return out;
}

function signSessionToken(username) {
    const now = Date.now();
    const payload = {
        u: username,
        iat: now,
        exp: now + SESSION_TTL_MS,
    };
    const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    const sig = crypto
        .createHmac("sha256", SESSION_SECRET)
        .update(payloadB64)
        .digest("hex");
    return `${payloadB64}.${sig}`;
}

function verifySessionToken(token) {
    if (!token || typeof token !== "string") return null;
    const dotIdx = token.indexOf(".");
    if (dotIdx === -1) return null;

    const payloadB64 = token.slice(0, dotIdx);
    const sigHex = token.slice(dotIdx + 1);
    if (!payloadB64 || !sigHex) return null;

    const expectedHex = crypto
        .createHmac("sha256", SESSION_SECRET)
        .update(payloadB64)
        .digest("hex");

    const sigBuf = Buffer.from(sigHex, "utf8");
    const expectedBuf = Buffer.from(expectedHex, "utf8");
    if (sigBuf.length !== expectedBuf.length) return null;
    if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;

    try {
        const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
        if (!payload || typeof payload.exp !== "number" || payload.exp <= Date.now()) {
            return null;
        }
        return payload;
    } catch {
        return null;
    }
}

function getAuthenticatedSession(req) {
    const cookies = parseCookies(req.headers.cookie);
    return verifySessionToken(cookies[SESSION_COOKIE_NAME]);
}

function buildSessionCookie(req, token, maxAgeSec) {
    const isHttps =
        Boolean(req.secure) ||
        String(req.headers["x-forwarded-proto"] || "").toLowerCase() === "https";
    const parts = [
        `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
        "HttpOnly",
        "SameSite=Strict",
        "Path=/",
        `Max-Age=${maxAgeSec}`,
    ];
    if (isHttps) parts.push("Secure");
    return parts.join("; ");
}

function getClientIp(req) {
    // Use socket remoteAddress directly so spoofed X-Forwarded-For headers cannot bypass login lockout
    const raw = req.socket?.remoteAddress || "unknown";
    return raw.startsWith("::ffff:") ? raw.slice(7) : raw;
}

function pruneLoginAttempts(now = Date.now()) {
    for (const [ip, rec] of loginAttempts.entries()) {
        if (!rec || (rec.lockedUntil > 0 && rec.lockedUntil <= now)) {
            loginAttempts.delete(ip);
        }
    }
    while (loginAttempts.size > 5000) {
        const oldestKey = loginAttempts.keys().next().value;
        if (oldestKey === undefined) break;
        loginAttempts.delete(oldestKey);
    }
}

// PERSISTENCE: /data/settings.json
function loadSettings() {
    const envPort = parsePort(ENV_DEFAULT_MC_PORT_RAW);
    const tpaInit = normalizeTrustList(ENV_TPA_TRUST_LIST);
    const tpahereInit = normalizeTrustList(ENV_TPAHERE_TRUST_LIST);

    const envDefaults = {
        defaultMcHost: ENV_DEFAULT_MC_HOST,
        defaultMcPort: envPort !== null && !Number.isNaN(envPort) ? envPort : null,
        mcVersion: ENV_MC_VERSION,
        botSkin: ENV_BOT_SKIN,
        maxBotsPerIp: ENV_MAX_BOTS_PER_IP,
        tpaTrustList: tpaInit.error ? [] : tpaInit.list,
        tpahereTrustList: tpahereInit.error ? [] : tpahereInit.list,
        reservedIps: [...ENV_RESERVED_IPS],
        botTpaPermissions: {},
    };

    if (fs.existsSync(SETTINGS_FILE)) {
        try {
            const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8"));
            const host = typeof raw?.defaultMcHost === "string" ? raw.defaultMcHost.trim() : "";
            const port = parsePort(raw?.defaultMcPort);
            const parsedMaxBots = parseMaxBotsPerIp(raw?.maxBotsPerIp);
            const tpa =
                typeof raw?.tpaTrustList === "string" || Array.isArray(raw?.tpaTrustList)
                    ? normalizeTrustList(raw.tpaTrustList)
                    : { list: envDefaults.tpaTrustList };
            const tpahere =
                typeof raw?.tpahereTrustList === "string" || Array.isArray(raw?.tpahereTrustList)
                    ? normalizeTrustList(raw.tpahereTrustList)
                    : { list: envDefaults.tpahereTrustList };
            const perBotParsed = normalizeBotTpaPermissions(raw?.botTpaPermissions);
            const reservedIps = Array.isArray(raw?.reservedIps)
                ? [
                      ...new Set(
                          raw.reservedIps
                              .filter((ip) => typeof ip === "string")
                              .map((ip) => ip.trim())
                              .filter(Boolean)
                      ),
                  ]
                : [...ENV_RESERVED_IPS];

            settings = {
                defaultMcHost: host,
                defaultMcPort: port !== null && !Number.isNaN(port) ? port : null,
                mcVersion:
                    typeof raw?.mcVersion === "string" && raw.mcVersion.trim()
                        ? raw.mcVersion.trim()
                        : envDefaults.mcVersion,
                botSkin:
                    typeof raw?.botSkin === "string" && SKIN_REGEX.test(raw.botSkin.trim())
                        ? raw.botSkin.trim()
                        : SKIN_REGEX.test(envDefaults.botSkin)
                        ? envDefaults.botSkin
                        : "",
                maxBotsPerIp:
                    parsedMaxBots !== null && !Number.isNaN(parsedMaxBots)
                        ? parsedMaxBots
                        : ENV_MAX_BOTS_PER_IP,
                tpaTrustList: tpa.error ? [] : tpa.list,
                tpahereTrustList: tpahere.error ? [] : tpahere.list,
                reservedIps,
                botTpaPermissions: perBotParsed.error ? {} : perBotParsed.map,
            };
            return;
        } catch (error) {
            console.error(`[STORE] Failed to load ${SETTINGS_FILE}: ${error.message}`);
        }
    }

    settings = envDefaults;
    writeJsonAtomic(SETTINGS_FILE, settings);
}

function saveSettingsToDisk() {
    writeJsonAtomic(SETTINGS_FILE, settings);
}

// PERSISTENCE: /data/saved-bots.json
function loadSavedBots() {
    if (!fs.existsSync(SAVED_BOTS_FILE)) {
        saveBotsToDisk();
        return;
    }

    try {
        const raw = fs.readFileSync(SAVED_BOTS_FILE, "utf8");
        const parsed = JSON.parse(raw);
        const list = Array.isArray(parsed)
            ? parsed
            : Array.isArray(parsed?.bots)
            ? parsed.bots
            : [];

        for (const entry of list) {
            if (!entry || typeof entry.username !== "string") continue;
            const username = entry.username.trim();
            if (!USERNAME_REGEX.test(username)) continue;

            const bindIp =
                typeof entry.bindIp === "string" && entry.bindIp.trim()
                    ? entry.bindIp.trim()
                    : activeBindIps[0] || "0.0.0.0";

            const serverHost =
                typeof entry.serverHost === "string" && entry.serverHost.trim()
                    ? entry.serverHost.trim()
                    : settings.defaultMcHost || "";

            const parsedPort = parsePort(entry.serverPort);
            const serverPort =
                parsedPort !== null && !Number.isNaN(parsedPort)
                    ? parsedPort
                    : settings.defaultMcPort || null;

            bots.set(
                keyOf(username),
                createBotRecord(username, serverHost, serverPort, bindIp, entry)
            );
        }

        console.log(`[STORE] Loaded ${bots.size} saved bot(s) from ${SAVED_BOTS_FILE}`);
    } catch (error) {
        console.error(`[STORE] Failed to load ${SAVED_BOTS_FILE}: ${error.message}`);
    }
}

function saveBotsToDisk() {
    const payload = Array.from(bots.values()).map((bot) => ({
        username: bot.username,
        auth: bot.auth === "microsoft" ? "microsoft" : "offline",
        serverHost: bot.serverHost,
        serverPort: bot.serverPort,
        bindIp: bot.bindIp,
        createdAt: bot.createdAt,
        updatedAt: bot.updatedAt,
    }));

    writeJsonAtomic(SAVED_BOTS_FILE, payload);
}

function createBotRecord(username, serverHost, serverPort, bindIp, existing = {}) {
    const now = new Date().toISOString();
    const auth = existing.auth === "microsoft" ? "microsoft" : "offline";
    return {
        username,
        auth,
        serverHost,
        serverPort,
        bindIp,
        status: "Stopped",
        lastError: null,
        ping: null,
        pid: null,
        startedAt: null,
        createdAt: existing.createdAt || now,
        updatedAt: existing.updatedAt || now,
        process: null,
        stopping: false,
        logs: [],
        logSeq: 0,
        logSubscribers: new Set(),
    };
}

// SERVER TARGET RESOLUTION
function resolveServerForBot(body = {}, existingBot = null) {
    const mode = typeof body.serverMode === "string" ? body.serverMode.trim().toLowerCase() : "";
    const hasCustomHost = typeof body.serverHost === "string" && body.serverHost.trim().length > 0;
    const hasCustomPort =
        body.serverPort !== undefined &&
        body.serverPort !== null &&
        String(body.serverPort).trim().length > 0;

    if (mode === "custom" || hasCustomHost || hasCustomPort) {
        return validateServerTarget(body.serverHost, body.serverPort);
    }

    if (mode === "default" || !existingBot) {
        if (!settings.defaultMcHost || !settings.defaultMcPort) {
            return {
                error: "Default server is not configured. Set Default Server Host & Port at the top or choose Custom Server.",
            };
        }
        return {
            serverHost: settings.defaultMcHost,
            serverPort: settings.defaultMcPort,
        };
    }

    if (existingBot.serverHost && existingBot.serverPort) {
        return validateServerTarget(existingBot.serverHost, existingBot.serverPort);
    }

    if (settings.defaultMcHost && settings.defaultMcPort) {
        return {
            serverHost: settings.defaultMcHost,
            serverPort: settings.defaultMcPort,
        };
    }

    return {
        error: "No server host/port assigned to this bot and no Default Server configured.",
    };
}

// IP CAPACITY & ROUTING
function isIpReserved(ip) {
    return Array.isArray(settings.reservedIps) && settings.reservedIps.includes(ip);
}

function getIpUsage() {
    const counts = new Map();
    for (const ip of activeBindIps) {
        counts.set(ip, 0);
    }

    for (const bot of bots.values()) {
        if (bot.process && !bot.stopping) {
            counts.set(bot.bindIp, (counts.get(bot.bindIp) || 0) + 1);
        }
    }

    const limit = getActiveMaxBotsPerIp();
    const isUnlimited = limit === 0;

    return activeBindIps.map((ip) => {
        const active = counts.get(ip) || 0;
        const meta = bindIpMeta.get(ip) || { source: "env", label: "" };
        return {
            ip,
            label: meta.label || "",
            source: meta.source || "env",
            reserved: isIpReserved(ip),
            active,
            max: limit,
            unlimited: isUnlimited,
            full: !isUnlimited && active >= limit,
        };
    });
}

function selectTargetIp(requestedIp) {
    const usage = getIpUsage();
    const limit = getActiveMaxBotsPerIp();
    const isUnlimited = limit === 0;
    const normalized = typeof requestedIp === "string" ? requestedIp.trim() : "";

    if (!normalized || normalized.toLowerCase() === "auto" || normalized.startsWith("Auto-Assign")) {
        const available = usage
            .filter((entry) => !entry.reserved && (isUnlimited || entry.active < entry.max))
            .sort((a, b) => a.active - b.active);

        if (available.length === 0) {
            const hasReservedFree = usage.some(
                (entry) => entry.reserved && (isUnlimited || entry.active < entry.max)
            );
            return {
                error: hasReservedFree
                    ? `All non-reserved IPs are at maximum capacity (${limit}/${limit}). Unlock a reserved IP or pick one manually.`
                    : `All configured/detected IPs are at maximum capacity (${limit}/${limit} bots).`,
                statusCode: 409,
            };
        }

        return { ip: available[0].ip };
    }

    const match = usage.find((entry) => entry.ip === normalized);
    if (!match) {
        return {
            error: `Bind IP "${normalized}" is not in available IPs (${activeBindIps.join(", ")}). Try Rescan IPs or Auto-Assign.`,
            statusCode: 400,
        };
    }

    if (!isUnlimited && match.active >= match.max) {
        return {
            error: `IP ${match.ip} has reached its limit (${match.active}/${match.max} bots). Choose another IP or Auto-Assign.`,
            statusCode: 409,
        };
    }

    return { ip: match.ip };
}

// SERIALIZATION & SSE BROADCAST
function serializeBot(bot) {
    return {
        username: bot.username,
        auth: bot.auth || "offline",
        serverHost: bot.serverHost,
        serverPort: bot.serverPort,
        bindIp: bot.bindIp,
        status: bot.status,
        lastError: bot.lastError,
        ping: bot.ping,
        pid: bot.pid,
        startedAt: bot.startedAt,
        createdAt: bot.createdAt,
        updatedAt: bot.updatedAt,
        hasPassword: hasAvailablePassword(bot.username),
        isRunning: Boolean(bot.process && !bot.stopping),
    };
}

function getPublicState() {
    const list = Array.from(bots.values())
        .sort((a, b) => a.username.localeCompare(b.username))
        .map(serializeBot);

    return {
        config: {
            maxBotsPerIp: getActiveMaxBotsPerIp(),
            bindIps: [...activeBindIps],
        },
        maxBotsPerIp: getActiveMaxBotsPerIp(),
        settings: cloneSettings(),
        ipUsage: getIpUsage(),
        hostMetrics: getHostMetrics(),
        bots: list,
    };
}

function broadcastState() {
    if (stateSubscribers.size === 0) return;

    const payload = JSON.stringify({
        config: {
            maxBotsPerIp: getActiveMaxBotsPerIp(),
            bindIps: [...activeBindIps],
        },
        maxBotsPerIp: getActiveMaxBotsPerIp(),
        settings: cloneSettings(),
        ipUsage: getIpUsage(),
        hostMetrics: getHostMetrics(),
        bots: Array.from(bots.values())
            .sort((a, b) => a.username.localeCompare(b.username))
            .map(serializeBot),
    });

    for (const res of stateSubscribers) {
        try {
            res.write(`event: state\ndata: ${payload}\n\n`);
        } catch {
            stateSubscribers.delete(res);
        }
    }
}

function appendLog(bot, stream, text) {
    const clean = stripAnsi(text).replace(/\r$/, "");
    if (!clean) return;

    const entry = {
        id: ++bot.logSeq,
        ts: new Date().toISOString(),
        stream,
        text: clean,
    };

    bot.logs.push(entry);
    if (bot.logs.length > MAX_LOG_LINES) {
        bot.logs.shift();
    }

    if (bot.logSubscribers.size > 0) {
        const data = JSON.stringify(entry);
        for (const res of bot.logSubscribers) {
            try {
                res.write(`event: log\ndata: ${data}\n\n`);
            } catch {
                bot.logSubscribers.delete(res);
            }
        }
    }
}

function attachLineStream(stream, bot, streamName) {
    if (!stream) return;
    let buffer = "";

    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
        buffer += chunk;
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || "";
        for (const line of lines) {
            appendLog(bot, streamName, line);
        }
    });

    stream.on("end", () => {
        if (buffer) {
            appendLog(bot, streamName, buffer);
            buffer = "";
        }
    });
}

// PROCESS MANAGEMENT
function spawnBotWorker(bot, password) {
    if (bot.process) {
        throw new Error(`Bot ${bot.username} already has an active process.`);
    }

    bot.stopping = false;
    bot.status = "Connecting";
    bot.lastError = null;
    bot.startedAt = new Date().toISOString();
    bot.updatedAt = bot.startedAt;

    const botAuth = bot.auth === "microsoft" ? "microsoft" : "offline";
    appendLog(
        bot,
        "system",
        `[MANAGER] Launching ${bot.username} -> ${bot.serverHost}:${bot.serverPort} (MC ${settings.mcVersion}, ${botAuth}) via ${bot.bindIp}`
    );

    const effectiveTpa = getEffectiveTpaLists(bot.username);
    const childEnv = {
        PATH: process.env.PATH || "",
        NODE_ENV: process.env.NODE_ENV || "production",
        HOME: process.env.HOME || "",
        USERPROFILE: process.env.USERPROFILE || "",
        SYSTEMROOT: process.env.SYSTEMROOT || "",
        COMSPEC: process.env.COMSPEC || "",
        TMP: process.env.TMP || "",
        TEMP: process.env.TEMP || "",
        TMPDIR: process.env.TMPDIR || "",
        LANG: process.env.LANG || "",
        TZ: process.env.TZ || "",
        BOT_USERNAME: bot.username,
        BOT_AUTH: botAuth,
        BOT_PASSWORD: botAuth === "microsoft" ? "" : password,
        BIND_IP: bot.bindIp,
        MC_HOST: bot.serverHost,
        MC_PORT: String(bot.serverPort),
        MC_VERSION: settings.mcVersion,
        BOT_SKIN: settings.botSkin || "",
        TPA_TRUST_LIST: effectiveTpa.tpaList.join(", "),
        TPAHERE_TRUST_LIST: effectiveTpa.tpahereList.join(", "),
        DATA_DIR,
    };

    const child = spawn(process.execPath, [WORKER_PATH], {
        env: childEnv,
        stdio: ["ignore", "pipe", "pipe", "ipc"],
    });

    bot.process = child;
    bot.pid = child.pid || null;

    attachLineStream(child.stdout, bot, "stdout");
    attachLineStream(child.stderr, bot, "stderr");

    child.on("message", (msg) => {
        if (bot.process !== child || !msg || typeof msg !== "object") return;
        if (msg.type === "status") {
            if (bot.stopping) return;
            const validStatuses = new Set(["Online", "Connecting", "Stopped", "Error"]);
            if (validStatuses.has(msg.status)) {
                bot.status = msg.status;
                if (msg.status !== "Online") bot.ping = null;
                bot.lastError = msg.status === "Error" ? msg.detail || "Bot error" : null;
                broadcastState();
            }
        } else if (msg.type === "metrics") {
            if (bot.stopping) return;
            const nextPing = Number.isFinite(msg.ping) ? msg.ping : null;
            if (bot.ping !== nextPing) {
                bot.ping = nextPing;
                broadcastState();
            }
        }
    });

    child.on("error", (error) => {
        if (bot.process !== child) return;
        appendLog(bot, "stderr", `[MANAGER] Process error: ${error.message}`);
        bot.status = "Error";
        bot.ping = null;
        bot.lastError = error.message;
        bot.process = null;
        bot.pid = null;
        broadcastState();
    });

    child.on("exit", (code, signal) => {
        if (bot.process !== child) return;

        const wasStopping = bot.stopping;
        bot.process = null;
        bot.pid = null;
        bot.ping = null;
        bot.stopping = false;

        if (wasStopping || code === 0) {
            bot.status = "Stopped";
            bot.lastError = null;
            appendLog(
                bot,
                "system",
                `[MANAGER] ${bot.username} stopped (${signal || `exit ${code}`}).`
            );
        } else {
            bot.status = "Error";
            bot.lastError = `Process exited unexpectedly (code ${code ?? "null"}, signal ${signal ?? "none"})`;
            appendLog(bot, "stderr", `[MANAGER] ${bot.lastError}`);
        }

        broadcastState();
    });

    saveBotsToDisk();
    broadcastState();
}

function stopBotWorker(bot) {
    return new Promise((resolve) => {
        const child = bot.process;
        if (!child) {
            bot.stopping = false;
            bot.status = "Stopped";
            bot.pid = null;
            broadcastState();
            resolve();
            return;
        }

        bot.stopping = true;
        appendLog(bot, "system", `[MANAGER] Stopping ${bot.username}...`);

        let settled = false;
        const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(killTimer);
            resolve();
        };

        child.once("exit", finish);

        const killTimer = setTimeout(() => {
            if (bot.process === child) {
                appendLog(
                    bot,
                    "system",
                    `[MANAGER] Force killing ${bot.username} (SIGKILL)...`
                );
                try {
                    child.kill("SIGKILL");
                } catch {}
            }
            setTimeout(finish, 300);
        }, 5000);

        try {
            child.kill("SIGTERM");
        } catch {
            finish();
        }
    });
}

// EXPRESS APP & SESSION AUTH
const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "64kb" }));

app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
    );
    if (req.path === "/login" || req.path.startsWith("/api/")) {
        res.setHeader("Cache-Control", "no-store");
    }
    next();
});

// Public auth routes + shared stylesheet and script for login page
app.get("/styles.css", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "styles.css"));
});

app.get("/login.js", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "login.js"));
});

app.get("/login", (req, res) => {
    if (getAuthenticatedSession(req)) {
        return res.redirect("/");
    }
    return res.sendFile(path.join(__dirname, "public", "login.html"));
});

app.post("/api/auth/login", (req, res) => {
    const clientIp = getClientIp(req);
    const now = Date.now();
    pruneLoginAttempts(now);
    const record = loginAttempts.get(clientIp);

    if (record && record.lockedUntil > now) {
        const retryAfterSec = Math.ceil((record.lockedUntil - now) / 1000);
        res.setHeader("Retry-After", String(retryAfterSec));
        return res.status(429).json({
            error: `Too many failed login attempts. Locked out for ${retryAfterSec}s.`,
            retryAfterSeconds: retryAfterSec,
        });
    }

    const username = typeof req.body?.username === "string" ? req.body.username.trim() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";

    if (!safeEqual(username, ADMIN_USER) || !safeEqual(password, EFFECTIVE_ADMIN_PASS)) {
        const nextFailures = (record && record.lockedUntil <= now ? record.failures : 0) + 1;

        if (nextFailures >= MAX_FAILED_LOGINS) {
            const lockedUntil = now + LOGIN_LOCKOUT_MS;
            loginAttempts.set(clientIp, { failures: nextFailures, lockedUntil });
            const retryAfterSec = Math.ceil(LOGIN_LOCKOUT_MS / 1000);
            res.setHeader("Retry-After", String(retryAfterSec));
            return res.status(429).json({
                error: "Too many failed login attempts. Locked out for 5 minutes.",
                retryAfterSeconds: retryAfterSec,
            });
        }

        loginAttempts.set(clientIp, { failures: nextFailures, lockedUntil: 0 });
        return res.status(401).json({
            error: `Invalid username or password (${MAX_FAILED_LOGINS - nextFailures} attempt(s) left before 5m lockout).`,
        });
    }

    loginAttempts.delete(clientIp);
    const token = signSessionToken(ADMIN_USER);
    res.setHeader("Set-Cookie", buildSessionCookie(req, token, Math.floor(SESSION_TTL_MS / 1000)));
    return res.json({ ok: true, username: ADMIN_USER });
});

app.post("/api/auth/logout", (req, res) => {
    res.setHeader("Set-Cookie", buildSessionCookie(req, "", 0));
    return res.json({ ok: true });
});

// Require valid signed session cookie for all other routes
app.use((req, res, next) => {
    const session = getAuthenticatedSession(req);
    if (session) {
        req.session = session;
        return next();
    }

    if (req.path.startsWith("/api/")) {
        return res.status(401).json({ error: "Authentication required." });
    }

    return res.redirect("/login");
});

app.use(express.static(path.join(__dirname, "public")));

// API ROUTES
app.get("/api/state", (req, res) => {
    res.json(getPublicState());
});

app.get("/api/status", (req, res) => {
    res.json(getPublicState());
});

app.post("/api/ips/rescan", (req, res) => {
    const scanResult = scanBindIps();
    broadcastState();
    return res.json({
        bindIps: scanResult.bindIps,
        detectedCount: scanResult.detectedCount,
        ipUsage: getIpUsage(),
    });
});

app.post("/api/ips/reserve", (req, res) => {
    const ip = typeof req.body?.ip === "string" ? req.body.ip.trim() : "";
    if (!ip || !net.isIPv4(ip)) {
        return res.status(400).json({ error: "A valid IPv4 address is required." });
    }

    const currentlyReserved = isIpReserved(ip);
    const nextReserved =
        typeof req.body?.reserved === "boolean" ? req.body.reserved : !currentlyReserved;

    const currentSet = new Set(Array.isArray(settings.reservedIps) ? settings.reservedIps : []);
    if (nextReserved) {
        currentSet.add(ip);
    } else {
        currentSet.delete(ip);
    }

    settings = {
        ...settings,
        reservedIps: Array.from(currentSet),
    };
    saveSettingsToDisk();
    broadcastState();

    return res.json({
        ip,
        reserved: nextReserved,
        reservedIps: [...settings.reservedIps],
        ipUsage: getIpUsage(),
    });
});

app.put("/api/settings", (req, res) => {
    const body = req.body || {};
    const nextSettings = cloneSettings();
    let tpaChanged = false;

    // Default Server Settings
    if ("defaultMcHost" in body || "defaultMcPort" in body) {
        const rawHost =
            typeof body.defaultMcHost === "string" ? body.defaultMcHost.trim() : "";
        const rawPort = body.defaultMcPort;

        if (!rawHost && (rawPort === undefined || rawPort === null || String(rawPort).trim() === "")) {
            nextSettings.defaultMcHost = "";
            nextSettings.defaultMcPort = null;
        } else {
            const validated = validateServerTarget(rawHost, rawPort);
            if (validated.error) {
                return res.status(400).json({ error: validated.error });
            }
            nextSettings.defaultMcHost = validated.serverHost;
            nextSettings.defaultMcPort = validated.serverPort;
        }
    }

    // MC Version
    if ("mcVersion" in body) {
        const ver = typeof body.mcVersion === "string" ? body.mcVersion.trim() : "";
        if (!ver || !VERSION_REGEX.test(ver)) {
            return res.status(400).json({
                error: "Minecraft version must be 1–32 valid characters (e.g. 1.21.4).",
            });
        }
        nextSettings.mcVersion = ver;
    }

    // Bot Skin
    if ("botSkin" in body) {
        const skin = typeof body.botSkin === "string" ? body.botSkin.trim() : "";
        if (skin.length > 0 && !SKIN_REGEX.test(skin)) {
            return res.status(400).json({
                error: "Bot skin must be 1–64 safe characters (letters, numbers, _, ., -).",
            });
        }
        nextSettings.botSkin = skin;
    }

    // Max Bots Per IP (0 = Unlimited)
    if ("maxBotsPerIp" in body) {
        const parsedMax = parseMaxBotsPerIp(body.maxBotsPerIp);
        if (parsedMax === null || Number.isNaN(parsedMax) || parsedMax < 0) {
            return res.status(400).json({
                error: "Max Bots per IP must be a whole number >= 0 (0 = Unlimited).",
            });
        }
        nextSettings.maxBotsPerIp = parsedMax;
    }

    // Global TPA Trust List
    if ("tpaTrustList" in body) {
        const parsedTpa = normalizeTrustList(body.tpaTrustList);
        if (parsedTpa.error) {
            return res.status(400).json({ error: parsedTpa.error });
        }
        nextSettings.tpaTrustList = parsedTpa.list;
        tpaChanged = true;
    }

    // Global TPA-HERE Trust List
    if ("tpahereTrustList" in body) {
        const parsedTpahere = normalizeTrustList(body.tpahereTrustList);
        if (parsedTpahere.error) {
            return res.status(400).json({ error: parsedTpahere.error });
        }
        nextSettings.tpahereTrustList = parsedTpahere.list;
        tpaChanged = true;
    }

    // Per-Bot TPA Permissions
    if ("botTpaPermissions" in body) {
        const parsedPerBot = normalizeBotTpaPermissions(body.botTpaPermissions);
        if (parsedPerBot.error) {
            return res.status(400).json({ error: parsedPerBot.error });
        }
        nextSettings.botTpaPermissions = parsedPerBot.map;
        tpaChanged = true;
    }

    // Reserved IPs (e.g. ZenithProxy)
    if ("reservedIps" in body) {
        if (!Array.isArray(body.reservedIps)) {
            return res.status(400).json({ error: "reservedIps must be an array of IP strings." });
        }
        nextSettings.reservedIps = [
            ...new Set(
                body.reservedIps
                    .filter((ip) => typeof ip === "string")
                    .map((ip) => ip.trim())
                    .filter(Boolean)
            ),
        ];
    }

    settings = nextSettings;
    saveSettingsToDisk();
    if (tpaChanged) {
        pushTpaListsToRunningBots();
    }
    broadcastState();

    return res.json({
        settings: cloneSettings(),
        maxBotsPerIp: getActiveMaxBotsPerIp(),
        ipUsage: getIpUsage(),
    });
});

app.post("/api/bots/:username/tpa", (req, res) => {
    const rawBotName = String(req.params.username || "").trim();
    if (!USERNAME_REGEX.test(rawBotName)) {
        return res.status(400).json({
            error: "Bot name must be 3–16 characters (letters, numbers, underscores only).",
        });
    }

    const bot = bots.get(keyOf(rawBotName));
    if (!bot) {
        return res.status(404).json({
            error: `Bot "${rawBotName}" was not found in saved-bots.json.`,
        });
    }

    const player = typeof req.body?.player === "string" ? req.body.player.trim() : "";
    if (!USERNAME_REGEX.test(player)) {
        return res.status(400).json({
            error: "Player username must be 3–16 characters (letters, numbers, underscores only).",
        });
    }

    const mode = typeof req.body?.mode === "string" ? req.body.mode.trim().toLowerCase() : "both";
    if (!["both", "tpa", "tpahere"].includes(mode)) {
        return res.status(400).json({ error: "Mode must be 'both', 'tpa', or 'tpahere'." });
    }

    const existingKey = findBotPermissionKey(bot.username);
    const current = getPerBotPermissions(bot.username);
    if (existingKey && existingKey !== bot.username) {
        delete settings.botTpaPermissions[existingKey];
    }

    const nextTpa =
        mode === "both" || mode === "tpa"
            ? mergeUniqueUsernames(current.tpa, [player])
            : current.tpa;
    const nextTpahere =
        mode === "both" || mode === "tpahere"
            ? mergeUniqueUsernames(current.tpahere, [player])
            : current.tpahere;

    settings.botTpaPermissions[bot.username] = {
        tpa: nextTpa,
        tpahere: nextTpahere,
    };

    saveSettingsToDisk();
    pushTpaListsToRunningBots(bot.username);
    broadcastState();

    return res.json({
        botUsername: bot.username,
        permissions: getPerBotPermissions(bot.username),
        effective: getEffectiveTpaLists(bot.username),
        settings: cloneSettings(),
    });
});

app.delete("/api/bots/:username/tpa", (req, res) => {
    const rawBotName = String(req.params.username || "").trim();
    if (!USERNAME_REGEX.test(rawBotName)) {
        return res.status(400).json({
            error: "Bot name must be 3–16 characters (letters, numbers, underscores only).",
        });
    }

    const bot = bots.get(keyOf(rawBotName));
    if (!bot) {
        return res.status(404).json({
            error: `Bot "${rawBotName}" was not found in saved-bots.json.`,
        });
    }

    const playerRaw =
        typeof req.body?.player === "string"
            ? req.body.player
            : typeof req.query?.player === "string"
            ? req.query.player
            : "";
    const player = playerRaw.trim();
    if (!USERNAME_REGEX.test(player)) {
        return res.status(400).json({
            error: "Player username must be 3–16 characters (letters, numbers, underscores only).",
        });
    }

    const listTypeRaw =
        typeof req.body?.listType === "string"
            ? req.body.listType
            : typeof req.query?.listType === "string"
            ? req.query.listType
            : "both";
    const listType = listTypeRaw.trim().toLowerCase();
    if (!["tpa", "tpahere", "both"].includes(listType)) {
        return res.status(400).json({ error: "listType must be 'tpa', 'tpahere', or 'both'." });
    }

    const existingKey = findBotPermissionKey(bot.username);
    const current = getPerBotPermissions(bot.username);
    if (existingKey && existingKey !== bot.username) {
        delete settings.botTpaPermissions[existingKey];
    }

    const playerLower = player.toLowerCase();
    const nextTpa =
        listType === "tpa" || listType === "both"
            ? current.tpa.filter((n) => n.toLowerCase() !== playerLower)
            : current.tpa;
    const nextTpahere =
        listType === "tpahere" || listType === "both"
            ? current.tpahere.filter((n) => n.toLowerCase() !== playerLower)
            : current.tpahere;

    if (nextTpa.length === 0 && nextTpahere.length === 0) {
        delete settings.botTpaPermissions[bot.username];
    } else {
        settings.botTpaPermissions[bot.username] = {
            tpa: nextTpa,
            tpahere: nextTpahere,
        };
    }

    saveSettingsToDisk();
    pushTpaListsToRunningBots(bot.username);
    broadcastState();

    return res.json({
        botUsername: bot.username,
        permissions: getPerBotPermissions(bot.username),
        effective: getEffectiveTpaLists(bot.username),
        settings: cloneSettings(),
    });
});

app.get("/api/events", (req, res) => {
    res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
    });

    res.write(`event: snapshot\ndata: ${JSON.stringify(getPublicState())}\n\n`);
    stateSubscribers.add(res);

    const keepalive = setInterval(() => {
        try {
            res.write(": keepalive\n\n");
        } catch {
            clearInterval(keepalive);
            stateSubscribers.delete(res);
        }
    }, 25000);

    req.on("close", () => {
        clearInterval(keepalive);
        stateSubscribers.delete(res);
    });
});

app.post("/api/bots/launch", (req, res) => {
    const username = typeof req.body?.username === "string" ? req.body.username.trim() : "";
    const passwordInput = typeof req.body?.password === "string" ? req.body.password : "";
    const requestedIp = typeof req.body?.bindIp === "string" ? req.body.bindIp.trim() : "";

    if (!USERNAME_REGEX.test(username)) {
        return res.status(400).json({
            error: "Bot Name must be 3–16 characters (letters, numbers, underscores only).",
        });
    }

    const key = keyOf(username);
    const existing = bots.get(key);

    if (existing && existing.process && !existing.stopping) {
        return res.status(409).json({
            error: `Bot "${existing.username}" is already running (${existing.status}). Stop or restart it instead.`,
        });
    }

    const targetServer = resolveServerForBot(req.body || {}, null);
    if (targetServer.error) {
        return res.status(400).json({ error: targetServer.error });
    }

    const authParsed = parseBotAuth(req.body?.auth, existing?.auth || "offline");
    if (authParsed.error) {
        return res.status(400).json({ error: authParsed.error });
    }
    const botAuth = authParsed.auth;

    const rememberPassword = req.body?.rememberPassword !== false;
    const password =
        botAuth === "microsoft" ? "" : resolvePassword(username, passwordInput, rememberPassword);
    if (botAuth === "offline" && !password) {
        return res.status(400).json({
            error: `Password is required for "${username}" (or set BOT_PASS_${username} in .env).`,
            code: "PASSWORD_REQUIRED",
        });
    }

    const ipSelection = selectTargetIp(requestedIp);
    if (ipSelection.error) {
        return res.status(ipSelection.statusCode || 409).json({
            error: ipSelection.error,
        });
    }

    const bot =
        existing ||
        createBotRecord(
            username,
            targetServer.serverHost,
            targetServer.serverPort,
            ipSelection.ip,
            { auth: botAuth }
        );
    bot.username = username;
    bot.auth = botAuth;
    bot.serverHost = targetServer.serverHost;
    bot.serverPort = targetServer.serverPort;
    bot.bindIp = ipSelection.ip;
    bot.updatedAt = new Date().toISOString();
    bots.set(key, bot);

    try {
        spawnBotWorker(bot, password);
    } catch (error) {
        return res.status(500).json({ error: error.message });
    }

    return res.status(201).json({
        bot: serializeBot(bot),
        ipUsage: getIpUsage(),
    });
});

app.post("/api/bots/launch-batch", (req, res) => {
    const prefix = typeof req.body?.prefix === "string" ? req.body.prefix.trim() : "";
    const count = parseInt(req.body?.count, 10);
    const passwordInput = typeof req.body?.password === "string" ? req.body.password : "";
    const requestedIp = typeof req.body?.bindIp === "string" ? req.body.bindIp.trim() : "";

    if (!prefix || !/^[A-Za-z0-9_]{1,13}$/.test(prefix)) {
        return res.status(400).json({
            error: "Batch Prefix must be 1–13 characters (letters, numbers, underscores only).",
        });
    }

    if (!Number.isInteger(count) || count < 1 || count > 10) {
        return res.status(400).json({
            error: "Batch count must be between 1 and 10.",
        });
    }

    const targetServer = resolveServerForBot(req.body || {}, null);
    if (targetServer.error) {
        return res.status(400).json({ error: targetServer.error });
    }

    // Generate candidate usernames (Prefix_01 .. Prefix_NN) that are not currently running
    const candidates = [];
    for (let idx = 1; candidates.length < count && idx <= 99; idx++) {
        const suffix = String(idx).padStart(2, "0");
        const username = `${prefix}_${suffix}`;
        if (!USERNAME_REGEX.test(username)) {
            return res.status(400).json({
                error: `Generated username "${username}" exceeds 16 characters.`,
            });
        }
        const existing = bots.get(keyOf(username));
        if (existing && existing.process && !existing.stopping) {
            continue;
        }
        candidates.push(username);
    }

    if (candidates.length < count) {
        return res.status(409).json({
            error: `Could not find ${count} available slots for prefix "${prefix}".`,
        });
    }

    // Check aggregate IP capacity before launching any bot
    const usage = getIpUsage();
    const limit = getActiveMaxBotsPerIp();
    const isUnlimited = limit === 0;
    const isAuto =
        !requestedIp ||
        requestedIp.toLowerCase() === "auto" ||
        requestedIp === "Auto-Assign";

    if (isAuto) {
        const nonReserved = usage.filter((item) => !item.reserved);
        if (nonReserved.length === 0) {
            return res.status(409).json({
                error: "All configured/detected IPs are currently reserved. Unlock an IP or pick one manually.",
            });
        }
        if (!isUnlimited) {
            const totalFree = nonReserved.reduce(
                (sum, item) => sum + Math.max(0, item.max - item.active),
                0
            );
            if (totalFree < count) {
                return res.status(409).json({
                    error: `Insufficient non-reserved capacity: requested ${count} bots, only ${totalFree} free slot(s) across Auto-Assign IPs.`,
                });
            }
        }
    } else {
        const target = usage.find((item) => item.ip === requestedIp);
        if (!target) {
            return res.status(400).json({
                error: `Bind IP "${requestedIp}" is not in available IPs (${activeBindIps.join(", ")}).`,
            });
        }
        if (!isUnlimited) {
            const freeOnIp = Math.max(0, target.max - target.active);
            if (freeOnIp < count) {
                return res.status(409).json({
                    error: `IP ${target.ip} only has ${freeOnIp} free slot(s) (${target.active}/${target.max} active).`,
                });
            }
        }
    }

    // Verify auth mode and passwords upfront
    const batchAuthParsed = parseBotAuth(req.body?.auth, "offline");
    if (batchAuthParsed.error) {
        return res.status(400).json({ error: batchAuthParsed.error });
    }
    const batchAuth = batchAuthParsed.auth;
    const rememberPassword = req.body?.rememberPassword !== false;
    const resolvedPasswords = [];
    for (const username of candidates) {
        const pw =
            batchAuth === "microsoft"
                ? ""
                : resolvePassword(username, passwordInput, rememberPassword);
        if (batchAuth === "offline" && !pw) {
            return res.status(400).json({
                error: `Password required for "${username}" (enter a password or set BOT_PASS_${username} in .env).`,
                code: "PASSWORD_REQUIRED",
            });
        }
        resolvedPasswords.push(pw);
    }

    const launched = [];
    for (let i = 0; i < candidates.length; i++) {
        const username = candidates[i];
        const password = resolvedPasswords[i];
        const ipSelection = selectTargetIp(requestedIp);
        if (ipSelection.error) {
            return res.status(ipSelection.statusCode || 409).json({
                error: ipSelection.error,
                launched,
            });
        }

        const key = keyOf(username);
        const existing = bots.get(key);
        const bot =
            existing ||
            createBotRecord(
                username,
                targetServer.serverHost,
                targetServer.serverPort,
                ipSelection.ip,
                { auth: batchAuth }
            );
        bot.username = username;
        bot.auth = batchAuth;
        bot.serverHost = targetServer.serverHost;
        bot.serverPort = targetServer.serverPort;
        bot.bindIp = ipSelection.ip;
        bot.updatedAt = new Date().toISOString();
        bots.set(key, bot);

        spawnBotWorker(bot, password);
        launched.push(serializeBot(bot));
    }

    return res.status(201).json({
        launched,
        ipUsage: getIpUsage(),
    });
});

app.post("/api/bots/start-all", (req, res) => {
    const started = [];
    const skipped = [];

    for (const bot of bots.values()) {
        if (bot.process && !bot.stopping) continue;

        const targetServer = resolveServerForBot({}, bot);
        if (targetServer.error) {
            skipped.push({ username: bot.username, reason: targetServer.error });
            continue;
        }

        const password = bot.auth === "microsoft" ? "" : resolvePassword(bot.username, "");
        if (bot.auth !== "microsoft" && !password) {
            skipped.push({ username: bot.username, reason: "Password required" });
            continue;
        }

        let ipSelection = selectTargetIp(bot.bindIp);
        if (ipSelection.error) {
            ipSelection = selectTargetIp("auto");
        }
        if (ipSelection.error) {
            skipped.push({ username: bot.username, reason: ipSelection.error });
            continue;
        }

        bot.serverHost = targetServer.serverHost;
        bot.serverPort = targetServer.serverPort;
        bot.bindIp = ipSelection.ip;
        bot.updatedAt = new Date().toISOString();

        try {
            spawnBotWorker(bot, password);
            started.push(bot.username);
        } catch (error) {
            skipped.push({ username: bot.username, reason: error.message });
        }
    }

    return res.json({
        started,
        skipped,
        ipUsage: getIpUsage(),
    });
});

app.post("/api/bots/stop-all", async (req, res) => {
    const running = Array.from(bots.values()).filter((bot) => bot.process && !bot.stopping);
    await Promise.all(running.map((bot) => stopBotWorker(bot)));

    return res.json({
        stopped: running.map((b) => b.username),
        ipUsage: getIpUsage(),
    });
});

app.post("/api/bots/restart-all", async (req, res) => {
    const running = Array.from(bots.values()).filter((bot) => bot.process && !bot.stopping);
    await Promise.all(running.map((bot) => stopBotWorker(bot)));

    const restarted = [];
    const skipped = [];

    for (const bot of running) {
        const targetServer = resolveServerForBot({}, bot);
        if (targetServer.error) {
            skipped.push({ username: bot.username, reason: targetServer.error });
            continue;
        }

        const password = bot.auth === "microsoft" ? "" : resolvePassword(bot.username, "");
        if (bot.auth !== "microsoft" && !password) {
            skipped.push({ username: bot.username, reason: "Password required" });
            continue;
        }

        const ipSelection = selectTargetIp(bot.bindIp);
        if (ipSelection.error) {
            skipped.push({ username: bot.username, reason: ipSelection.error });
            continue;
        }

        bot.serverHost = targetServer.serverHost;
        bot.serverPort = targetServer.serverPort;
        bot.bindIp = ipSelection.ip;
        bot.updatedAt = new Date().toISOString();

        try {
            spawnBotWorker(bot, password);
            restarted.push(bot.username);
        } catch (error) {
            skipped.push({ username: bot.username, reason: error.message });
        }
    }

    return res.json({
        restarted,
        skipped,
        ipUsage: getIpUsage(),
    });
});

app.post("/api/bots/:username/start", (req, res) => {
    const key = keyOf(req.params.username);
    const bot = bots.get(key);

    if (!bot) {
        return res.status(404).json({ error: "Bot not found." });
    }

    if (bot.process && !bot.stopping) {
        return res.status(409).json({
            error: `Bot "${bot.username}" is already active.`,
        });
    }

    const targetServer = resolveServerForBot(req.body || {}, bot);
    if (targetServer.error) {
        return res.status(400).json({ error: targetServer.error });
    }

    const authParsed = parseBotAuth(req.body?.auth, bot.auth || "offline");
    if (authParsed.error) {
        return res.status(400).json({ error: authParsed.error });
    }
    const nextAuth = authParsed.auth;

    const passwordInput = typeof req.body?.password === "string" ? req.body.password : "";
    const rememberPassword = req.body?.rememberPassword !== false;
    const password =
        nextAuth === "microsoft" ? "" : resolvePassword(bot.username, passwordInput, rememberPassword);
    if (nextAuth === "offline" && !password) {
        return res.status(400).json({
            error: `Password required to start "${bot.username}". Enter a password or set BOT_PASS_${bot.username} in .env.`,
            code: "PASSWORD_REQUIRED",
        });
    }

    const requestedIp =
        typeof req.body?.bindIp === "string" && req.body.bindIp.trim()
            ? req.body.bindIp.trim()
            : bot.bindIp;

    const ipSelection = selectTargetIp(requestedIp);
    if (ipSelection.error) {
        return res.status(ipSelection.statusCode || 409).json({
            error: ipSelection.error,
        });
    }

    bot.auth = nextAuth;
    bot.serverHost = targetServer.serverHost;
    bot.serverPort = targetServer.serverPort;
    bot.bindIp = ipSelection.ip;
    bot.updatedAt = new Date().toISOString();

    try {
        spawnBotWorker(bot, password);
    } catch (error) {
        return res.status(500).json({ error: error.message });
    }

    return res.json({
        bot: serializeBot(bot),
        ipUsage: getIpUsage(),
    });
});

app.post("/api/bots/:username/stop", async (req, res) => {
    const key = keyOf(req.params.username);
    const bot = bots.get(key);

    if (!bot) {
        return res.status(404).json({ error: "Bot not found." });
    }

    await stopBotWorker(bot);

    return res.json({
        bot: serializeBot(bot),
        ipUsage: getIpUsage(),
    });
});

app.post("/api/bots/:username/restart", async (req, res) => {
    const key = keyOf(req.params.username);
    const bot = bots.get(key);

    if (!bot) {
        return res.status(404).json({ error: "Bot not found." });
    }

    const targetServer = resolveServerForBot(req.body || {}, bot);
    if (targetServer.error) {
        return res.status(400).json({ error: targetServer.error });
    }

    const authParsed = parseBotAuth(req.body?.auth, bot.auth || "offline");
    if (authParsed.error) {
        return res.status(400).json({ error: authParsed.error });
    }
    const nextAuth = authParsed.auth;

    const passwordInput = typeof req.body?.password === "string" ? req.body.password : "";
    const rememberPassword = req.body?.rememberPassword !== false;
    const password =
        nextAuth === "microsoft" ? "" : resolvePassword(bot.username, passwordInput, rememberPassword);
    if (nextAuth === "offline" && !password) {
        return res.status(400).json({
            error: `Password required to restart "${bot.username}". Enter a password or set BOT_PASS_${bot.username} in .env.`,
            code: "PASSWORD_REQUIRED",
        });
    }

    await stopBotWorker(bot);

    const requestedIp =
        typeof req.body?.bindIp === "string" && req.body.bindIp.trim()
            ? req.body.bindIp.trim()
            : bot.bindIp;

    const ipSelection = selectTargetIp(requestedIp);
    if (ipSelection.error) {
        return res.status(ipSelection.statusCode || 409).json({
            error: ipSelection.error,
        });
    }

    bot.auth = nextAuth;
    bot.serverHost = targetServer.serverHost;
    bot.serverPort = targetServer.serverPort;
    bot.bindIp = ipSelection.ip;
    bot.updatedAt = new Date().toISOString();

    try {
        spawnBotWorker(bot, password);
    } catch (error) {
        return res.status(500).json({ error: error.message });
    }

    return res.json({
        bot: serializeBot(bot),
        ipUsage: getIpUsage(),
    });
});

app.post("/api/bots/chat-all", (req, res) => {
    const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
    if (!message || CONTROL_CHARS_REGEX.test(message) || message.length > MAX_CHAT_LENGTH) {
        return res.status(400).json({
            error: `Chat message must be 1–${MAX_CHAT_LENGTH} characters without line breaks or control characters.`,
        });
    }

    const onlineBots = Array.from(bots.values())
        .filter((bot) => bot.process && !bot.stopping && bot.status === "Online")
        .sort((a, b) => a.username.localeCompare(b.username));

    if (onlineBots.length === 0) {
        return res.status(409).json({ error: "No Online bots available to receive broadcast." });
    }

    const STAGGER_MS = 200;
    onlineBots.forEach((bot, index) => {
        const dispatch = () => {
            if (!bot.process || bot.stopping || bot.status !== "Online") return;
            try {
                bot.process.send({ type: "chat", message });
            } catch {
                // Ignore closed IPC channel
            }
        };

        if (index === 0) {
            dispatch();
        } else {
            setTimeout(dispatch, index * STAGGER_MS);
        }
    });

    return res.json({
        ok: true,
        count: onlineBots.length,
        staggerMs: STAGGER_MS,
        bots: onlineBots.map((b) => b.username),
    });
});

app.post("/api/bots/:username/chat", (req, res) => {
    const key = keyOf(req.params.username);
    const bot = bots.get(key);

    if (!bot) {
        return res.status(404).json({ error: "Bot not found." });
    }

    const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
    if (!message || CONTROL_CHARS_REGEX.test(message) || message.length > MAX_CHAT_LENGTH) {
        return res.status(400).json({
            error: `Chat message must be 1–${MAX_CHAT_LENGTH} characters without line breaks or control characters.`,
        });
    }

    if (!bot.process || bot.status !== "Online") {
        return res.status(409).json({ error: "Bot must be Online to send chat/commands." });
    }

    try {
        bot.process.send({ type: "chat", message });
        return res.json({ ok: true });
    } catch (error) {
        return res.status(500).json({ error: error.message });
    }
});

app.delete("/api/bots/:username", async (req, res) => {
    const key = keyOf(req.params.username);
    const bot = bots.get(key);

    if (!bot) {
        return res.status(404).json({ error: "Bot not found." });
    }

    await stopBotWorker(bot);

    for (const clientRes of bot.logSubscribers) {
        try {
            clientRes.end();
        } catch {}
    }
    bot.logSubscribers.clear();

    bots.delete(key);
    runtimePasswords.delete(key);
    if (savedPasswords.delete(key)) {
        savePasswordsToDisk();
    }
    const permKey = findBotPermissionKey(bot.username);
    if (permKey) {
        delete settings.botTpaPermissions[permKey];
        saveSettingsToDisk();
    }
    saveBotsToDisk();
    broadcastState();

    return res.json({
        deleted: true,
        username: bot.username,
        ipUsage: getIpUsage(),
    });
});

app.get("/api/bots/:username/logs", (req, res) => {
    const key = keyOf(req.params.username);
    const bot = bots.get(key);

    if (!bot) {
        return res.status(404).json({ error: "Bot not found." });
    }

    if (req.query.format === "json") {
        return res.json({ username: bot.username, logs: bot.logs });
    }

    res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
    });

    res.write(
        `event: history\ndata: ${JSON.stringify({
            username: bot.username,
            logs: bot.logs,
        })}\n\n`
    );

    bot.logSubscribers.add(res);

    const keepalive = setInterval(() => {
        try {
            res.write(": keepalive\n\n");
        } catch {
            clearInterval(keepalive);
            bot.logSubscribers.delete(res);
        }
    }, 25000);

    req.on("close", () => {
        clearInterval(keepalive);
        bot.logSubscribers.delete(res);
    });
});

// JSON 404 FOR UNMATCHED API ROUTES
app.all("/api/*", (req, res) => {
    res.status(404).json({
        error: `API endpoint not found: ${req.method} ${req.path}`,
    });
});

// SPA FALLBACK
app.get("*", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "index.html"));
});

// STARTUP & GRACEFUL SHUTDOWN
scanBindIps();
loadSettings();
loadSavedPasswords();
loadSavedBots();

const server = app.listen(PORT, HOST, () => {
    console.log(`[SERVER] Mineflayer Bot Manager listening on http://${HOST}:${PORT}`);
    if (AUTH_PASSWORD_GENERATED) {
        console.log("================================================================");
        console.log("[SECURITY] ADMIN_PASS is not set in .env.");
        console.log("[SECURITY] Generated temporary login credentials for this run:");
        console.log(`[SECURITY]   Username: ${ADMIN_USER}`);
        console.log(`[SECURITY]   Password: ${EFFECTIVE_ADMIN_PASS}`);
        console.log("[SECURITY] Set ADMIN_USER and ADMIN_PASS in .env to persist.");
        console.log("================================================================");
    } else {
        console.log(`[SECURITY] Session login enabled for user "${ADMIN_USER}".`);
    }
    if (SESSION_SECRET_WARN) {
        console.warn("[SECURITY] SESSION_SECRET in .env is shorter than 32 chars; using ephemeral random secret.");
    }
    console.log(
        `[SERVER] Default MC Target: ${
            settings.defaultMcHost && settings.defaultMcPort
                ? `${settings.defaultMcHost}:${settings.defaultMcPort}`
                : "(not set)"
        } (MC ${settings.mcVersion})`
    );
    const limitLabel = getActiveMaxBotsPerIp() === 0 ? "Unlimited" : String(getActiveMaxBotsPerIp());
    console.log(
        `[SERVER] Active Bind IPs (${limitLabel}/IP limit): ${activeBindIps.join(", ")}`
    );
    console.log(`[SERVER] Persistent data dir: ${DATA_DIR}`);
});

const metricsTimer = setInterval(() => {
    updateCpuPercent();
    if (stateSubscribers.size > 0) {
        broadcastState();
    }
}, 3000);

let serverShuttingDown = false;

async function shutdownServer(signal) {
    if (serverShuttingDown) return;
    serverShuttingDown = true;

    clearInterval(metricsTimer);
    console.log(`[SERVER] Received ${signal}, stopping all active bots...`);
    await Promise.all(Array.from(bots.values()).map((bot) => stopBotWorker(bot)));

    server.close(() => {
        console.log("[SERVER] Shutdown complete.");
        process.exit(0);
    });

    setTimeout(() => process.exit(0), 6000);
}

process.on("SIGINT", () => shutdownServer("SIGINT"));
process.on("SIGTERM", () => shutdownServer("SIGTERM"));
