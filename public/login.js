"use strict";

(() => {
    const THEME_KEY = "mf_theme";
    const themeToggleBtn = document.getElementById("themeToggleBtn");

    function applyTheme(theme) {
        const next = theme === "light" ? "light" : "dark";
        document.documentElement.dataset.theme = next;
        try {
            localStorage.setItem(THEME_KEY, next);
        } catch {}
    }

    try {
        const savedTheme = localStorage.getItem(THEME_KEY);
        applyTheme(savedTheme === "light" ? "light" : "dark");
    } catch {
        applyTheme("dark");
    }

    if (themeToggleBtn) {
        themeToggleBtn.addEventListener("click", () => {
            const current = document.documentElement.dataset.theme === "light" ? "light" : "dark";
            applyTheme(current === "light" ? "dark" : "light");
        });
    }

    const form = document.getElementById("loginForm");
    const usernameInput = document.getElementById("loginUsername");
    const passwordInput = document.getElementById("loginPassword");
    const alertEl = document.getElementById("loginAlert");
    const submitBtn = document.getElementById("loginBtn");

    if (!form) return;

    form.addEventListener("submit", async (e) => {
        e.preventDefault();
        alertEl.classList.add("hidden");
        alertEl.textContent = "";
        submitBtn.disabled = true;

        try {
            const res = await fetch("/api/auth/login", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    username: usernameInput.value.trim(),
                    password: passwordInput.value,
                }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.error || `Login failed (${res.status})`);
            }
            window.location.href = "/";
        } catch (err) {
            alertEl.textContent = err.message;
            alertEl.classList.remove("hidden");
            passwordInput.value = "";
            passwordInput.focus();
        } finally {
            submitBtn.disabled = false;
        }
    });
})();
