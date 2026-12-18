(() => {
  "use strict";

  const SETTINGS_KEY = "ytmSettings";
  const STATS_KEY = "ytmSyncedStats";

  const DEFAULTS = {
    hideSidebar: false,
    hidePlayerBar: false,
    ambient: true
  };

  const CHECKBOXES = {
    hideSidebar: "opt-hide-sidebar",
    hidePlayerBar: "opt-hide-player-bar",
    ambient: "opt-ambient"
  };

  function readSettings() {
    return new Promise((resolve) => {
      if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) {
        resolve({ ...DEFAULTS });
        return;
      }
      chrome.storage.local.get([SETTINGS_KEY], (res) => {
        const stored = res && res[SETTINGS_KEY];
        resolve({ ...DEFAULTS, ...(stored && typeof stored === "object" ? stored : {}) });
      });
    });
  }

  function writeSettings(settings) {
    if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) return;
    chrome.storage.local.set({ [SETTINGS_KEY]: settings });
  }

  function readStats() {
    return new Promise((resolve) => {
      if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) {
        resolve([]);
        return;
      }
      chrome.storage.local.get([STATS_KEY], (res) => {
        const stored = res && res[STATS_KEY];
        resolve(Array.isArray(stored) ? stored : []);
      });
    });
  }

  function writeStats(list) {
    if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) return;
    chrome.storage.local.set({ [STATS_KEY]: list });
  }

  function formatWhen(stamp) {
    const date = new Date(stamp);
    if (!date || !isFinite(date.getTime())) return "";
    const today = new Date();
    const sameDay =
      date.getDate() === today.getDate() &&
      date.getMonth() === today.getMonth() &&
      date.getFullYear() === today.getFullYear();
    const time = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
    if (sameDay) return time;
    return `${date.getDate()}/${date.getMonth() + 1} ${time}`;
  }

  function renderStats(list) {
    const count = document.getElementById("stat-count");
    const last = document.getElementById("stat-last");
    const ul = document.getElementById("stat-list");
    if (!count || !last || !ul) return;

    count.textContent = String(list.length);
    last.textContent = list.length ? formatWhen(list[0].at) : "Belum ada";

    ul.textContent = "";
    if (!list.length) {
      const li = document.createElement("li");
      li.className = "empty";
      li.textContent = "Belum ada lagu yang tercatat.";
      ul.appendChild(li);
      return;
    }
    for (const entry of list.slice(0, 10)) {
      const li = document.createElement("li");
      const name = document.createElement("span");
      name.className = "name";
      name.textContent = `${entry.title} - ${entry.artist}`;
      name.title = `${entry.title} - ${entry.artist}`;
      const when = document.createElement("span");
      when.className = "when";
      when.textContent = formatWhen(entry.at);
      li.appendChild(name);
      li.appendChild(when);
      ul.appendChild(li);
    }
  }

  async function init() {
    const settings = await readSettings();
    // The switches are written one after the other, so the values that were
    // read at the start are not enough: the set is kept up to date here.
    const current = { ...settings };
    for (const [key, id] of Object.entries(CHECKBOXES)) {
      const box = document.getElementById(id);
      if (!box) continue;
      box.checked = Boolean(current[key]);
      box.addEventListener("change", () => {
        current[key] = box.checked;
        writeSettings({ ...current });
      });
    }

    const list = await readStats();
    renderStats(list);

    const reset = document.getElementById("btn-reset-stats");
    if (reset) {
      reset.addEventListener("click", async () => {
        writeStats([]);
        renderStats([]);
      });
    }
  }

  init();
})();
