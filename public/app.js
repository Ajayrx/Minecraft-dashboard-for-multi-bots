"use strict";

(() => {
    const state = {
        view: "dashboard",
        fleetDisplay: "grid",
        fleetFilter: "all",
        logFilter: "",
        currentLogEntries: [],
        settingsDirty: false,
        config: { maxBotsPerIp: 10, bindIps: [] },
        settings: {
            defaultMcHost: "",
            defaultMcPort: null,
            mcVersion: "1.21.4",
            botSkin: "",
            maxBotsPerIp: 10,
            tpaTrustList: [],
            tpahereTrustList: [],
            botTpaPermissions: {},
        },
        perBotDrafts: new Map(),
        ipUsage: [],
        hostMetrics: {
            cpuPercent: 0,
            memUsedGb: 0,
            memTotalGb: 0,
            memPercent: 0,
        },
        bots: [],
        selectedLogBot: null,
        logSource: null,
        stateSource: null,
        modalBot: null,
        targetServerTouched: false,
    };

    // DOM refs
    const shellEl = document.querySelector(".shell");
    const themeToggleBtn = document.getElementById("themeToggleBtn");
    const logoutBtn = document.getElementById("logoutBtn");

    const THEME_KEY = "mf_theme";
    function applyTheme(theme) {
        const next = theme === "light" ? "light" : "dark";
        document.documentElement.dataset.theme = next;
        try {
            localStorage.setItem(THEME_KEY, next);
        } catch {}
    }
    try {
        applyTheme(localStorage.getItem(THEME_KEY) === "light" ? "light" : "dark");
    } catch {
        applyTheme("dark");
    }

    // Launcher
    const launchForm = document.getElementById("launchForm");
    const targetServerInput = document.getElementById("targetServerInput");
    const useDefaultServerBtn = document.getElementById("useDefaultServerBtn");
    const botNameLabel = document.getElementById("botNameLabel");
    const botNameInput = document.getElementById("botNameInput");
    const batchPreview = document.getElementById("batchPreview");
    const botAuthToggle = document.getElementById("botAuthToggle");
    const botMsaHelper = document.getElementById("botMsaHelper");
    const botPasswordField = document.getElementById("botPasswordField");
    const botPasswordInput = document.getElementById("botPassword");
    const rememberPasswordCheckbox = document.getElementById("rememberPasswordCheckbox");
    const togglePasswordBtn = document.getElementById("togglePasswordBtn");
    const bindIpSelect = document.getElementById("bindIpSelect");
    const batchCountSlider = document.getElementById("batchCountSlider");
    const batchCountBadge = document.getElementById("batchCountBadge");
    const launchBtn = document.getElementById("launchBtn");
    const launchBtnLabel = document.getElementById("launchBtnLabel");
    const launchAlert = document.getElementById("launchAlert");
    const stopFleetBtn = document.getElementById("stopFleetBtn");
    const restartFleetBtn = document.getElementById("restartFleetBtn");
    const startAllBtn = document.getElementById("startAllBtn");

    // KPIs & IP Meter
    const kpiActiveCountEl = document.getElementById("kpiActiveCount");
    const kpiTotalCapEl = document.getElementById("kpiTotalCap");
    const kpiBotsPctEl = document.getElementById("kpiBotsPct");
    const kpiBotsBarEl = document.getElementById("kpiBotsBar");
    const kpiOnlineMiniEl = document.getElementById("kpiOnlineMini");
    const kpiConnRateEl = document.getElementById("kpiConnRate");
    const kpiSuccessBarEl = document.getElementById("kpiSuccessBar");
    const kpiCpuMiniEl = document.getElementById("kpiCpuMini");
    const kpiHostRamEl = document.getElementById("kpiHostRam");
    const kpiHostRamTotalEl = document.getElementById("kpiHostRamTotal");
    const kpiRamFillEl = document.getElementById("kpiRamFill");
    const kpiIpsHealthyEl = document.getElementById("kpiIpsHealthy");
    const kpiIpsSubEl = document.getElementById("kpiIpsSub");
    const kpiIpBarEl = document.getElementById("kpiIpBar");
    const perIpLimitBadgeEl = document.getElementById("perIpLimitBadge");
    const ipMeterGridEl = document.getElementById("ipMeterGrid");
    const rescanIpsBtn = document.getElementById("rescanIpsBtn");

    // Fleet
    const botCountBadge = document.getElementById("botCountBadge");
    const fleetFilterGroup = document.getElementById("fleetFilterGroup");
    const gridViewBtn = document.getElementById("gridViewBtn");
    const listViewBtn = document.getElementById("listViewBtn");
    const botsCardGrid = document.getElementById("botsCardGrid");
    const botsListWrap = document.getElementById("botsListWrap");
    const botsTableBody = document.getElementById("botsTableBody");

    // Console
    const logBotSelect = document.getElementById("logBotSelect");
    const logStreamBadge = document.getElementById("logStreamBadge");
    const logFilterInput = document.getElementById("logFilterInput");
    const autoScrollCheckbox = document.getElementById("autoScrollCheckbox");
    const clearLogsBtn = document.getElementById("clearLogsBtn");
    const terminalOutput = document.getElementById("terminalOutput");
    const broadcastForm = document.getElementById("broadcastForm");
    const broadcastOnlineCount = document.getElementById("broadcastOnlineCount");
    const broadcastInput = document.getElementById("broadcastInput");
    const broadcastBtn = document.getElementById("broadcastBtn");
    const chatForm = document.getElementById("chatForm");
    const chatInput = document.getElementById("chatInput");
    const chatSendBtn = document.getElementById("chatSendBtn");
    const consoleAlert = document.getElementById("consoleAlert");

    // Settings
    const defaultServerForm = document.getElementById("defaultServerForm");
    const defaultHostInput = document.getElementById("defaultHostInput");
    const defaultPortInput = document.getElementById("defaultPortInput");
    const mcVersionInput = document.getElementById("mcVersionInput");
    const botSkinInput = document.getElementById("botSkinInput");
    const maxBotsPerIpInput = document.getElementById("maxBotsPerIpInput");
    const settingsDirtyBadge = document.getElementById("settingsDirtyBadge");
    const saveDefaultBtn = document.getElementById("saveDefaultBtn");
    const settingsAlert = document.getElementById("settingsAlert");

    const tpaAddForm = document.getElementById("tpaAddForm");
    const tpaPlayerInput = document.getElementById("tpaPlayerInput");
    const tpaAddBtn = document.getElementById("tpaAddBtn");
    const tpaCountBadge = document.getElementById("tpaCountBadge");
    const tpaListContainer = document.getElementById("tpaListContainer");
    const tpahereCountBadge = document.getElementById("tpahereCountBadge");
    const tpahereListContainer = document.getElementById("tpahereListContainer");
    const perBotOnlineOnly = document.getElementById("perBotOnlineOnly");
    const perBotTpaBody = document.getElementById("perBotTpaBody");
    const botSettingsAlert = document.getElementById("botSettingsAlert");

    // Modal
    const startModal = document.getElementById("startModal");
    const startModalTitle = document.getElementById("startModalTitle");
    const startModalDesc = document.getElementById("startModalDesc");
    const startModalForm = document.getElementById("startModalForm");
    const modalAuthToggle = document.getElementById("modalAuthToggle");
    const modalMsaHelper = document.getElementById("modalMsaHelper");
    const modalPasswordField = document.getElementById("modalPasswordField");
    const modalPasswordInput = document.getElementById("modalPasswordInput");
    const modalRememberCheckbox = document.getElementById("modalRememberCheckbox");
    const modalHostInput = document.getElementById("modalHostInput");
    const modalPortInput = document.getElementById("modalPortInput");
    const modalBindIpSelect = document.getElementById("modalBindIpSelect");
    const modalError = document.getElementById("modalError");
    const modalCancelBtn = document.getElementById("modalCancelBtn");

    // Helpers
    function showAlert(el, message, type = "error") {
        el.textContent = message;
        el.className = `alert alert-${type}`;
        el.classList.remove("hidden");
    }

    function hideAlert(el) {
        el.classList.add("hidden");
        el.textContent = "";
    }

    function formatServerDisplay(host, port) {
        if (!host) return "";
        return port ? `${host}:${port}` : host;
    }

    function parseTargetServerInput(rawValue) {
        const trimmed = String(rawValue || "").trim();
        if (!trimmed) return { error: "Target Server is required (e.g. mc.example.com:25565)." };

        const lastColon = trimmed.lastIndexOf(":");
        if (lastColon === -1) {
            return { error: "Include port in Target Server (e.g. mc.example.com:25565)." };
        }
        const host = trimmed.slice(0, lastColon).trim();
        const port = Number(trimmed.slice(lastColon + 1).trim());
        if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
            return { error: "Target Server must be formatted as host:port (port 1–65535)." };
        }
        return { serverHost: host, serverPort: port };
    }

    function formatUptime(startedAt) {
        if (!startedAt) return "-";
        const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(startedAt)) / 1000));
        const h = Math.floor(diffSec / 3600);
        const m = Math.floor((diffSec % 3600) / 60);
        const s = diffSec % 60;
        if (h > 0) return `${h}h ${m}m ${s}s`;
        if (m > 0) return `${m}m ${s}s`;
        return `${s}s`;
    }

    function formatTime(iso) {
        try {
            return new Date(iso).toTimeString().slice(0, 8);
        } catch {
            return "--:--:--";
        }
    }

    function avatarSvg(username) {
        let hash = 0;
        for (let i = 0; i < username.length; i++) {
            hash = (hash * 31 + username.charCodeAt(i)) >>> 0;
        }
        const tones = ["#E4E4E7", "#A1A1AA", "#D4D4D8", "#71717A", "#F4F4F5"];
        const accent = tones[hash % tones.length];
        return `<svg viewBox="0 0 8 8" width="20" height="20" shape-rendering="crispEdges">
            <rect width="8" height="8" fill="#52525B"/>
            <rect width="8" height="2" fill="#18181B"/>
            <rect x="0" y="2" width="1" height="1" fill="#18181B"/>
            <rect x="7" y="2" width="1" height="1" fill="#18181B"/>
            <rect x="1" y="4" width="1" height="1" fill="#FFFFFF"/>
            <rect x="2" y="4" width="1" height="1" fill="${accent}"/>
            <rect x="5" y="4" width="1" height="1" fill="${accent}"/>
            <rect x="6" y="4" width="1" height="1" fill="#FFFFFF"/>
            <rect x="3" y="5" width="2" height="1" fill="#3F3F46"/>
            <rect x="2" y="6" width="4" height="1" fill="#27272A"/>
        </svg>`;
    }

    async function apiFetch(url, options = {}) {
        const res = await fetch(url, {
            headers: { "Content-Type": "application/json", ...(options.headers || {}) },
            ...options,
        });
        if (res.status === 401) {
            window.location.href = "/login";
            throw new Error("Session expired. Redirecting to login...");
        }
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            const err = new Error(data.error || `Request failed (${res.status})`);
            err.status = res.status;
            err.code = data.code;
            throw err;
        }
        return data;
    }

    function setView(viewName) {
        const allowed = new Set(["dashboard", "console", "settings"]);
        const nextView = allowed.has(viewName) ? viewName : "dashboard";
        state.view = nextView;
        shellEl.dataset.activeView = nextView;
        for (const btn of document.querySelectorAll(".nav-tab, .mobile-nav-btn")) {
            btn.classList.toggle("is-active", btn.dataset.view === nextView);
        }
        window.scrollTo({ top: 0, behavior: "smooth" });
    }

    // Rendering
    function renderTelemetryAndKpis() {
        const totalActive = state.ipUsage.reduce((s, x) => s + x.active, 0);
        const limit = Number.isInteger(state.config.maxBotsPerIp)
            ? state.config.maxBotsPerIp
            : 10;
        const isUnlimited = limit === 0;
        const totalCap = state.ipUsage.reduce((s, x) => s + x.max, 0);
        const onlineBots = state.bots.filter((b) => b.status === "Online");
        const runningCount = state.bots.filter((b) => b.isRunning).length;

        const m = state.hostMetrics || { cpuPercent: 0, memUsedGb: 0, memTotalGb: 0, memPercent: 0 };

        kpiActiveCountEl.textContent = String(totalActive);
        if (isUnlimited) {
            kpiTotalCapEl.textContent = "/ ∞";
            kpiBotsPctEl.textContent = "Unlimited";
            kpiBotsBarEl.style.width = totalActive > 0 ? "100%" : "0%";
        } else {
            kpiTotalCapEl.textContent = `/ ${totalCap}`;
            const pct = totalCap > 0 ? Math.round((totalActive / totalCap) * 100) : 0;
            kpiBotsPctEl.textContent = `${pct}%`;
            kpiBotsBarEl.style.width = `${Math.min(100, pct)}%`;
        }

        const connRate = runningCount > 0 ? Math.round((onlineBots.length / runningCount) * 100) : 0;
        kpiOnlineMiniEl.textContent = `${onlineBots.length} online`;
        kpiConnRateEl.textContent = `${connRate}%`;
        kpiSuccessBarEl.style.width = `${connRate}%`;

        kpiCpuMiniEl.textContent = `${m.cpuPercent}% CPU`;
        kpiHostRamEl.textContent = `${m.memUsedGb} GB`;
        kpiHostRamTotalEl.textContent = `/ ${m.memTotalGb} GB`;
        kpiRamFillEl.style.width = `${Math.min(100, m.memPercent || 0)}%`;

        const readyIps = state.ipUsage.filter((x) => !x.full).length;
        const reservedCount = state.ipUsage.filter((x) => x.reserved).length;
        kpiIpsHealthyEl.textContent = `${readyIps}/${state.ipUsage.length}`;
        kpiIpsSubEl.textContent = reservedCount > 0 ? `${reservedCount} Reserved` : readyIps === 1 ? "NIC Ready" : "NICs Ready";
        kpiIpBarEl.style.width =
            state.ipUsage.length > 0
                ? `${Math.round((readyIps / state.ipUsage.length) * 100)}%`
                : "0%";

        perIpLimitBadgeEl.textContent = isUnlimited ? "Unlimited/IP" : `${limit}/IP`;
    }

    function checkSettingsDirty() {
        const savedHost = state.settings.defaultMcHost || "";
        const savedPort = state.settings.defaultMcPort ? String(state.settings.defaultMcPort) : "";
        const savedVer = state.settings.mcVersion || "1.21.4";
        const savedSkin = state.settings.botSkin || "";
        const activeLimit = Number.isInteger(state.settings.maxBotsPerIp)
            ? state.settings.maxBotsPerIp
            : state.config.maxBotsPerIp;
        const savedMax = String(Number.isInteger(activeLimit) ? activeLimit : 10);

        const dirty =
            defaultHostInput.value.trim() !== savedHost ||
            defaultPortInput.value.trim() !== savedPort ||
            mcVersionInput.value.trim() !== savedVer ||
            botSkinInput.value.trim() !== savedSkin ||
            (maxBotsPerIpInput ? maxBotsPerIpInput.value.trim() !== savedMax : false);

        state.settingsDirty = dirty;
        if (settingsDirtyBadge) {
            settingsDirtyBadge.classList.toggle("hidden", !dirty);
        }
        if (saveDefaultBtn) {
            saveDefaultBtn.classList.toggle("is-dirty", dirty);
            saveDefaultBtn.textContent = dirty
                ? "Save Server & Client Settings • Unsaved"
                : "Save Server & Client Settings";
        }
    }

    function syncSettingsInputs(forcePerBot = false) {
        const defStr = formatServerDisplay(
            state.settings.defaultMcHost,
            state.settings.defaultMcPort
        );
        if (!state.targetServerTouched && document.activeElement !== targetServerInput && defStr) {
            targetServerInput.value = defStr;
        }
        useDefaultServerBtn.classList.toggle("hidden", !defStr);

        if (!state.settingsDirty) {
            if (document.activeElement !== defaultHostInput) {
                defaultHostInput.value = state.settings.defaultMcHost || "";
            }
            if (document.activeElement !== defaultPortInput) {
                defaultPortInput.value = state.settings.defaultMcPort || "";
            }
            if (document.activeElement !== mcVersionInput) {
                mcVersionInput.value = state.settings.mcVersion || "1.21.4";
            }
            if (document.activeElement !== botSkinInput) {
                botSkinInput.value = state.settings.botSkin || "";
            }
            if (maxBotsPerIpInput && document.activeElement !== maxBotsPerIpInput) {
                const activeLimit = Number.isInteger(state.settings.maxBotsPerIp)
                    ? state.settings.maxBotsPerIp
                    : state.config.maxBotsPerIp;
                maxBotsPerIpInput.value = String(Number.isInteger(activeLimit) ? activeLimit : 10);
            }
            checkSettingsDirty();
        }
        renderTrustLists(forcePerBot);
    }

    function parseTrustArray(raw) {
        let items = [];
        if (Array.isArray(raw)) {
            items = raw.map((s) => String(s || "").trim());
        } else if (typeof raw === "string" && raw.trim()) {
            items = raw.split(",").map((s) => s.trim());
        }
        const seen = new Set();
        const out = [];
        for (const name of items) {
            if (!name) continue;
            const lower = name.toLowerCase();
            if (!seen.has(lower)) {
                seen.add(lower);
                out.push(name);
            }
        }
        return out;
    }

    function getPerBotTrustFor(botUsername) {
        const map = state.settings.botTpaPermissions || {};
        const lowerTarget = String(botUsername || "").toLowerCase();
        for (const [k, perms] of Object.entries(map)) {
            if (k.toLowerCase() === lowerTarget) {
                return {
                    tpa: parseTrustArray(perms?.tpa || []),
                    tpahere: parseTrustArray(perms?.tpahere || []),
                };
            }
        }
        return { tpa: [], tpahere: [] };
    }

    function renderPerBotPermissionCell(cell, list, globalList, botUsername, listType) {
        const wrap = document.createElement("div");
        wrap.className = "perbot-chips-wrap";

        if (list.length === 0) {
            const empty = document.createElement("span");
            empty.className = "perbot-none-text";
            empty.textContent = "None";
            wrap.appendChild(empty);
        } else {
            for (const player of list) {
                const pill = document.createElement("span");
                pill.className = "tpa-player-pill";

                const nameSpan = document.createElement("span");
                nameSpan.textContent = player;

                const remBtn = document.createElement("button");
                remBtn.type = "button";
                remBtn.className = "tpa-remove-btn";
                remBtn.title = `Remove ${player} from ${botUsername}`;
                remBtn.textContent = "×";
                remBtn.addEventListener("click", () =>
                    handleRemovePerBotPlayer(botUsername, listType, player, remBtn)
                );

                pill.appendChild(nameSpan);
                pill.appendChild(remBtn);
                wrap.appendChild(pill);
            }
        }

        if (globalList.length > 0) {
            const globalNote = document.createElement("span");
            globalNote.className = "tpa-global-note";
            globalNote.textContent = `+ ${globalList.length} Global`;
            globalNote.title = `Global access: ${globalList.join(", ")}`;
            wrap.appendChild(globalNote);
        }

        cell.appendChild(wrap);
    }

    function renderPerBotTpaTable(force = false) {
        if (!perBotTpaBody) return;
        if (!force && perBotTpaBody.contains(document.activeElement)) {
            return;
        }

        const onlineOnly = Boolean(perBotOnlineOnly && perBotOnlineOnly.checked);
        const filteredBots = onlineOnly
            ? state.bots.filter((b) => b.status === "Online")
            : state.bots;

        const globalTpa = parseTrustArray(state.settings.tpaTrustList || []);
        const globalTpahere = parseTrustArray(state.settings.tpahereTrustList || []);

        perBotTpaBody.replaceChildren();

        if (filteredBots.length === 0) {
            const tr = document.createElement("tr");
            const td = document.createElement("td");
            td.colSpan = 4;
            td.className = "perbot-empty-cell";
            td.textContent =
                state.bots.length === 0
                    ? "No saved bots yet. Launch a bot first to configure per-bot TPA permissions."
                    : "No Online bots match the filter.";
            tr.appendChild(td);
            perBotTpaBody.appendChild(tr);
            return;
        }

        for (const bot of filteredBots) {
            const perms = getPerBotTrustFor(bot.username);
            const draftKey = bot.username.toLowerCase();
            const draft = state.perBotDrafts.get(draftKey) || { mode: "both", value: "" };

            const tr = document.createElement("tr");

            // Col 1: Bot Name + Status Dot
            const tdBot = document.createElement("td");
            tdBot.dataset.label = "Bot Name";
            const botIdent = document.createElement("div");
            botIdent.className = "perbot-bot-cell";
            const dot = document.createElement("span");
            dot.className = `status-dot status-dot-${bot.status}`;
            dot.title = bot.status;
            const botNameSpan = document.createElement("span");
            botNameSpan.textContent = bot.username;
            botIdent.appendChild(dot);
            botIdent.appendChild(botNameSpan);
            tdBot.appendChild(botIdent);
            tr.appendChild(tdBot);

            // Col 2: TPA Allowed
            const tdTpa = document.createElement("td");
            tdTpa.dataset.label = "TPA Allowed";
            renderPerBotPermissionCell(tdTpa, perms.tpa, globalTpa, bot.username, "tpa");
            tr.appendChild(tdTpa);

            // Col 3: TPA-HERE Allowed
            const tdTpahere = document.createElement("td");
            tdTpahere.dataset.label = "TPA-HERE Allowed";
            renderPerBotPermissionCell(
                tdTpahere,
                perms.tpahere,
                globalTpahere,
                bot.username,
                "tpahere"
            );
            tr.appendChild(tdTpahere);

            // Col 4: Add Player inline form
            const tdAdd = document.createElement("td");
            tdAdd.dataset.label = "Add Player";
            const inlineForm = document.createElement("form");
            inlineForm.className = "perbot-inline-form";
            inlineForm.autocomplete = "off";

            const modeSelect = document.createElement("select");
            modeSelect.className = "perbot-mode-select";
            modeSelect.ariaLabel = `Permission mode for ${bot.username}`;
            for (const [val, label] of [
                ["both", "Both"],
                ["tpa", "TPA"],
                ["tpahere", "TPA-HERE"],
            ]) {
                const opt = document.createElement("option");
                opt.value = val;
                opt.textContent = label;
                modeSelect.appendChild(opt);
            }
            modeSelect.value = draft.mode || "both";
            modeSelect.addEventListener("change", () => {
                const prev = state.perBotDrafts.get(draftKey) || { mode: "both", value: "" };
                state.perBotDrafts.set(draftKey, { ...prev, mode: modeSelect.value });
            });

            const input = document.createElement("input");
            input.type = "text";
            input.className = "perbot-player-input";
            input.placeholder = "Username...";
            input.maxLength = 16;
            input.value = draft.value || "";
            input.ariaLabel = `Add trusted player for ${bot.username}`;
            input.addEventListener("input", () => {
                const prev = state.perBotDrafts.get(draftKey) || { mode: "both", value: "" };
                state.perBotDrafts.set(draftKey, { ...prev, value: input.value });
            });

            const addBtn = document.createElement("button");
            addBtn.type = "submit";
            addBtn.className = "btn btn-secondary btn-xs perbot-add-btn";
            addBtn.textContent = "+ Add";

            inlineForm.addEventListener("submit", async (e) => {
                e.preventDefault();
                await handleAddPerBotPlayer(
                    bot.username,
                    modeSelect.value,
                    input.value,
                    addBtn,
                    input
                );
            });

            inlineForm.appendChild(modeSelect);
            inlineForm.appendChild(input);
            inlineForm.appendChild(addBtn);
            tdAdd.appendChild(inlineForm);
            tr.appendChild(tdAdd);

            perBotTpaBody.appendChild(tr);
        }
    }

    function renderTrustLists(forcePerBot = false) {
        const tpaList = parseTrustArray(state.settings.tpaTrustList || []);
        const tpahereList = parseTrustArray(state.settings.tpahereTrustList || []);
        renderSingleTrustBox(tpaListContainer, tpaCountBadge, tpaList, "tpa");
        renderSingleTrustBox(tpahereListContainer, tpahereCountBadge, tpahereList, "tpahere");
        renderPerBotTpaTable(forcePerBot);
    }

    function renderSingleTrustBox(container, badgeEl, list, listType) {
        badgeEl.textContent = String(list.length);
        container.replaceChildren();

        if (list.length === 0) {
            const empty = document.createElement("span");
            empty.className = "tpa-empty";
            empty.textContent = "No trusted players yet";
            container.appendChild(empty);
            return;
        }

        for (const username of list) {
            const pill = document.createElement("span");
            pill.className = "tpa-player-pill";

            const nameSpan = document.createElement("span");
            nameSpan.textContent = username;

            const remBtn = document.createElement("button");
            remBtn.type = "button";
            remBtn.className = "tpa-remove-btn";
            remBtn.title = `Remove ${username}`;
            remBtn.textContent = "×";
            remBtn.addEventListener("click", () =>
                handleRemoveTrustedPlayer(listType, username, remBtn)
            );

            pill.appendChild(nameSpan);
            pill.appendChild(remBtn);
            container.appendChild(pill);
        }
    }

    function updateLauncherUI() {
        const count = Number(batchCountSlider.value) || 1;
        const isBatch = count > 1;

        batchCountBadge.textContent = `${count} BOT${isBatch ? "S" : ""}`;
        botNameLabel.textContent = isBatch ? "Bot Name Prefix" : "Bot Name";
        botNameInput.placeholder = "";
        botNameInput.maxLength = isBatch ? 13 : 16;

        if (isBatch) {
            const pfx = (botNameInput.value.trim() || "Bot").replace(/_+$/, "") || "Bot";
            const endNum = String(count).padStart(2, "0");
            batchPreview.textContent = `${pfx}_01 .. ${pfx}_${endNum}`;
            batchPreview.classList.remove("hidden");
        } else {
            batchPreview.classList.add("hidden");
        }

        launchBtnLabel.textContent = `LAUNCH ${count} BOT${isBatch ? "S" : ""}`;
    }

    function lockIconSvg(locked) {
        if (locked) {
            return '<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/></svg>';
        }
        return '<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 4.8-1"/></svg>';
    }

    function renderIpMeters() {
        ipMeterGridEl.replaceChildren();

        for (const item of state.ipUsage) {
            const isUnlimited = Boolean(item.unlimited || item.max === 0);
            const pct = isUnlimited
                ? item.active > 0
                    ? Math.min(100, Math.max(12, item.active * 6))
                    : 0
                : Math.min(100, Math.round((item.active / item.max) * 100));
            const entry = document.createElement("div");
            entry.className = "ip-stack-item";
            const metaText = item.label ? ` (${item.label})` : "";
            entry.title = item.reserved
                ? `${item.ip}${metaText} — RESERVED for ZenithProxy (excluded from Auto-Assign)`
                : `${item.ip}${metaText}`;

            const top = document.createElement("div");
            top.className = "ip-stack-top";

            const left = document.createElement("div");
            left.className = "ip-stack-left";

            const addr = document.createElement("span");
            addr.className = `ip-addr${item.reserved ? " is-reserved" : ""}`;
            addr.textContent = item.ip;
            left.appendChild(addr);

            if (item.reserved) {
                const resTag = document.createElement("span");
                resTag.className = "ip-reserved-tag";
                resTag.textContent = "RESERVED";
                left.appendChild(resTag);
            }

            const right = document.createElement("div");
            right.className = "ip-stack-right";

            const count = document.createElement("span");
            count.className = `ip-count${!isUnlimited && item.full ? " is-full" : ""}`;
            count.textContent = isUnlimited ? `${item.active}/∞` : `${item.active}/${item.max}`;

            const lockBtn = document.createElement("button");
            lockBtn.type = "button";
            lockBtn.className = `ip-lock-btn${item.reserved ? " is-locked" : ""}`;
            lockBtn.title = item.reserved
                ? "Unlock IP (return to Auto-Assign pool)"
                : "Lock / Reserve IP for ZenithProxy (exclude from Auto-Assign)";
            lockBtn.innerHTML = lockIconSvg(Boolean(item.reserved));
            lockBtn.addEventListener("click", () =>
                handleToggleReserveIp(item.ip, !item.reserved, lockBtn)
            );

            right.appendChild(count);
            right.appendChild(lockBtn);

            top.appendChild(left);
            top.appendChild(right);

            const track = document.createElement("div");
            track.className = "progress-track";

            const fill = document.createElement("div");
            fill.className = `progress-fill${item.full ? " full" : item.reserved ? " is-reserved" : ""}`;
            fill.style.width = item.reserved && item.active === 0 ? "100%" : `${pct}%`;

            track.appendChild(fill);
            entry.appendChild(top);
            entry.appendChild(track);
            ipMeterGridEl.appendChild(entry);
        }
    }

    function populateIpDropdown(selectEl, includeAuto = true, selectedValue = null) {
        const currentVal = selectedValue !== null ? selectedValue : selectEl.value;
        selectEl.replaceChildren();

        const autoAvailable = state.ipUsage.some((i) => !i.reserved && !i.full);

        if (includeAuto) {
            const autoOpt = document.createElement("option");
            autoOpt.value = "auto";
            autoOpt.textContent = autoAvailable
                ? "Auto-Assign (Excl. Reserved)"
                : "Auto-Assign (No Non-Reserved IPs Free)";
            autoOpt.disabled = !autoAvailable;
            selectEl.appendChild(autoOpt);
        }

        for (const item of state.ipUsage) {
            const opt = document.createElement("option");
            opt.value = item.ip;
            const isUnlimited = Boolean(item.unlimited || item.max === 0);
            const capText = isUnlimited ? `${item.active}/∞` : `${item.active}/${item.max}`;
            if (item.reserved && item.full) {
                opt.textContent = `${item.ip} — [RESERVED: ZenithProxy] (${capText} FULL)`;
            } else if (item.reserved) {
                opt.textContent = `${item.ip} — [RESERVED: ZenithProxy] (${capText})`;
            } else if (item.full) {
                opt.textContent = `${item.ip} — ${capText} (FULL)`;
            } else {
                opt.textContent = `${item.ip} — ${capText} active`;
            }
            opt.disabled = Boolean(item.full);
            selectEl.appendChild(opt);
        }

        const canKeep = Array.from(selectEl.options).some(
            (opt) => opt.value === currentVal && !opt.disabled
        );
        if (canKeep) {
            selectEl.value = currentVal;
        } else {
            const firstEnabled = Array.from(selectEl.options).find((opt) => !opt.disabled);
            if (firstEnabled) selectEl.value = firstEnabled.value;
        }
    }

    function renderLaunchControls() {
        populateIpDropdown(bindIpSelect, true);
        const allFull = state.ipUsage.length > 0 && state.ipUsage.every((i) => i.full);
        launchBtn.disabled = allFull;
        updateLauncherUI();
    }

    function renderFleet() {
        const filteredBots = state.bots.filter((bot) => {
            if (state.fleetFilter === "online") return bot.status === "Online";
            if (state.fleetFilter === "offline") return bot.status !== "Online";
            return true;
        });

        botCountBadge.textContent =
            state.fleetFilter === "all"
                ? String(state.bots.length)
                : `${filteredBots.length}/${state.bots.length}`;

        if (fleetFilterGroup) {
            for (const btn of fleetFilterGroup.querySelectorAll(".filter-btn")) {
                btn.classList.toggle("is-active", btn.dataset.filter === state.fleetFilter);
            }
        }

        const isGrid = state.fleetDisplay === "grid";
        botsCardGrid.classList.toggle("hidden", !isGrid);
        botsListWrap.classList.toggle("hidden", isGrid);
        gridViewBtn.classList.toggle("is-active", isGrid);
        listViewBtn.classList.toggle("is-active", !isGrid);

        botsCardGrid.replaceChildren();
        botsTableBody.replaceChildren();

        if (filteredBots.length === 0) {
            const emptyMsg =
                state.bots.length === 0
                    ? "No bots deployed yet. Use the Bot Launcher to deploy your first bot."
                    : `No ${state.fleetFilter} bots right now.`;
            const mobileEmpty = document.createElement("div");
            mobileEmpty.className = "mobile-empty-card";
            mobileEmpty.textContent = emptyMsg;
            botsCardGrid.appendChild(mobileEmpty);

            const emptyRow = document.createElement("tr");
            const emptyCell = document.createElement("td");
            emptyCell.colSpan = 6;
            emptyCell.className = "muted empty-table-cell";
            emptyCell.textContent =
                state.bots.length === 0 ? "No bots deployed yet." : `No ${state.fleetFilter} bots.`;
            emptyRow.appendChild(emptyCell);
            botsTableBody.appendChild(emptyRow);
        }

        for (const bot of filteredBots) {
            const isSelected =
                state.selectedLogBot &&
                state.selectedLogBot.toLowerCase() === bot.username.toLowerCase();
            const serverLabel = formatServerDisplay(bot.serverHost, bot.serverPort) || "no server";

            // Balanced 3-Row Card (5x6 Grid)
            const card = document.createElement("article");
            card.className = `bot-card${isSelected ? " is-selected" : ""}`;
            const authLabel = bot.auth === "microsoft" ? " • Microsoft" : "";
            card.title = `Target: ${serverLabel} • ${bot.username} (${bot.status}${authLabel}) • IP: ${bot.bindIp}${bot.lastError ? ` • ${bot.lastError}` : ""}`;

            // Row 1: 20x20 Avatar + Username + Pill Toggle Switch
            const row1 = document.createElement("div");
            row1.className = "bot-row-1";

            const ident = document.createElement("div");
            ident.className = "bot-ident";
            const av = document.createElement("div");
            av.className = "bot-avatar";
            av.innerHTML = avatarSvg(bot.username);
            const title = document.createElement("span");
            title.className = "bot-title";
            title.textContent = bot.username;
            ident.appendChild(av);
            ident.appendChild(title);

            const toggleLabel = document.createElement("label");
            toggleLabel.className = "switch";
            toggleLabel.title = bot.isRunning ? "Stop Bot" : "Start Bot";
            const toggleInput = document.createElement("input");
            toggleInput.type = "checkbox";
            toggleInput.checked = bot.isRunning;
            toggleInput.addEventListener("change", () => {
                if (bot.isRunning) {
                    handleStop(bot.username, toggleInput);
                } else {
                    toggleInput.checked = false;
                    handleStart(bot, toggleInput);
                }
            });
            const sliderSpan = document.createElement("span");
            sliderSpan.className = "slider-toggle";
            toggleLabel.appendChild(toggleInput);
            toggleLabel.appendChild(sliderSpan);

            row1.appendChild(ident);
            row1.appendChild(toggleLabel);
            card.appendChild(row1);

            // Row 2 (Middle): Status Dot + Monospace IP on left, Ping Badge on right
            const row2 = document.createElement("div");
            row2.className = "bot-row-2";

            const statusInfo = document.createElement("div");
            statusInfo.className = "bot-status-info";
            const dot = document.createElement("span");
            dot.className = `status-dot status-dot-${bot.status}`;
            const ipText = document.createElement("span");
            ipText.className = "bot-ip-text";
            ipText.textContent = bot.bindIp;
            statusInfo.appendChild(dot);
            statusInfo.appendChild(ipText);

            const pingBadge = document.createElement("span");
            const hasPing = bot.status === "Online" && Number.isFinite(bot.ping);
            pingBadge.className = `bot-ping-badge${hasPing ? " is-online" : ""}`;
            pingBadge.textContent = hasPing ? `${bot.ping}ms` : "—";

            row2.appendChild(statusInfo);
            row2.appendChild(pingBadge);
            card.appendChild(row2);

            // Row 3 (Footer): Live Uptime on left, Logs | Restart | Delete on right
            const row3 = document.createElement("div");
            row3.className = "bot-row-3";

            const uptimeEl = document.createElement("span");
            uptimeEl.className = "bot-uptime";
            if (bot.isRunning && bot.startedAt) {
                uptimeEl.dataset.startedAt = bot.startedAt;
                uptimeEl.dataset.uptimeOnly = "1";
                uptimeEl.textContent = formatUptime(bot.startedAt);
            } else {
                uptimeEl.textContent = bot.status === "Error" ? "Error" : "Offline";
            }

            const miniActions = document.createElement("div");
            miniActions.className = "bot-mini-actions";

            const logsBtn = document.createElement("button");
            logsBtn.type = "button";
            logsBtn.className = "icon-mini-btn";
            logsBtn.title = "View Logs";
            logsBtn.textContent = "Logs";
            logsBtn.addEventListener("click", () => {
                selectLogBot(bot.username);
                setView("console");
            });
            miniActions.appendChild(logsBtn);

            if (bot.isRunning) {
                const restartBtn = document.createElement("button");
                restartBtn.type = "button";
                restartBtn.className = "icon-mini-btn";
                restartBtn.title = "Restart Bot";
                restartBtn.textContent = "↻";
                restartBtn.addEventListener("click", () => handleRestart(bot, restartBtn));
                miniActions.appendChild(restartBtn);
            }

            const delBtn = document.createElement("button");
            delBtn.type = "button";
            delBtn.className = "icon-mini-btn is-del";
            delBtn.title = "Delete Bot";
            delBtn.textContent = "×";
            delBtn.addEventListener("click", () => handleDelete(bot.username, delBtn));
            miniActions.appendChild(delBtn);

            row3.appendChild(uptimeEl);
            row3.appendChild(miniActions);
            card.appendChild(row3);
            botsCardGrid.appendChild(card);

            const pill = document.createElement("span");
            pill.className = `status-pill status-${bot.status}`;
            pill.textContent = bot.status;

            // List Table Row
            const tr = document.createElement("tr");
            if (isSelected) tr.classList.add("selected-row");

            const tdName = document.createElement("td");
            tdName.className = "mono";
            tdName.style.fontWeight = "700";
            tdName.textContent = bot.username;
            tr.appendChild(tdName);

            const tdStatus = document.createElement("td");
            tdStatus.appendChild(pill.cloneNode(true));
            tr.appendChild(tdStatus);

            const tdSrv = document.createElement("td");
            tdSrv.className = "mono";
            tdSrv.textContent = serverLabel;
            tr.appendChild(tdSrv);

            const tdIp = document.createElement("td");
            tdIp.className = "mono";
            tdIp.textContent = bot.bindIp;
            tr.appendChild(tdIp);

            const tdUp = document.createElement("td");
            tdUp.className = "mono muted";
            const uptimeTxt = bot.isRunning ? formatUptime(bot.startedAt) : "Stopped";
            const pTxt = bot.status === "Online" && Number.isFinite(bot.ping) ? `${bot.ping}ms • ` : "";
            if (bot.isRunning && bot.startedAt) {
                tdUp.dataset.startedAt = bot.startedAt;
                tdUp.dataset.ping = Number.isFinite(bot.ping) && bot.status === "Online" ? String(bot.ping) : "";
            }
            tdUp.textContent = `${pTxt}${uptimeTxt}`;
            tr.appendChild(tdUp);

            const tdActs = document.createElement("td");
            tdActs.className = "actions-col";
            const rowWrap = document.createElement("div");
            rowWrap.className = "row-actions";

            if (bot.isRunning) {
                const stopB = document.createElement("button");
                stopB.className = "btn btn-amber btn-xs";
                stopB.textContent = "Stop";
                stopB.addEventListener("click", () => handleStop(bot.username, stopB));
                rowWrap.appendChild(stopB);

                const restB = document.createElement("button");
                restB.className = "btn btn-secondary btn-xs";
                restB.textContent = "Restart";
                restB.addEventListener("click", () => handleRestart(bot, restB));
                rowWrap.appendChild(restB);
            } else {
                const startB = document.createElement("button");
                startB.className = "btn btn-emerald btn-xs";
                startB.textContent = "Start";
                startB.addEventListener("click", () => handleStart(bot, startB));
                rowWrap.appendChild(startB);
            }

            const logB = document.createElement("button");
            logB.className = "btn btn-secondary btn-xs";
            logB.textContent = "Logs";
            logB.addEventListener("click", () => {
                selectLogBot(bot.username);
                setView("console");
            });
            rowWrap.appendChild(logB);

            const delB = document.createElement("button");
            delB.className = "btn btn-danger btn-xs";
            delB.textContent = "Delete";
            delB.addEventListener("click", () => handleDelete(bot.username, delB));
            rowWrap.appendChild(delB);

            tdActs.appendChild(rowWrap);
            tr.appendChild(tdActs);
            botsTableBody.appendChild(tr);
        }

        // Fill remaining slots up to 30 (5x6 grid) with dashed placeholders (hidden on mobile < 768px)
        for (let i = filteredBots.length; i < 30; i++) {
            const slot = document.createElement("button");
            slot.type = "button";
            slot.className = "bot-slot-empty";
            slot.title = "Click to launch a new bot";

            const lbl = document.createElement("span");
            lbl.className = "slot-label";
            lbl.textContent = `Slot ${String(i + 1).padStart(2, "0")}`;

            const plus = document.createElement("span");
            plus.className = "slot-plus";
            plus.textContent = "+ Add Bot";

            slot.appendChild(lbl);
            slot.appendChild(plus);
            slot.addEventListener("click", () => {
                botNameInput.focus();
            });
            botsCardGrid.appendChild(slot);
        }
    }

    function renderLogBotSelector() {
        const current = state.selectedLogBot || "";
        const placeholderOpt = document.createElement("option");
        placeholderOpt.value = "";
        placeholderOpt.textContent = "Select a bot...";
        logBotSelect.replaceChildren(placeholderOpt);

        for (const bot of state.bots) {
            const opt = document.createElement("option");
            opt.value = bot.username;
            opt.textContent = `${bot.username} (${bot.status})`;
            logBotSelect.appendChild(opt);
        }

        if (current && state.bots.some((b) => b.username === current)) {
            logBotSelect.value = current;
        }

        updateChatInputState();
    }

    function updateChatInputState() {
        const onlineCount = state.bots.filter((b) => b.status === "Online").length;
        if (broadcastOnlineCount) {
            broadcastOnlineCount.textContent = `${onlineCount} ${onlineCount === 1 ? "bot" : "bots"}`;
        }
        if (broadcastInput && broadcastBtn) {
            const canBroadcast = onlineCount > 0;
            broadcastInput.disabled = !canBroadcast;
            broadcastBtn.disabled = !canBroadcast;
            broadcastInput.placeholder = canBroadcast
                ? "Broadcast message or /command to all online bots..."
                : "No online bots available to broadcast...";
        }

        const activeBot = state.bots.find((b) => b.username === state.selectedLogBot);
        const canChat = Boolean(activeBot && activeBot.status === "Online");
        chatInput.disabled = !canChat;
        chatSendBtn.disabled = !canChat;
        chatInput.placeholder = activeBot
            ? canChat
                ? `Send chat or /command as ${activeBot.username}...`
                : `${activeBot.username} is offline`
            : "Select a bot to send chat or /commands...";
    }

    function renderAll() {
        renderTelemetryAndKpis();
        syncSettingsInputs();
        renderIpMeters();
        renderLaunchControls();
        renderFleet();
        renderLogBotSelector();
    }

    // Live Terminal Logs
    function classifyLogClass(text) {
        const lower = String(text || "").toLowerCase();
        if (text.includes("[AUTH-MSA]")) return "is-tpa";
        if (text.includes("[TASK:")) return "is-task";
        if (text.includes("[TPA-AUTO]") || text.includes("[TPA-CONFIG]")) return "is-tpa";
        if (/\[pm\]/i.test(text)) return "is-pm";
        if (text.includes("[SECURITY]")) return "is-security";
        if (
            lower.includes("error") ||
            lower.includes("kicked") ||
            lower.includes("disconnected") ||
            lower.includes("timed out") ||
            lower.includes("rate-limited")
        ) {
            return "is-error";
        }
        if (
            lower.includes("joined (") ||
            lower.includes("authme login") ||
            lower.includes("authme registration") ||
            text.includes("[CMD] Sent:")
        ) {
            return "is-success";
        }
        if (text.includes("[MANAGER]") || text.includes("[BROADCAST]")) return "is-manager";
        if (text.includes("[CHAT:")) return "is-chat";
        return "";
    }

    function matchesLogFilter(entry) {
        const q = (state.logFilter || "").trim().toLowerCase();
        if (!q) return true;
        return String(entry?.text || "").toLowerCase().includes(q);
    }

    function createTerminalLineEl(entry) {
        const line = document.createElement("div");
        line.className = "log-line";

        const ts = document.createElement("span");
        ts.className = "log-ts";
        ts.textContent = `[${formatTime(entry.ts)}]`;

        const msg = document.createElement("span");
        msg.className = `log-msg ${classifyLogClass(entry.text)}`.trim();
        if (entry.stream === "stderr") msg.classList.add("is-error");
        msg.textContent = entry.text;

        line.appendChild(ts);
        line.appendChild(msg);
        return line;
    }

    function renderFilteredTerminal() {
        terminalOutput.replaceChildren();
        if (!state.selectedLogBot) {
            const emptyMsg = document.createElement("div");
            emptyMsg.className = "terminal-empty";
            emptyMsg.append("Select a bot and click ");
            const strongLogs = document.createElement("strong");
            strongLogs.textContent = "Logs";
            emptyMsg.appendChild(strongLogs);
            emptyMsg.append(" to stream live output.");
            terminalOutput.appendChild(emptyMsg);
            return;
        }

        if (state.currentLogEntries.length === 0) {
            const empty = document.createElement("div");
            empty.className = "terminal-empty";
            empty.textContent = `Waiting for logs from ${state.selectedLogBot}...`;
            terminalOutput.appendChild(empty);
            return;
        }

        const matched = state.currentLogEntries.filter(matchesLogFilter);
        if (matched.length === 0) {
            const noMatch = document.createElement("div");
            noMatch.className = "terminal-empty";
            noMatch.textContent = `No logs match "${state.logFilter.trim()}".`;
            terminalOutput.appendChild(noMatch);
            return;
        }

        for (const entry of matched) {
            terminalOutput.appendChild(createTerminalLineEl(entry));
        }

        if (autoScrollCheckbox.checked) {
            terminalOutput.scrollTop = terminalOutput.scrollHeight;
        }
    }

    function appendTerminalLine(entry, record = true) {
        if (record) {
            state.currentLogEntries.push(entry);
            if (state.currentLogEntries.length > 500) {
                state.currentLogEntries.shift();
            }
        }

        if (!matchesLogFilter(entry)) return;

        const emptyEl = terminalOutput.querySelector(".terminal-empty");
        if (emptyEl) emptyEl.remove();

        terminalOutput.appendChild(createTerminalLineEl(entry));

        while (terminalOutput.children.length > 500) {
            terminalOutput.removeChild(terminalOutput.firstChild);
        }

        if (autoScrollCheckbox.checked) {
            terminalOutput.scrollTop = terminalOutput.scrollHeight;
        }
    }

    function selectLogBot(username) {
        if (!username) {
            if (state.logSource) {
                state.logSource.close();
                state.logSource = null;
            }
            state.selectedLogBot = null;
            state.currentLogEntries = [];
            logStreamBadge.classList.add("hidden");
            renderFilteredTerminal();
            renderFleet();
            updateChatInputState();
            return;
        }

        state.selectedLogBot = username;
        state.currentLogEntries = [];
        logBotSelect.value = username;
        renderFleet();
        updateChatInputState();

        if (state.logSource) {
            state.logSource.close();
            state.logSource = null;
        }

        terminalOutput.replaceChildren();
        logStreamBadge.classList.remove("hidden");

        const es = new EventSource(`/api/bots/${encodeURIComponent(username)}/logs`);
        state.logSource = es;

        es.addEventListener("history", (event) => {
            const data = JSON.parse(event.data);
            state.currentLogEntries = Array.isArray(data.logs) ? data.logs.slice(-500) : [];
            renderFilteredTerminal();
        });

        es.addEventListener("log", (event) => {
            appendTerminalLine(JSON.parse(event.data), true);
        });
    }

    // Actions
    async function handleLaunchSubmit(event) {
        event.preventDefault();
        hideAlert(launchAlert);

        const parsedServer = parseTargetServerInput(targetServerInput.value);
        if (parsedServer.error) {
            showAlert(launchAlert, parsedServer.error, "error");
            return;
        }

        const count = Number(batchCountSlider.value) || 1;
        const authMode = getAuthToggleValue(botAuthToggle);
        const password = authMode === "microsoft" ? "" : botPasswordInput.value;
        const rememberPassword = authMode === "microsoft" ? false : rememberPasswordCheckbox.checked;
        const bindIp = bindIpSelect.value;

        const payload = {
            auth: authMode,
            password,
            rememberPassword,
            bindIp,
            serverMode: "custom",
            serverHost: parsedServer.serverHost,
            serverPort: parsedServer.serverPort,
        };

        launchBtn.disabled = true;
        try {
            if (count > 1) {
                const rawPrefix = botNameInput.value.trim().replace(/_+$/, "");
                payload.prefix = rawPrefix;
                payload.count = count;
                const res = await apiFetch("/api/bots/launch-batch", {
                    method: "POST",
                    body: JSON.stringify(payload),
                });
                showAlert(
                    launchAlert,
                    `Launched ${res.launched.length} bot(s) (${res.launched.map((b) => b.username).join(", ")}).`,
                    "success"
                );
                if (res.launched.length > 0) selectLogBot(res.launched[0].username);
            } else {
                payload.username = botNameInput.value.trim();
                const res = await apiFetch("/api/bots/launch", {
                    method: "POST",
                    body: JSON.stringify(payload),
                });
                showAlert(
                    launchAlert,
                    `Launched ${res.bot.username} -> ${res.bot.serverHost}:${res.bot.serverPort} via ${res.bot.bindIp}.`,
                    "success"
                );
                botNameInput.value = "";
                selectLogBot(res.bot.username);
            }
            botPasswordInput.value = "";
        } catch (err) {
            showAlert(launchAlert, err.message, "error");
        } finally {
            renderLaunchControls();
        }
    }

    async function handleBulkAction(endpoint, btn, labelBuilder) {
        hideAlert(launchAlert);
        btn.disabled = true;
        try {
            const res = await apiFetch(endpoint, { method: "POST" });
            showAlert(launchAlert, labelBuilder(res), "success");
        } catch (err) {
            showAlert(launchAlert, err.message, "error");
        } finally {
            btn.disabled = false;
        }
    }

    async function handleStart(bot, controlEl) {
        hideAlert(launchAlert);
        const isMicrosoft = bot.auth === "microsoft";
        if ((!isMicrosoft && !bot.hasPassword) || !bot.serverHost || !bot.serverPort) {
            openStartModal(bot);
            return;
        }

        controlEl.disabled = true;
        try {
            await apiFetch(`/api/bots/${encodeURIComponent(bot.username)}/start`, {
                method: "POST",
                body: JSON.stringify({}),
            });
            selectLogBot(bot.username);
        } catch (err) {
            if (err.code === "PASSWORD_REQUIRED" || err.status === 409 || err.status === 400) {
                openStartModal(bot, err.message);
            } else {
                showAlert(launchAlert, err.message, "error");
            }
        } finally {
            controlEl.disabled = false;
        }
    }

    async function handleStop(username, controlEl) {
        hideAlert(launchAlert);
        controlEl.disabled = true;
        try {
            await apiFetch(`/api/bots/${encodeURIComponent(username)}/stop`, {
                method: "POST",
            });
        } catch (err) {
            showAlert(launchAlert, err.message, "error");
        } finally {
            controlEl.disabled = false;
        }
    }

    async function handleRestart(bot, btn) {
        hideAlert(launchAlert);
        btn.disabled = true;
        try {
            await apiFetch(`/api/bots/${encodeURIComponent(bot.username)}/restart`, {
                method: "POST",
                body: JSON.stringify({}),
            });
            selectLogBot(bot.username);
        } catch (err) {
            if (err.code === "PASSWORD_REQUIRED") {
                openStartModal(bot, err.message);
            } else {
                showAlert(launchAlert, err.message, "error");
            }
        } finally {
            btn.disabled = false;
        }
    }

    async function handleDelete(username, btn) {
        if (!window.confirm(`Delete saved bot "${username}"? If running, it will be stopped.`)) {
            return;
        }
        hideAlert(launchAlert);
        btn.disabled = true;
        try {
            await apiFetch(`/api/bots/${encodeURIComponent(username)}`, {
                method: "DELETE",
            });
            if (state.selectedLogBot === username) {
                selectLogBot("");
            }
        } catch (err) {
            showAlert(launchAlert, err.message, "error");
        } finally {
            btn.disabled = false;
        }
    }

    async function handleToggleReserveIp(ip, reserved, btn) {
        hideAlert(launchAlert);
        btn.disabled = true;
        try {
            const res = await apiFetch("/api/ips/reserve", {
                method: "POST",
                body: JSON.stringify({ ip, reserved }),
            });
            state.ipUsage = res.ipUsage || state.ipUsage;
            renderAll();
        } catch (err) {
            showAlert(launchAlert, err.message, "error");
        } finally {
            btn.disabled = false;
        }
    }

    async function handleRescanIps() {
        rescanIpsBtn.disabled = true;
        const orig = rescanIpsBtn.textContent;
        rescanIpsBtn.textContent = "Scanning...";
        try {
            const res = await apiFetch("/api/ips/rescan", { method: "POST" });
            state.ipUsage = res.ipUsage || [];
            renderAll();
            rescanIpsBtn.textContent = `${state.ipUsage.length} IP(s)`;
            setTimeout(() => {
                rescanIpsBtn.textContent = orig;
            }, 1500);
        } catch (err) {
            showAlert(launchAlert, err.message, "error");
            rescanIpsBtn.textContent = orig;
        } finally {
            rescanIpsBtn.disabled = false;
        }
    }

    async function handleSaveDefaultServer(event) {
        event.preventDefault();
        hideAlert(settingsAlert);

        saveDefaultBtn.disabled = true;
        try {
            const res = await apiFetch("/api/settings", {
                method: "PUT",
                body: JSON.stringify({
                    defaultMcHost: defaultHostInput.value.trim(),
                    defaultMcPort: defaultPortInput.value.trim(),
                    mcVersion: mcVersionInput.value.trim(),
                    botSkin: botSkinInput.value.trim(),
                    maxBotsPerIp: maxBotsPerIpInput ? maxBotsPerIpInput.value.trim() : 10,
                }),
            });
            state.settings = res.settings;
            state.settingsDirty = false;
            if (Number.isInteger(res.maxBotsPerIp)) {
                state.config.maxBotsPerIp = res.maxBotsPerIp;
            } else if (Number.isInteger(res.settings?.maxBotsPerIp)) {
                state.config.maxBotsPerIp = res.settings.maxBotsPerIp;
            }
            if (Array.isArray(res.ipUsage)) {
                state.ipUsage = res.ipUsage;
            }
            state.targetServerTouched = false;
            renderAll();
            checkSettingsDirty();
            showAlert(settingsAlert, "Server & client settings saved to /data/settings.json.", "success");
        } catch (err) {
            showAlert(settingsAlert, err.message, "error");
        } finally {
            saveDefaultBtn.disabled = false;
        }
    }

    async function handleAddTrustedPlayer(event) {
        event.preventDefault();
        hideAlert(botSettingsAlert);

        const username = tpaPlayerInput.value.trim();
        if (!/^[A-Za-z0-9_]{3,16}$/.test(username)) {
            showAlert(
                botSettingsAlert,
                "Username must be 3–16 characters (letters, numbers, underscores only).",
                "error"
            );
            return;
        }

        const modeEl = document.querySelector('input[name="tpaMode"]:checked');
        const mode = modeEl ? modeEl.value : "both";

        const tpaList = parseTrustArray(state.settings.tpaTrustList || []);
        const tpahereList = parseTrustArray(state.settings.tpahereTrustList || []);
        const lower = username.toLowerCase();

        if ((mode === "both" || mode === "tpa") && !tpaList.some((n) => n.toLowerCase() === lower)) {
            tpaList.push(username);
        }
        if ((mode === "both" || mode === "tpahere") && !tpahereList.some((n) => n.toLowerCase() === lower)) {
            tpahereList.push(username);
        }

        tpaAddBtn.disabled = true;
        try {
            const res = await apiFetch("/api/settings", {
                method: "PUT",
                body: JSON.stringify({
                    tpaTrustList: tpaList,
                    tpahereTrustList: tpahereList,
                }),
            });
            state.settings = res.settings;
            syncSettingsInputs(true);
            tpaPlayerInput.value = "";
            const modeLabel = mode === "both" ? "both global lists" : mode === "tpa" ? "Global TPA list" : "Global TPA-HERE list";
            showAlert(botSettingsAlert, `Saved "${username}" to ${modeLabel} and synced active bots.`, "success");
        } catch (err) {
            showAlert(botSettingsAlert, err.message, "error");
        } finally {
            tpaAddBtn.disabled = false;
        }
    }

    async function handleRemoveTrustedPlayer(listType, username, btn) {
        hideAlert(botSettingsAlert);
        btn.disabled = true;

        const tpaList = parseTrustArray(state.settings.tpaTrustList || []);
        const tpahereList = parseTrustArray(state.settings.tpahereTrustList || []);
        const lower = username.toLowerCase();

        const nextTpa = listType === "tpa" ? tpaList.filter((n) => n.toLowerCase() !== lower) : tpaList;
        const nextTpahere =
            listType === "tpahere"
                ? tpahereList.filter((n) => n.toLowerCase() !== lower)
                : tpahereList;

        try {
            const res = await apiFetch("/api/settings", {
                method: "PUT",
                body: JSON.stringify({
                    tpaTrustList: nextTpa,
                    tpahereTrustList: nextTpahere,
                }),
            });
            state.settings = res.settings;
            syncSettingsInputs(true);
        } catch (err) {
            showAlert(botSettingsAlert, err.message, "error");
            btn.disabled = false;
        }
    }

    async function handleAddPerBotPlayer(botUsername, mode, rawPlayer, addBtn, inputEl) {
        hideAlert(botSettingsAlert);
        const player = String(rawPlayer || "").trim();
        if (!/^[A-Za-z0-9_]{3,16}$/.test(player)) {
            showAlert(
                botSettingsAlert,
                "Player username must be 3–16 characters (letters, numbers, underscores only).",
                "error"
            );
            inputEl.focus();
            return;
        }

        addBtn.disabled = true;
        try {
            const res = await apiFetch(`/api/bots/${encodeURIComponent(botUsername)}/tpa`, {
                method: "POST",
                body: JSON.stringify({ player, mode }),
            });
            state.settings = res.settings;
            state.perBotDrafts.set(botUsername.toLowerCase(), { mode, value: "" });
            syncSettingsInputs(true);
            const modeLabel = mode === "both" ? "TPA & TPA-HERE" : mode === "tpa" ? "TPA" : "TPA-HERE";
            showAlert(
                botSettingsAlert,
                `Added "${player}" (${modeLabel}) for ${botUsername}.`,
                "success"
            );
        } catch (err) {
            showAlert(botSettingsAlert, err.message, "error");
        } finally {
            addBtn.disabled = false;
        }
    }

    async function handleRemovePerBotPlayer(botUsername, listType, player, btn) {
        hideAlert(botSettingsAlert);
        btn.disabled = true;
        try {
            const res = await apiFetch(`/api/bots/${encodeURIComponent(botUsername)}/tpa`, {
                method: "DELETE",
                body: JSON.stringify({ player, listType }),
            });
            state.settings = res.settings;
            syncSettingsInputs(true);
        } catch (err) {
            showAlert(botSettingsAlert, err.message, "error");
            btn.disabled = false;
        }
    }

    function getAuthToggleValue(toggleEl) {
        if (!toggleEl) return "offline";
        const activeBtn = toggleEl.querySelector(".auth-toggle-btn.is-active");
        return activeBtn && activeBtn.dataset.auth === "microsoft" ? "microsoft" : "offline";
    }

    function setAuthToggleValue(toggleEl, authMode) {
        if (!toggleEl) return;
        const nextMode = authMode === "microsoft" ? "microsoft" : "offline";
        toggleEl.querySelectorAll(".auth-toggle-btn").forEach((btn) => {
            const isActive = btn.dataset.auth === nextMode;
            btn.classList.toggle("is-active", isActive);
            btn.setAttribute("aria-pressed", String(isActive));
        });
    }

    function syncLauncherAuthUI() {
        const isMsa = getAuthToggleValue(botAuthToggle) === "microsoft";
        if (botMsaHelper) botMsaHelper.classList.toggle("hidden", !isMsa);
        if (botPasswordField) botPasswordField.classList.toggle("hidden", isMsa);
        if (botPasswordInput) botPasswordInput.disabled = Boolean(isMsa);
        if (rememberPasswordCheckbox) rememberPasswordCheckbox.disabled = Boolean(isMsa);
    }

    function syncModalAuthUI(bot = state.modalBot) {
        const isMsa = getAuthToggleValue(modalAuthToggle) === "microsoft";
        if (modalMsaHelper) modalMsaHelper.classList.toggle("hidden", !isMsa);
        if (modalPasswordField) modalPasswordField.classList.toggle("hidden", isMsa);
        if (modalPasswordInput) {
            modalPasswordInput.disabled = Boolean(isMsa);
            modalPasswordInput.required = !isMsa && !(bot && bot.hasPassword);
        }
        if (modalRememberCheckbox) modalRememberCheckbox.disabled = Boolean(isMsa);
        if (startModalDesc && bot) {
            startModalDesc.textContent = isMsa
                ? "Microsoft (Premium) account selected. Check the Console after starting for the one-time microsoft.com/link code if login is needed."
                : bot.hasPassword
                ? "Adjust target server or Bind IP, or enter a new password if needed."
                : "Enter AuthMe password to launch (checked box saves it encrypted for 1-click restarts).";
        }
    }

    function openStartModal(bot, initialError = "") {
        state.modalBot = bot;
        startModalTitle.textContent = `Start ${bot.username}`;
        setAuthToggleValue(modalAuthToggle, bot.auth === "microsoft" ? "microsoft" : "offline");
        modalPasswordInput.value = "";
        syncModalAuthUI(bot);
        modalHostInput.value = bot.serverHost || state.settings.defaultMcHost || "";
        modalPortInput.value = bot.serverPort || state.settings.defaultMcPort || "";
        populateIpDropdown(modalBindIpSelect, true, bot.bindIp);

        if (initialError) showAlert(modalError, initialError, "error");
        else hideAlert(modalError);

        startModal.classList.remove("hidden");
        if (getAuthToggleValue(modalAuthToggle) === "microsoft") {
            modalHostInput.focus();
        } else {
            modalPasswordInput.focus();
        }
    }

    function closeStartModal() {
        state.modalBot = null;
        startModal.classList.add("hidden");
        hideAlert(modalError);
    }

    async function handleModalSubmit(event) {
        event.preventDefault();
        if (!state.modalBot) return;
        hideAlert(modalError);

        const bot = state.modalBot;
        const nextAuth = modalAuthToggle ? getAuthToggleValue(modalAuthToggle) : bot.auth || "offline";
        try {
            await apiFetch(`/api/bots/${encodeURIComponent(bot.username)}/start`, {
                method: "POST",
                body: JSON.stringify({
                    auth: nextAuth,
                    password: nextAuth === "microsoft" ? "" : modalPasswordInput.value,
                    rememberPassword: nextAuth === "microsoft" ? false : modalRememberCheckbox.checked,
                    bindIp: modalBindIpSelect.value,
                    serverMode: "custom",
                    serverHost: modalHostInput.value.trim(),
                    serverPort: modalPortInput.value.trim(),
                }),
            });
            closeStartModal();
            selectLogBot(bot.username);
        } catch (err) {
            showAlert(modalError, err.message, "error");
        }
    }

    async function handleBroadcastSubmit(event) {
        event.preventDefault();
        if (consoleAlert) hideAlert(consoleAlert);
        if (!broadcastInput) return;
        const message = broadcastInput.value.trim();
        if (!message) return;

        broadcastInput.value = "";
        try {
            const res = await apiFetch("/api/bots/chat-all", {
                method: "POST",
                body: JSON.stringify({ message }),
            });
            const notice = `Broadcast queued "${message}" to ${res.count} Online bot(s) (${res.staggerMs}ms stagger).`;
            if (state.selectedLogBot) {
                appendTerminalLine(
                    {
                        ts: new Date().toISOString(),
                        stream: "system",
                        text: `[BROADCAST] ${notice}`,
                    },
                    true
                );
            } else if (consoleAlert) {
                showAlert(consoleAlert, notice, "success");
            }
        } catch (err) {
            if (consoleAlert) showAlert(consoleAlert, err.message, "error");
        }
    }

    async function handleChatSubmit(event) {
        event.preventDefault();
        if (consoleAlert) hideAlert(consoleAlert);
        if (!state.selectedLogBot) return;
        const message = chatInput.value.trim();
        if (!message) return;

        chatInput.value = "";
        try {
            await apiFetch(`/api/bots/${encodeURIComponent(state.selectedLogBot)}/chat`, {
                method: "POST",
                body: JSON.stringify({ message }),
            });
        } catch (err) {
            if (consoleAlert) showAlert(consoleAlert, err.message, "error");
        }
    }

    async function handleLogout() {
        await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
        window.location.href = "/login";
    }

    // SSE Stream
    function connectStateStream() {
        if (state.stateSource) state.stateSource.close();

        const es = new EventSource("/api/events");
        state.stateSource = es;

        es.addEventListener("snapshot", (event) => {
            const payload = JSON.parse(event.data);
            state.config = payload.config || state.config;
            state.settings = payload.settings || state.settings;
            state.ipUsage = payload.ipUsage || [];
            state.hostMetrics = payload.hostMetrics || state.hostMetrics;
            state.bots = payload.bots || [];
            renderAll();

            if (!state.selectedLogBot && state.bots.length > 0) {
                selectLogBot(state.bots[0].username);
            }
        });

        es.addEventListener("state", (event) => {
            const payload = JSON.parse(event.data);
            if (payload.config) state.config = payload.config;
            if (payload.settings) state.settings = payload.settings;
            if (payload.hostMetrics) state.hostMetrics = payload.hostMetrics;
            state.ipUsage = payload.ipUsage || [];
            state.bots = payload.bots || [];
            renderAll();
        });

        es.onerror = async () => {
            try {
                const probe = await fetch("/api/status");
                if (probe.status === 401) window.location.href = "/login";
            } catch {}
        };
    }

    // Event bindings
    for (const btn of document.querySelectorAll(".nav-tab, .mobile-nav-btn")) {
        btn.addEventListener("click", () => setView(btn.dataset.view));
    }

    if (fleetFilterGroup) {
        for (const btn of fleetFilterGroup.querySelectorAll(".filter-btn")) {
            btn.addEventListener("click", () => {
                state.fleetFilter = btn.dataset.filter || "all";
                renderFleet();
            });
        }
    }

    gridViewBtn.addEventListener("click", () => {
        state.fleetDisplay = "grid";
        renderFleet();
    });
    listViewBtn.addEventListener("click", () => {
        state.fleetDisplay = "list";
        renderFleet();
    });

    targetServerInput.addEventListener("input", () => {
        state.targetServerTouched = true;
    });
    useDefaultServerBtn.addEventListener("click", () => {
        const defStr = formatServerDisplay(
            state.settings.defaultMcHost,
            state.settings.defaultMcPort
        );
        if (defStr) {
            targetServerInput.value = defStr;
            state.targetServerTouched = false;
        }
    });

    togglePasswordBtn.addEventListener("click", () => {
        const isPass = botPasswordInput.type === "password";
        botPasswordInput.type = isPass ? "text" : "password";
        togglePasswordBtn.textContent = isPass ? "Hide" : "Show";
    });

    if (botAuthToggle) {
        botAuthToggle.addEventListener("click", (event) => {
            const btn = event.target.closest(".auth-toggle-btn");
            if (!btn) return;
            setAuthToggleValue(botAuthToggle, btn.dataset.auth);
            syncLauncherAuthUI();
        });
        syncLauncherAuthUI();
    }
    if (modalAuthToggle) {
        modalAuthToggle.addEventListener("click", (event) => {
            const btn = event.target.closest(".auth-toggle-btn");
            if (!btn) return;
            setAuthToggleValue(modalAuthToggle, btn.dataset.auth);
            syncModalAuthUI(state.modalBot);
        });
    }
    botNameInput.addEventListener("input", updateLauncherUI);
    batchCountSlider.addEventListener("input", updateLauncherUI);

    if (themeToggleBtn) {
        themeToggleBtn.addEventListener("click", () => {
            const current = document.documentElement.dataset.theme === "light" ? "light" : "dark";
            applyTheme(current === "light" ? "dark" : "light");
        });
    }
    logoutBtn.addEventListener("click", handleLogout);
    launchForm.addEventListener("submit", handleLaunchSubmit);
    startAllBtn.addEventListener("click", () =>
        handleBulkAction("/api/bots/start-all", startAllBtn, (r) =>
            `Started ${r.started.length} bot(s)` +
            (r.skipped.length ? `; skipped ${r.skipped.length} (${r.skipped[0].reason})` : ".")
        )
    );
    stopFleetBtn.addEventListener("click", () =>
        handleBulkAction("/api/bots/stop-all", stopFleetBtn, (r) =>
            `Stopped ${r.stopped.length} bot(s).`
        )
    );
    restartFleetBtn.addEventListener("click", () =>
        handleBulkAction("/api/bots/restart-all", restartFleetBtn, (r) =>
            `Restarted ${r.restarted.length} bot(s)` +
            (r.skipped.length ? `; skipped ${r.skipped.length}.` : ".")
        )
    );

    rescanIpsBtn.addEventListener("click", handleRescanIps);

    defaultServerForm.addEventListener("submit", handleSaveDefaultServer);
    for (const inputEl of [
        defaultHostInput,
        defaultPortInput,
        mcVersionInput,
        botSkinInput,
        maxBotsPerIpInput,
    ]) {
        if (inputEl) {
            inputEl.addEventListener("input", checkSettingsDirty);
        }
    }
    tpaAddForm.addEventListener("submit", handleAddTrustedPlayer);
    if (perBotOnlineOnly) {
        perBotOnlineOnly.addEventListener("change", () => renderPerBotTpaTable(true));
    }

    logBotSelect.addEventListener("change", () => selectLogBot(logBotSelect.value));
    if (logFilterInput) {
        logFilterInput.addEventListener("input", () => {
            state.logFilter = logFilterInput.value;
            renderFilteredTerminal();
        });
    }
    if (broadcastForm) {
        broadcastForm.addEventListener("submit", handleBroadcastSubmit);
    }
    clearLogsBtn.addEventListener("click", () => {
        state.currentLogEntries = [];
        renderFilteredTerminal();
    });
    chatForm.addEventListener("submit", handleChatSubmit);

    modalCancelBtn.addEventListener("click", closeStartModal);
    startModalForm.addEventListener("submit", handleModalSubmit);
    startModal.addEventListener("click", (e) => {
        if (e.target === startModal) closeStartModal();
    });

    // Tick uptime every second
    setInterval(() => {
        const nodes = document.querySelectorAll("[data-started-at]");
        for (const el of nodes) {
            const ts = el.dataset.startedAt;
            if (!ts) continue;
            if (el.dataset.uptimeOnly === "1") {
                el.textContent = formatUptime(ts);
            } else {
                const ping = el.dataset.ping ? `${el.dataset.ping}ms • ` : "";
                el.textContent = `${ping}${formatUptime(ts)}`;
            }
        }
    }, 1000);

    // Boot
    connectStateStream();
})();
