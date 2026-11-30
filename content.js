(() => {
  "use strict";

  const isEnabled = true;
  const MAX_VISIBLE_LINES = 7;
  const LRCLIB_ENDPOINT = "https://lrclib.net/api/search";
  const FETCH_RETRY_COOLDOWN_MS = 8000;

  let activeTrackKey = "";
  let renderedTrackKey = "";
  let lyricItems = [];
  let fsLyricItems = [];
  let activeIndex = -1;
  let lastWindowStart = -1;
  let trackOffsetSec = 0;
  let lastTabSelected = false;
  let pollTimer = null;
  let syncedLyricsCache = new Map();
  let savedOffsetsMap = {};
  let fetchInFlightKey = "";
  let boundVideoEl = null;
  let userScrolledAt = 0;
  let fsLyricsEnabled = true;
  let autoTabDoneKey = "";
  let autoTabRequestedKey = "";
  let nativeLyricsSnapshot = { text: "", lines: [], unavailable: false };
  let nativeTextBeforeTrackChange = "";
  let wasPlayerFullscreen = false;
  let pendingDurationKey = "";
  let pendingDurationSince = 0;
  let programmaticScrollUntil = 0;
  let lastEyeLevelCheck = 0;
  let eyeLevelFrame = 0;
  let lastSpacerHeight = 0;
  let metaAnimating = false;
  let metaAnimationTimer = null;

  const PAUSE_CONFIG = {
    introMinGapSec: 7.0,
    midMinGapSec: 9.5,
    vocalHoldBeforeBreakSec: 3.2,
    minBreakWidthSec: 4.5,
    sectionShiftGapSec: 7.5
  };

  if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
    chrome.storage.local.get(["ytmTrackOffsets", "ytmFsLyricsEnabled"], (res) => {
      if (res && typeof res.ytmTrackOffsets === "object" && res.ytmTrackOffsets !== null) {
        savedOffsetsMap = res.ytmTrackOffsets;
        if (activeTrackKey && typeof savedOffsetsMap[activeTrackKey] === "number") {
          trackOffsetSec = savedOffsetsMap[activeTrackKey];
          updateOffsetUI();
          syncHighlight(true);
        }
      }
      if (res && typeof res.ytmFsLyricsEnabled === "boolean") {
        fsLyricsEnabled = res.ytmFsLyricsEnabled;
        updateFsToggleUI();
      }
    });
  }

  function persistTrackOffset(key, offsetVal) {
    if (!key) return;
    if (Math.abs(offsetVal) < 0.05) {
      delete savedOffsetsMap[key];
    } else {
      savedOffsetsMap[key] = Number(offsetVal.toFixed(2));
    }

    const keys = Object.keys(savedOffsetsMap);
    if (keys.length > 200) {
      delete savedOffsetsMap[keys[0]];
    }

    if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
      chrome.storage.local.set({ ytmTrackOffsets: savedOffsetsMap });
    }
  }

  function formatSec(secVal) {
    if (!isFinite(secVal) || secVal < 0) return "0:00";
    const total = Math.floor(secVal);
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  function getVideoEl() {
    // The song video lives in #song-video. Pre-roll ads are rendered in their
    // own element, and picking one of those would freeze the playback clock.
    const songVideos = Array.from(document.querySelectorAll("#song-video video"));
    const pool = songVideos.length
      ? songVideos
      : Array.from(document.querySelectorAll("#movie_player video"));
    if (!pool.length) return null;

    // A playing video wins over a paused one, a loaded one over an unloaded
    // one, and the longest one over a short clip.
    const score = (v) => {
      const dur = isFinite(v.duration) && v.duration > 0 ? v.duration : 0;
      return (v.paused ? 0 : 1) * 1e9 + (v.readyState > 0 ? 1 : 0) * 1e6 + dur;
    };

    let best = null;
    let bestScore = -1;
    for (let i = 0; i < pool.length; i++) {
      const s = score(pool[i]);
      if (s > bestScore) {
        bestScore = s;
        best = pool[i];
      }
    }
    return best;
  }

  function getVideoIdFromUrl() {
    try {
      return new URL(window.location.href).searchParams.get("v") || "";
    } catch {
      return "";
    }
  }

  function getTrackInfo() {
    const titleEl = document.querySelector("ytmusic-player-bar .title");
    const bylineEl = document.querySelector("ytmusic-player-bar .byline");

    const title = titleEl ? titleEl.textContent.trim() : "Unknown Track";
    const rawByline = bylineEl ? bylineEl.textContent.trim() : "";
    const artist = rawByline.split("•")[0].trim() || "Unknown Artist";
    const videoId = getVideoIdFromUrl();

    return { title, artist, videoId };
  }

  function cleanSearchTitle(title) {
    return title
      .replace(/\(official\s*(music\s*)?video\)/gi, "")
      .replace(/\(official\s*audio\)/gi, "")
      .replace(/\(lyric\s*video\)/gi, "")
      .replace(/\[[^\]]*\]/g, "")
      .replace(/\(feat\.[^)]*\)/gi, "")
      .replace(/\(ft\.[^)]*\)/gi, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function cleanSearchArtist(artist) {
    return artist
      .replace(/\s*-\s*Topic$/i, "")
      .split(",")[0]
      .split("&")[0]
      .trim();
  }

  const LRC_TIME_TAG = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

  function detectSpeaker(text) {
    const prefix = text.match(/^\s*v([12])\s*:\s*/i);
    if (prefix) {
      return { speaker: Number(prefix[1]), text: text.slice(prefix[0].length) };
    }
    const tag = text.match(/^\s*\[(male|female|man|woman|m|f)\]\s*/i);
    if (tag) {
      const speaker = /^(male|man|m)$/i.test(tag[1]) ? 1 : 2;
      return { speaker, text: text.slice(tag[0].length) };
    }
    return { speaker: 0, text };
  }

  function parseLRC(lrcText) {
    if (!lrcText || typeof lrcText !== "string") return [];
    const lines = [];

    for (const rawLine of lrcText.split(/\r?\n/)) {
      LRC_TIME_TAG.lastIndex = 0;
      const stamps = [];
      let match;
      let lastEnd = 0;
      while ((match = LRC_TIME_TAG.exec(rawLine)) !== null) {
        const min = parseInt(match[1], 10);
        const sec = parseInt(match[2], 10);
        const frac = match[3] || "0";
        const ms = parseInt(frac.padEnd(3, "0").slice(0, 3), 10);
        stamps.push(min * 60 + sec + ms / 1000);
        lastEnd = LRC_TIME_TAG.lastIndex;
      }
      if (!stamps.length) continue;

      const text = rawLine.slice(lastEnd).trim();
      if (!text) continue;

      const speakerInfo = detectSpeaker(text);
      for (const time of stamps) {
        lines.push({ time, text: speakerInfo.text, speaker: speakerInfo.speaker });
      }
    }

    return lines.sort((a, b) => a.time - b.time);
  }

  // YouTube Music reports a placeholder duration while the stream metadata
  // loads - 6 seconds, then 15, before the real length shows up. Picking
  // lyrics against that placeholder rejects every synced entry, so the plain
  // fallback would win and stay cached.
  function isPlaceholderDuration(duration) {
    return !duration || !isFinite(duration) || duration <= 20;
  }

  function pickBestSyncedCandidate(candidates, targetDuration) {
    const withSynced = candidates
      .map((item) => ({
        ...item,
        parsed: parseLRC(item.syncedLyrics || "")
      }))
      .filter((item) => item.parsed.length >= 2);

    if (withSynced.length === 0) return null;

    if (isPlaceholderDuration(targetDuration)) {
      return withSynced[0];
    }

    withSynced.sort((a, b) => {
      const diffA = typeof a.duration === "number" ? Math.abs(a.duration - targetDuration) : 9999;
      const diffB = typeof b.duration === "number" ? Math.abs(b.duration - targetDuration) : 9999;
      return diffA - diffB;
    });

    const best = withSynced[0];
    if (typeof best.duration === "number") {
      const gap = targetDuration - best.duration;
      // A large positive gap means the video holds more than one song
      // (mashup/medley): the lyrics cover only the first track, so they would
      // not match the second half. A large negative gap means a different
      // edit of the song, which is still the right lyrics.
      if (gap > 30) {
        return null;
      }
      // Only shift for a small lead-in.
      if (gap >= 3 && gap <= 20) {
        best.parsed = best.parsed.map((line) => ({
          ...line,
          time: line.time + gap
        }));
      }
    }

    return best;
  }

  function extractCreditsFromCandidate(candidate) {
    if (!candidate || typeof candidate !== "object") return { artist: "", album: "" };
    return {
      artist: candidate.artistName || "",
      album: candidate.albumName || ""
    };
  }

  function splitPlainLyrics(text) {
    const out = [];
    let blankPending = false;
    for (const raw of String(text || "").split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) {
        if (!blankPending) {
          out.push("");
          blankPending = true;
        }
        continue;
      }
      out.push(line);
      blankPending = false;
    }
    return out;
  }

  function extractNativeDomLyrics(scope) {
    // Without a scope the whole document would be searched, and the
    // "#description" selector would pick up the song description instead of
    // the lyrics. So the search is limited to the lyrics area.
    const root =
      scope || document.querySelector("ytmusic-player-page ytmusic-tab-renderer");
    if (!root) return [];
    const selectors = [
      "ytmusic-lyric-renderer yt-formatted-string",
      "ytmusic-description-shelf-renderer yt-formatted-string.description",
      "ytmusic-description-shelf-renderer yt-formatted-string.non-expandable",
      "ytmusic-lyrics-renderer yt-formatted-string",
      "#description yt-formatted-string"
    ];

    let best = [];
    for (const sel of selectors) {
      const els = root.querySelectorAll(sel);
      for (const el of els) {
        if (el.closest("#ytm-lyric-tab-host")) continue;
        const raw = (el.textContent || "").trim();
        if (!raw) continue;
        const lines = splitPlainLyrics(raw);
        const contentCount = lines.filter(Boolean).length;
        if (contentCount > best.filter(Boolean).length) {
          best = lines;
        }
      }
    }
    return best;
  }

  // YouTube Music keeps the previous track's description DOM alive when the new
  // track has no lyrics, so the text alone cannot be trusted as "this track's
  // lyrics". The "Lirik tidak tersedia" message is the only reliable signal.
  function nativeLyricsUnavailable() {
    const msg = document.querySelector(
      "ytmusic-player-page ytmusic-message-renderer"
    );
    if (!msg) return false;
    const text = (msg.textContent || "").trim().toLowerCase();
    // The message has to be about the lyrics. A track that is blocked in the
    // region says "not available" as well, but that is a different problem.
    const mentionsLyrics =
      text.includes("lirik") || text.includes("lyric") || text.includes("lirique");
    const unavailable =
      text.includes("tidak tersedia") ||
      text.includes("not available") ||
      text.includes("no lyrics") ||
      text.includes("tidak ada lirik");
    return mentionsLyrics && unavailable;
  }

  // Only the "no lyrics" placeholder is hidden; a track that is blocked in
  // the region keeps its own message.
  function syncNativeNoteVisibility() {
    const msg = document.querySelector(
      "ytmusic-player-page ytmusic-message-renderer"
    );
    if (!msg) {
      document.body.classList.remove("ytm-hide-native-lyrics-note");
      return;
    }
    const text = (msg.textContent || "").trim().toLowerCase();
    const isLyricsNote =
      (text.includes("lirik") || text.includes("lyric")) &&
      (text.includes("tidak tersedia") ||
        text.includes("not available") ||
        text.includes("no lyrics"));
    document.body.classList.toggle(
      "ytm-hide-native-lyrics-note",
      isLyricsNote
    );
  }

  function readNativeLyricsState(scope) {
    const lines = extractNativeDomLyrics(scope);
    const text = lines.filter(Boolean).join("\n");
    nativeLyricsSnapshot = {
      text,
      lines,
      unavailable: nativeLyricsUnavailable()
    };
    syncNativeNoteVisibility();
    return nativeLyricsSnapshot;
  }

  // The lyrics of the previous track are still in the DOM when the track
  // changes, and YouTube Music only replaces them later. So the text that was
  // there before the change is what identifies leftovers, not the text that is
  // there when the change is noticed.
  function isNativeLyricsStale(domText) {
    if (!domText) return false;
    if (nativeLyricsSnapshot.unavailable) return true;
    if (!nativeTextBeforeTrackChange) return false;
    return domText === nativeTextBeforeTrackChange;
  }

  async function fetchLrclibCandidates(cleanTitle, cleanArtist) {
    const params = new URLSearchParams({
      track_name: cleanTitle,
      artist_name: cleanArtist
    });
    const url = `${LRCLIB_ENDPOINT}?${params.toString()}`;

    const viaBackground = await new Promise((resolve) => {
      if (!globalThis.chrome?.runtime?.sendMessage) {
        resolve(null);
        return;
      }
      try {
        chrome.runtime.sendMessage(
          {
            type: "FETCH_LRCLIB_SEARCH",
            trackName: cleanTitle,
            artistName: cleanArtist
          },
          (res) => {
            void chrome.runtime.lastError;
            resolve(res && res.ok ? res : null);
          }
        );
      } catch {
        resolve(null);
      }
    });

    if (viaBackground) {
      return Array.isArray(viaBackground.candidates) ? viaBackground.candidates : [];
    }

    const res = await fetch(url, { headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(`LRCLIB HTTP ${res.status}`);
    const data = await res.json();
    return Array.isArray(data) ? data : [];
  }

  async function fetchSyncedLyricsForTrack(key, title, artist, durationSec, shelf) {
    const cached = syncedLyricsCache.get(key);
    // A cached entry that was fetched without a duration may be the wrong
    // length, so it is looked up again once the real duration is known.
    const needsDurationRefetch =
      cached && !cached.durationUsed && !isPlaceholderDuration(durationSec);
    // The plain fallback was picked because the synced entry did not fit the
    // duration that was known at the time. Now that the real length is known,
    // the lookup is repeated.
    const needsPlainUpgrade =
      cached &&
      cached.source !== "LRCLIB (Synced)" &&
      cached.hasSynced === true &&
      !isPlaceholderDuration(durationSec) &&
      cached.durationUsed !== durationSec;
    if (
      cached &&
      !needsDurationRefetch &&
      !needsPlainUpgrade &&
      !(cached.retryable && Date.now() - cached.at > FETCH_RETRY_COOLDOWN_MS)
    ) {
      return cached;
    }
    if (fetchInFlightKey === key) {
      return null;
    }

    fetchInFlightKey = key;
    const cleanTitle = cleanSearchTitle(title);
    const cleanArtist = cleanSearchArtist(artist);

    try {
      const candidates = await fetchLrclibCandidates(cleanTitle, cleanArtist);
      const bestSynced = pickBestSyncedCandidate(candidates, durationSec);
      const plainSource = bestSynced || candidates.find((c) => c.plainLyrics);
      const chosenMeta = bestSynced || plainSource || null;

      let plainLines = splitPlainLyrics(plainSource?.plainLyrics || "");
      let source = bestSynced
        ? "LRCLIB (Synced)"
        : plainLines.filter(Boolean).length >= 2
          ? "LRCLIB (Plain)"
          : "None";

      // LRCLIB has a synced entry for this track, but its length did not match
      // the duration that was known at the time. The lookup is repeated once
      // the real duration shows up, so the plain fallback is not final.
      const syncedAvailable = candidates.some(
        (c) => c.syncedLyrics && parseLRC(c.syncedLyrics).length >= 2
      );

      if (!bestSynced && plainLines.filter(Boolean).length < 2) {
        const domLines = extractNativeDomLyrics(shelf);
        const nativeText = domLines.filter(Boolean).join("\n");
        const stale = isNativeLyricsStale(nativeText);
        if (!stale && domLines.filter(Boolean).length >= 2) {
          plainLines = domLines;
          source = "YTM Fallback (Estimated)";
        }
      }

      const result = {
        synced: bestSynced ? bestSynced.parsed : null,
        // With synced lyrics the plain text is redundant, so it is not kept.
        plain: bestSynced ? [] : plainLines,
        source,
        credits: extractCreditsFromCandidate(chosenMeta),
        at: Date.now(),
        // A placeholder duration is stored as zero, so the lookup is repeated
        // once the real length is known.
        durationUsed:
          durationSec > 10 && !isPlaceholderDuration(durationSec) ? durationSec : 0,
        // A track that only has plain lyrics is not worth fetching again. One
        // with a synced entry that did not fit yet is.
        retryable: source === "None" || (syncedAvailable && !bestSynced),
        hasSynced: syncedAvailable
      };

      if (syncedLyricsCache.size >= 50) {
        const oldestKey = syncedLyricsCache.keys().next().value;
        syncedLyricsCache.delete(oldestKey);
      }
      syncedLyricsCache.set(key, result);

      if (isEnabled && activeTrackKey === key) {
        renderedTrackKey = "";
        renderLyricsView(true);
      }
      return result;
    } catch {
      const domLines = extractNativeDomLyrics(shelf);
      const domText = domLines.filter(Boolean).join("\n");
      const stale = isNativeLyricsStale(domText);
      const usable = !stale && domLines.filter(Boolean).length >= 2;
      const fallbackResult = {
        synced: null,
        plain: usable ? domLines : [],
        source: usable ? "YTM Fallback (Estimated)" : "None",
        credits: { artist: "", album: "" },
        at: Date.now(),
        durationUsed:
          durationSec > 10 && !isPlaceholderDuration(durationSec) ? durationSec : 0,
        retryable: true
      };
      syncedLyricsCache.set(key, fallbackResult);
      return fallbackResult;
    } finally {
      if (fetchInFlightKey === key) {
        fetchInFlightKey = "";
      }
    }
  }

  function findLyricsTab() {
    const tabs = document.querySelectorAll(
      "ytmusic-player-page tp-yt-paper-tab, ytmusic-player-page [role='tab']"
    );
    for (let i = 0; i < tabs.length; i++) {
      const tab = tabs[i];
      const txt = (tab.textContent || "").trim().toUpperCase();
      if (txt === "LIRIK" || txt === "LYRICS") {
        return tab;
      }
    }
    return null;
  }

  function isTabSelected(tab) {
    return tab.getAttribute("aria-selected") === "true" || tab.hasAttribute("active");
  }

  function isLyricsTabSelected() {
    const tab = findLyricsTab();
    return tab ? isTabSelected(tab) : false;
  }

  async function ensureLyricsTabSelected() {
    const tab = findLyricsTab();
    if (!tab) return false;
    if (isTabSelected(tab)) return true;

    // YouTube Music disables the LIRIK tab for tracks it flags as clean.
    // Re-enable it so the extension can own the panel with LRCLIB lyrics.
    if (tab.hasAttribute("disabled") || tab.getAttribute("aria-disabled") === "true") {
      tab.removeAttribute("disabled");
      tab.removeAttribute("aria-disabled");
    }
    tab.style.pointerEvents = "auto";

    try {
      tab.click();
    } catch {
      return false;
    }

    // The tab marks itself as selected in a microtask, so the state cannot be
    // read right after the click. It is watched for a short while instead.
    return waitForTabSelected(tab);
  }

  function waitForTabSelected(tab) {
    if (isTabSelected(tab)) return true;
    return new Promise((resolve) => {
      let tries = 0;
      const check = () => {
        if (isTabSelected(tab)) {
          resolve(true);
          return;
        }
        if (++tries > 20) {
          resolve(false);
          return;
        }
        setTimeout(check, 25);
      };
      check();
    });
  }

  // Selects the LIRIK tab and keeps trying for a short while, so the user is
  // not stranded on another tab.
  async function restoreLyricsTab(tries) {
    for (let i = 0; i < tries; i++) {
      if (await ensureLyricsTabSelected()) return true;
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    return false;
  }

  function isPlayerFullscreen() {
    if (document.fullscreenElement) return true;
    const playerPage = document.querySelector("ytmusic-player-page");
    if (playerPage && playerPage.hasAttribute("player-fullscreened")) return true;
    return false;
  }

  function syncFullscreenBodyState(active) {
    document.body.classList.toggle("ytm-fs-active-mode", Boolean(active));
  }

  function syncBottomHoverState(hovering) {
    document.body.classList.toggle("ytm-fs-bottom-hover", Boolean(hovering));
  }

  function buildEstimatedTimings(lines, durationSec) {
    const content = lines.filter(Boolean);
    if (!content.length) return [];

    // A placeholder duration would spread the lines over a fraction of the
    // song, so it is ignored.
    const totalDuration = isPlaceholderDuration(durationSec)
      ? content.length * 4
      : durationSec;
    const startBuffer = Math.min(3, totalDuration * 0.02);
    const verseGapSec = 2.2;
    const gapCount = lines.filter((l) => !l).length;
    const usableDuration = Math.max(10, totalDuration - startBuffer - 2 - gapCount * verseGapSec);

    const weights = content.map((line) => Math.max(line.length, 8));
    const totalWeight = weights.reduce((acc, w) => acc + w, 0);

    let cursor = startBuffer;
    const timed = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line) {
        cursor += verseGapSec;
        continue;
      }
      const weight = weights[timed.length];
      timed.push({ time: cursor, text: line, speaker: 0 });
      cursor += (weight / totalWeight) * usableDuration;
    }

    return timed;
  }

  function buildCleanTimeline(timedLines) {
    if (!Array.isArray(timedLines) || timedLines.length === 0) return [];

    const segments = [];
    let shiftOnNextLine = false;

    if (timedLines[0].time >= PAUSE_CONFIG.introMinGapSec) {
      segments.push({
        rawTime: 0,
        startTime: 0,
        text: "♫",
        isInstrumental: true,
        isSectionShift: false,
        el: null
      });
    }

    for (let i = 0; i < timedLines.length; i++) {
      const curr = timedLines[i];
      const next = timedLines[i + 1];
      const prev = timedLines[i - 1];

      const gapFromPrev = prev ? curr.time - prev.time : 0;
      const shouldShiftBySectionGap = prev && gapFromPrev >= PAUSE_CONFIG.sectionShiftGapSec;
      const isSectionShift = i > 0 && (shiftOnNextLine || shouldShiftBySectionGap);
      shiftOnNextLine = false;

      segments.push({
        rawTime: curr.time,
        startTime: curr.time,
        text: curr.text,
        speaker: curr.speaker || 0,
        isInstrumental: false,
        isSectionShift,
        el: null
      });

      if (next && next.time - curr.time >= PAUSE_CONFIG.midMinGapSec) {
        const breakAt = curr.time + PAUSE_CONFIG.vocalHoldBeforeBreakSec;
        if (next.time - breakAt >= PAUSE_CONFIG.minBreakWidthSec) {
          segments.push({
            rawTime: breakAt,
            startTime: breakAt,
            text: "♫",
            isInstrumental: true,
            isSectionShift: false,
            el: null
          });
          shiftOnNextLine = true;
        }
      }
    }

    return segments;
  }

  function updateOffsetUI() {
    const valueEl = document.getElementById("ytm-offset-value");
    const statusEl = document.getElementById("ytm-sync-readout");
    const fsOffsetEl = document.getElementById("ytm-fs-offset-val");
    const video = getVideoEl();

    const sign = trackOffsetSec > 0 ? "+" : "";
    const offsetStr = `${sign}${trackOffsetSec.toFixed(1)}s`;

    if (valueEl) valueEl.textContent = offsetStr;
    if (fsOffsetEl) fsOffsetEl.textContent = offsetStr;

    if (statusEl) {
      const audioSec = video && isFinite(video.currentTime) ? video.currentTime : 0;
      const hintLabel =
        trackOffsetSec > 0
          ? `Lirik maju ${offsetStr}`
          : trackOffsetSec < 0
            ? `Lirik mundur ${offsetStr}`
            : "Pas (0.0s)";
      statusEl.textContent = `${formatSec(audioSec)} • ${hintLabel}`;
    }
  }

  function updateFsToggleUI() {
    const toggleBtn = document.getElementById("ytm-fs-toggle-btn");
    const stage = document.getElementById("ytm-fs-stage");
    if (toggleBtn) {
      toggleBtn.textContent = fsLyricsEnabled ? "Lirik: ON" : "Lirik: OFF";
      toggleBtn.classList.toggle("is-off", !fsLyricsEnabled);
    }
    if (stage) {
      stage.classList.toggle("is-collapsed", !fsLyricsEnabled);
    }
  }

  function toggleFullscreenLyrics() {
    fsLyricsEnabled = !fsLyricsEnabled;
    if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
      chrome.storage.local.set({ ytmFsLyricsEnabled: fsLyricsEnabled });
    }
    updateFsToggleUI();
  }

  function adjustTrackOffset(delta) {
    trackOffsetSec = Number((trackOffsetSec + delta).toFixed(1));
    persistTrackOffset(activeTrackKey, trackOffsetSec);
    userScrolledAt = 0;
    updateOffsetUI();
    activeIndex = -1;
    syncHighlight(true);
  }

  function resetTrackOffset() {
    trackOffsetSec = 0;
    persistTrackOffset(activeTrackKey, 0);
    userScrolledAt = 0;
    updateOffsetUI();
    activeIndex = -1;
    syncHighlight(true);
  }

  function setParentScrollLock(shelf, lockScroll) {
    if (!shelf) return;
    if (lockScroll) {
      if (!("ytmOrigOverflow" in shelf.dataset)) {
        shelf.dataset.ytmOrigOverflow = shelf.style.overflow || "";
      }
      shelf.style.overflow = "hidden";
    } else if ("ytmOrigOverflow" in shelf.dataset) {
      shelf.style.overflow = shelf.dataset.ytmOrigOverflow;
      delete shelf.dataset.ytmOrigOverflow;
    }
  }

  function findLyricsPanelHost() {
    const shelves = document.querySelectorAll(
      "ytmusic-player-page ytmusic-description-shelf-renderer"
    );
    for (const shelf of shelves) {
      if (getComputedStyle(shelf).display !== "none") return shelf;
    }
    if (shelves.length) return shelves[0];
    return document.querySelector("ytmusic-player-page ytmusic-tab-renderer#tab-renderer");
  }

  function syncShelfChildrenVisibility(shelf, hideNative) {
    if (!shelf) return;
    setParentScrollLock(shelf, hideNative);
    const children = shelf.children;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child.id === "ytm-lyric-tab-host") continue;
      if (hideNative) {
        if (!("ytmOrigDisplay" in child.dataset)) {
          child.dataset.ytmOrigDisplay = child.style.display || "";
          child.style.setProperty("display", "none", "important");
        }
      } else if ("ytmOrigDisplay" in child.dataset) {
        child.style.display = child.dataset.ytmOrigDisplay;
        delete child.dataset.ytmOrigDisplay;
      }
    }
  }

  function toggleMetaPanel() {
    const host = document.getElementById("ytm-lyric-tab-host");
    if (!host) return;
    setMetaPanelOpen(!host.classList.contains("is-meta-open"));
  }

  // The meta block (source, artist, album) lives in its own header that can be
  // pulled up, so the lyric column keeps its height and never jumps when the
  // metadata changes.
  function setMetaPanelOpen(open) {
    const host = document.getElementById("ytm-lyric-tab-host");
    const toggle = document.getElementById("ytm-header-toggle");
    if (!host) return;
    host.classList.toggle("is-meta-open", open);
    if (toggle) {
      toggle.setAttribute("aria-expanded", String(open));
    }
    // The panel animates, so the lyric column only has its final size after
    // the transition. The spacing is measured once that has happened.
    metaAnimating = true;
    clearTimeout(metaAnimationTimer);
    metaAnimationTimer = setTimeout(() => {
      metaAnimating = false;
      lastSpacerHeight = 0;
      refreshLyricSpacers();
      requestAnimationFrame(() => syncHighlight(true));
    }, 320);
  }

  function updateMetaPanel(sourceName, credits) {
    const sourceEl = document.getElementById("ytm-meta-source");
    const artistEl = document.getElementById("ytm-meta-artist");
    const albumEl = document.getElementById("ytm-meta-album");
    if (sourceEl) sourceEl.textContent = sourceName || "";
    if (artistEl) artistEl.textContent = credits?.artist || "";
    if (albumEl) albumEl.textContent = credits?.album || "";
  }

  function ensureHostNode() {
    let host = document.getElementById("ytm-lyric-tab-host");
    if (host && !host.isConnected) {
      // The native shelf was removed on tab switch; rebuild the panel.
      host.remove();
      host = null;
    }
    if (!host) {
      host = document.createElement("div");
      host.id = "ytm-lyric-tab-host";
      host.innerHTML = `
        <div id="ytm-lyric-header" class="ytm-lyric-header">
          <button
            id="ytm-header-toggle"
            class="ytm-header-handle"
            type="button"
            aria-expanded="false"
            aria-controls="ytm-lyric-meta"
            title="Tarik ke atas untuk lirik, ke bawah untuk informasi"
          ><span class="ytm-header-grip"></span></button>
          <div id="ytm-lyric-meta" class="ytm-lyric-meta">
            <div class="ytm-meta-row">
              <span id="ytm-meta-source" class="ytm-meta-source"></span>
            </div>
            <div class="ytm-meta-row">
              <span id="ytm-meta-artist" class="ytm-meta-artist"></span>
              <span id="ytm-meta-album" class="ytm-meta-album"></span>
            </div>
          </div>
        </div>
        <div id="ytm-dual-lyrics" class="ytm-lyrics-pane">
          <div id="ytm-lyrics-viewport" class="ytm-lyrics-viewport">
            <div id="ytm-lyrics-track" class="ytm-lyrics-track"></div>
            <div class="ytm-lyric-empty">Lirik tidak tersedia untuk lagu ini.</div>
          </div>
          <div class="ytm-lyric-ended-note">Lirik tidak tersedia untuk lagu ini.</div>
        </div>
        <div class="ytm-bottom-dock">
          <div id="ytm-sync-readout" class="ytm-sync-readout">0:00 • Pas (0.0s)</div>
          <div id="ytm-dual-sync-bar" class="ytm-sync-bar" title="Atur delay lirik: (-) mundur, (+) maju">
            <button id="ytm-sync-minus" class="ytm-sync-btn" type="button" aria-label="Mundur 0.5 detik">-0.5s</button>
            <button id="ytm-offset-value" class="ytm-sync-val" type="button" title="Klik untuk reset ke 0.0s">0.0s</button>
            <button id="ytm-sync-plus" class="ytm-sync-btn" type="button" aria-label="Maju 0.5 detik">+0.5s</button>
          </div>
        </div>
      `;
      document.body.appendChild(host);

      host.querySelector("#ytm-sync-minus")?.addEventListener("click", () => adjustTrackOffset(-0.5));
      host.querySelector("#ytm-sync-plus")?.addEventListener("click", () => adjustTrackOffset(0.5));
      host.querySelector("#ytm-offset-value")?.addEventListener("click", resetTrackOffset);
      host.querySelector("#ytm-header-toggle")?.addEventListener("click", toggleMetaPanel);
      host.querySelector("#ytm-header-toggle")?.addEventListener(
        "wheel",
        (event) => {
          if (Math.abs(event.deltaY) < 6) return;
          event.preventDefault();
          // Scrolling up pulls the metadata open, scrolling down hides it.
          setMetaPanelOpen(event.deltaY < 0);
        },
        { passive: false }
      );

      const viewport = host.querySelector("#ytm-lyrics-viewport");
      if (viewport) {
        // The viewport is the scroll container, so manual browsing has to be
        // detected there. Scrolls the extension triggers itself are ignored.
        viewport.addEventListener(
          "wheel",
          () => {
            userScrolledAt = Date.now();
            viewport.classList.add("is-manual-browsing");
          },
          { passive: true }
        );
        viewport.addEventListener("scroll", () => {
          if (programmaticScrollUntil && Date.now() < programmaticScrollUntil) return;
          if (Date.now() - userScrolledAt < 4000) {
            viewport.classList.add("is-manual-browsing");
          }
        });

        // The spacer padding depends on the height of the viewport. When that
        // height changes - the panel is rebuilt, the metadata panel opens, the
        // window is resized - the padding has to be measured again and the
        // active line parked on the eye level again.
        if (typeof ResizeObserver !== "undefined") {
          const observer = new ResizeObserver(() => {
            lastSpacerHeight = 0;
            refreshLyricSpacers();
            const activeEl = lyricItems[activeIndex]?.el;
            if (activeEl && !viewport.classList.contains("is-manual-browsing")) {
              scrollActiveToEyeLevel(viewport, activeEl);
            }
          });
          observer.observe(viewport);
        }
      }
    }
    return host;
  }

  function ensureFullscreenOverlay() {
    let overlay = document.getElementById("ytm-fs-lyrics-overlay");
    if (!overlay) {
      overlay = document.createElement("div");
      overlay.id = "ytm-fs-lyrics-overlay";
      overlay.innerHTML = `
        <div class="ytm-fs-hud">
          <button id="ytm-fs-toggle-btn" class="ytm-fs-pill-btn" type="button">Lirik: ON</button>
          <div class="ytm-fs-sync-pill" title="Atur sinkronisasi lirik di layar penuh">
            <button id="ytm-fs-minus" class="ytm-fs-mini-btn" type="button">-0.5s</button>
            <button id="ytm-fs-offset-val" class="ytm-fs-mini-val" type="button" title="Reset delay">0.0s</button>
            <button id="ytm-fs-plus" class="ytm-fs-mini-btn" type="button">+0.5s</button>
          </div>
        </div>
        <div id="ytm-fs-stage" class="ytm-fs-stage"></div>
        <div id="ytm-fs-bottom-hover-zone"></div>
      `;

      overlay.querySelector("#ytm-fs-toggle-btn")?.addEventListener("click", (e) => {
        e.stopPropagation();
        toggleFullscreenLyrics();
      });
      overlay.querySelector("#ytm-fs-minus")?.addEventListener("click", (e) => {
        e.stopPropagation();
        adjustTrackOffset(-0.5);
      });
      overlay.querySelector("#ytm-fs-plus")?.addEventListener("click", (e) => {
        e.stopPropagation();
        adjustTrackOffset(0.5);
      });
      overlay.querySelector("#ytm-fs-offset-val")?.addEventListener("click", (e) => {
        e.stopPropagation();
        resetTrackOffset();
      });
    }

    const hoverZone = overlay.querySelector("#ytm-fs-bottom-hover-zone");
    if (hoverZone) {
      hoverZone.style.pointerEvents = "none";
    }

    const fsRoot = document.body;
    if (overlay.parentElement !== fsRoot) {
      fsRoot.appendChild(overlay);
    }

    updateFsToggleUI();
    return overlay;
  }

  function trackBottomHover(event) {
    if (!isPlayerFullscreen()) {
      syncBottomHoverState(false);
      return;
    }
    const zone = document.getElementById("ytm-fs-bottom-hover-zone");
    if (!zone) return;
    const rect = zone.getBoundingClientRect();
    const inside = event.clientY >= rect.top;
    syncBottomHoverState(inside);
  }

  function applyCenteredFiveLineWindow(targetIdx, forceScroll) {
    if (lyricItems.length === 0) return;

    const pane = document.getElementById("ytm-dual-lyrics");
    const viewport = document.getElementById("ytm-lyrics-viewport");
    const track = document.getElementById("ytm-lyrics-track");
    const centerIdx = targetIdx >= 0 ? targetIdx : 0;
    const halfSpan = Math.floor(MAX_VISIBLE_LINES / 2);
    const windowStart = Math.max(
      0,
      Math.min(centerIdx - halfSpan, Math.max(0, lyricItems.length - MAX_VISIBLE_LINES))
    );
    const windowEnd = windowStart + MAX_VISIBLE_LINES;

    const manualMode = Boolean(pane && Date.now() - userScrolledAt < 4000);
    if (viewport && !manualMode) {
      viewport.classList.remove("is-manual-browsing");
    }

    for (let i = 0; i < lyricItems.length; i++) {
      const el = lyricItems[i].el;
      if (!el) continue;

      const inWindow = i >= windowStart && i < windowEnd;
      const isActive = i === centerIdx;
      const relPos = i - centerIdx;

      el.classList.toggle("is-outside-window", !inWindow && !manualMode);
      el.classList.toggle("is-active", isActive);
      el.classList.toggle("is-before-active", inWindow && relPos < 0);
      el.classList.toggle("is-after-active", inWindow && relPos > 0);
    }

    lastWindowStart = windowStart;

    const activeEl = lyricItems[centerIdx]?.el;
    if (!viewport || !activeEl || !track) return;
    if (manualMode) return;

    // The padding has to be in place before the position is measured.
    refreshLyricSpacers();
    scrollActiveToEyeLevel(viewport, activeEl);
  }

  // The spacer padding is derived from the viewport height, so a resize can
  // shift the lines between the measurement and the scroll. The position is
  // therefore corrected once more on the next frame.
  function scrollActiveToEyeLevel(viewport, activeEl) {
    // A pending frame from the previous line would measure the wrong element.
    if (eyeLevelFrame) {
      cancelAnimationFrame(eyeLevelFrame);
      eyeLevelFrame = 0;
    }
    if (!activeEl.isConnected) return;

    // The scroll is applied right away instead of on the next frame: in a
    // background tab the frames are throttled, so a deferred scroll would
    // only reach the user long after the line had changed.
    const vpRect = viewport.getBoundingClientRect();
    const elRect = activeEl.getBoundingClientRect();
    // The line is scaled about its centre, so the measured centre stays the
    // visual centre.
    const drift =
      elRect.top + elRect.height / 2 - (vpRect.top + vpRect.height / 2);
    if (Math.abs(drift) < 1) return;

    programmaticScrollUntil = Date.now() + 400;
    viewport.scrollTop = Math.max(0, viewport.scrollTop + drift);

    // A reflow (a font swap, a resize) can move the line again, so the
    // position is checked once more on the next frame.
    eyeLevelFrame = requestAnimationFrame(() => {
      eyeLevelFrame = 0;
      if (!activeEl.isConnected) return;
      // Another line took over in the meantime - that one owns the position.
      if (!activeEl.classList.contains("is-active")) return;

      const vp = viewport.getBoundingClientRect();
      const el = activeEl.getBoundingClientRect();
      const d = el.top + el.height / 2 - (vp.top + vp.height / 2);
      if (Math.abs(d) < 1) return;

      programmaticScrollUntil = Date.now() + 400;
      viewport.scrollTop = Math.max(0, viewport.scrollTop + d);
    });
  }

  // The viewport scrolls, so the first and the last line need empty space
  // around them to be able to sit on the eye level. The padding only depends
  // on the viewport height, so it is recomputed when that height changes.
  // Recomputing it on every scroll would move the content and cancel the
  // scroll that is being set.
  function refreshLyricSpacers() {
    // While the metadata panel animates, the height changes on every frame.
    // Recomputing the padding then would move the content continuously.
    if (metaAnimating) return;

    const viewport = document.getElementById("ytm-lyrics-viewport");
    const track = document.getElementById("ytm-lyrics-track");
    if (!viewport || !track || !lyricItems.length) return;

    const vpH = viewport.clientHeight;
    if (vpH < 80) return;
    if (vpH === lastSpacerHeight) return;

    lastSpacerHeight = vpH;
    const pad = Math.round(vpH / 2);
    track.style.paddingTop = `${pad}px`;
    track.style.paddingBottom = `${pad}px`;
  }

  function applyFullscreenWindow(targetIdx) {
    if (fsLyricItems.length === 0) return;

    const centerIdx = targetIdx >= 0 ? targetIdx : 0;
    const prevIdx = centerIdx - 1;

    for (let i = 0; i < fsLyricItems.length; i++) {
      const el = fsLyricItems[i].el;
      if (!el) continue;

      const isCurrent = i === centerIdx;
      const isPrev = i === prevIdx;
      const visible = isCurrent || isPrev;

      el.classList.toggle("is-fs-hidden", !visible);
      el.classList.toggle("is-fs-active", isCurrent);
      el.classList.toggle("is-fs-prev", isPrev);
      el.classList.remove("is-fs-next");
    }
  }

  function syncHighlight(forceScroll = false) {
    if (!isEnabled) return;
    updateOffsetUI();

    if (lyricItems.length === 0) return;
    const video = getVideoEl();
    if (!video) return;

    const effectiveTime = video.currentTime + trackOffsetSec;
    let nextIdx = -1;
    for (let i = 0; i < lyricItems.length; i++) {
      if (effectiveTime >= lyricItems[i].startTime) {
        nextIdx = i;
      } else {
        break;
      }
    }

    // A mashup/medley holds more than one song: the lyrics stop halfway and
    // the audio keeps going. Show the "no lyrics" state instead of freezing
    // on the last line forever.
    const lastLine = lyricItems[lyricItems.length - 1];
    const lyricsEnded =
      nextIdx === lyricItems.length - 1 &&
      lastLine &&
      effectiveTime > lastLine.startTime + 12 &&
      isFinite(video.duration) &&
      video.duration - lastLine.startTime > 30;

    if (lyricsEnded) {
      if (activeIndex !== -2) {
        activeIndex = -2;
        setLyricsEndedState(true);
      }
      return;
    }
    if (activeIndex === -2) {
      activeIndex = -1;
      setLyricsEndedState(false);
    }

    if (nextIdx !== activeIndex || forceScroll) {
      activeIndex = nextIdx;
      applyCenteredFiveLineWindow(nextIdx, forceScroll);
      applyFullscreenWindow(nextIdx);
    } else if (forceScroll) {
      // The active line did not change, but the panel was resized, so the
      // position still has to be recalculated.
      applyCenteredFiveLineWindow(nextIdx, true);
    }

    // The layout can shift without the active line changing (a resize, a
    // font swap), so the eye level is checked on every tick as well.
    if (!forceScroll && nextIdx >= 0) {
      const viewport = document.getElementById("ytm-lyrics-viewport");
      const activeEl = lyricItems[nextIdx]?.el;
      if (viewport && activeEl && Date.now() - lastEyeLevelCheck > 400) {
        lastEyeLevelCheck = Date.now();
        const vpRect = viewport.getBoundingClientRect();
        const elRect = activeEl.getBoundingClientRect();
        const drift =
          elRect.top + elRect.height / 2 - (vpRect.top + vpRect.height / 2);
        if (Math.abs(drift) > 2) {
          scrollActiveToEyeLevel(viewport, activeEl);
        }
      }
    }
  }

  // Three states for the lyric column: normal lyrics, lyrics that ran out
  // halfway through a mashup, and a track without any lyrics at all.
  function setLyricsEndedState(ended) {
    const pane = document.getElementById("ytm-dual-lyrics");
    const fsStage = document.getElementById("ytm-fs-stage");
    const track = document.getElementById("ytm-lyrics-track");
    const host = document.getElementById("ytm-lyric-tab-host");

    if (host) host.classList.toggle("is-lyrics-ended", ended);
    if (track) track.classList.toggle("is-hidden", ended);
    if (pane) {
      const note = pane.querySelector(".ytm-lyric-ended-note");
      if (note) note.classList.toggle("is-visible", ended);
    }
    if (fsStage) {
      let note = fsStage.querySelector(".ytm-fs-ended-note");
      if (ended && !note) {
        note = document.createElement("div");
        note.className = "ytm-fs-ended-note";
        note.textContent = "Lirik tidak tersedia untuk lagu ini.";
        fsStage.appendChild(note);
      }
      if (note) note.classList.toggle("is-visible", ended);
    }
  }

  // The notice for a track without lyrics lives inside the lyric column, so it
  // stays readable no matter whether the metadata panel is open.
  function setLyricsEmptyState(empty) {
    const viewport = document.getElementById("ytm-lyrics-viewport");
    const track = document.getElementById("ytm-lyrics-track");
    const note = viewport && viewport.querySelector(".ytm-lyric-empty");
    if (note) note.classList.toggle("is-visible", empty);
    if (track) track.classList.toggle("is-hidden", empty);
  }

  function updateSurfaceVisibility(fullscreenActive, tabSelected) {
    const host = document.getElementById("ytm-lyric-tab-host");
    const fsOverlay = document.getElementById("ytm-fs-lyrics-overlay");

    const hasLyrics = lyricItems.length > 0;
    // The overlay stays up even without lyrics so the "Lirik tidak tersedia"
    // notice is readable instead of leaving the screen empty.
    const showFs = fullscreenActive && (hasLyrics || fsStageHasNotice());
    // The panel stays visible even without lyrics so the notice is readable
    // instead of leaving the tab blank.
    const showTab = !fullscreenActive && tabSelected;

    if (host) {
      const wasVisible = host.classList.contains("is-visible");
      host.classList.toggle("is-visible", showTab);
      // The spacers need the real panel height, which only exists once the
      // panel is on screen.
      if (showTab && !wasVisible) {
        refreshLyricSpacers();
        syncHighlight(true);
      }
    }
    if (fsOverlay) {
      fsOverlay.classList.toggle("is-visible", showFs);
    }
    updateFsToggleUI();
  }

  function fsStageHasNotice() {
    const fsStage = document.getElementById("ytm-fs-stage");
    return Boolean(fsStage && fsStage.querySelector(".ytm-fs-empty, .ytm-fs-ended-note.is-visible"));
  }

  function renderLyricsView(forceRefresh = false) {
    if (!isEnabled) return;

    const host = ensureHostNode();
    const fsOverlay = ensureFullscreenOverlay();
    const fullscreenActive = isPlayerFullscreen();

    const { title, artist, videoId } = getTrackInfo();
    const key = `${videoId || title}__${title}__${artist}`;

    // Make the LIRIK tab the default view once per track.
    if (autoTabDoneKey !== key && autoTabRequestedKey !== key) {
      ensureLyricsTabSelected().then((selected) => {
        if (selected) autoTabRequestedKey = key;
      });
    }
    if (isLyricsTabSelected()) {
      autoTabDoneKey = key;
    }

    const tabSelected = isLyricsTabSelected();
    const shelf = tabSelected ? findLyricsPanelHost() : null;

    syncFullscreenBodyState(fullscreenActive);
    document.body.classList.toggle("ytm-lyrics-tab-active", tabSelected);

    // Leaving fullscreen must not strand the user on another tab with no
    // lyrics anywhere, so bring the LIRIK tab back once.
    if (wasPlayerFullscreen && !fullscreenActive) {
      wasPlayerFullscreen = false;
      // The tab switch is confirmed asynchronously, so it is retried a few
      // times before it is given up on.
      restoreLyricsTab(6);
    }
    wasPlayerFullscreen = fullscreenActive;
    if (key !== activeTrackKey) {
      activeTrackKey = key;
      renderedTrackKey = "";
      lyricItems = [];
      fsLyricItems = [];
      activeIndex = -1;
      lastWindowStart = -1;
      userScrolledAt = 0;
      trackOffsetSec = typeof savedOffsetsMap[key] === "number" ? savedOffsetsMap[key] : 0;
      updateOffsetUI();
      // The "lyrics ran out" notice belongs to the previous track, so it has
      // to be cleared before the new track is rendered.
      setLyricsEndedState(false);
      // The lyrics that are in the DOM right now still belong to the previous
      // track, so they are what identifies leftovers later on.
      nativeTextBeforeTrackChange = nativeLyricsSnapshot.text;
      // Read the native lyrics again: the new track may have brought its own.
      readNativeLyricsState(shelf);
    }

    // Mount the extension panel inside the native lyrics area when available so
    // the native lyrics can be hidden, otherwise inside the tab renderer.
    // The native content is only hidden while the LIRIK tab is active.
    if (tabSelected) {
      if (shelf && host.parentElement !== shelf) {
        shelf.appendChild(host);
      }
      if (shelf) {
        syncShelfChildrenVisibility(shelf, true);
      }
    } else if (host.parentElement !== document.body) {
      syncShelfChildrenVisibility(host.parentElement, false);
      document.body.appendChild(host);
    }
    const tabJustSwitched = tabSelected && !lastTabSelected;
    lastTabSelected = tabSelected;

    const video = getVideoEl();
    const duration = video && Number.isFinite(video.duration) ? video.duration : 0;
    const cached = syncedLyricsCache.get(key);
    const cacheExpired =
      cached && cached.retryable && Date.now() - cached.at > FETCH_RETRY_COOLDOWN_MS;

    // The duration is only known once the stream is loaded. Waiting forever for
    // it would leave the panel stuck on "Memuat lirik...", so the first fetch
    // goes out without it and is repeated once a real duration shows up.
    // YouTube Music reports a placeholder length first (6s, then 15s), which
    // is not a usable length either.
    const durationReady = !isPlaceholderDuration(duration);
    if (!durationReady) {
      if (pendingDurationKey !== key) {
        pendingDurationKey = key;
        pendingDurationSince = Date.now();
      }
    } else {
      pendingDurationKey = "";
    }
    const durationWaitOver =
      pendingDurationKey === key && Date.now() - pendingDurationSince > 4000;

    // A cached entry fetched without a duration may be the wrong length; redo
    // the lookup once the real duration is known.
    const durationMismatch =
      cached &&
      durationReady &&
      (cached.durationUsed === 0 ||
        Math.abs(cached.durationUsed - duration) > 5);

    // The plain fallback was picked because the synced entry did not fit the
    // duration that was known at the time, or LRCLIB was unreachable. Now
    // that the real length is known, the synced entry can be found.
    const plainUpgrade =
      cached &&
      durationReady &&
      cached.source !== "LRCLIB (Synced)" &&
      cached.hasSynced === true &&
      cached.durationUsed !== duration;

    // YouTube Music renders the lyrics of the new track some time after the
    // track changed, so the native lyrics are re-read while waiting.
    if (tabSelected && shelf) {
      const currentText = nativeLyricsSnapshot.text;
      const freshText = extractNativeDomLyrics(shelf)
        .filter(Boolean)
        .join("\n");
      if (freshText && freshText !== currentText) {
        readNativeLyricsState(shelf);
      } else if (!currentText) {
        readNativeLyricsState(shelf);
      }
    }

    if (
      (!cached || cacheExpired || durationMismatch || plainUpgrade) &&
      fetchInFlightKey !== key &&
      (durationReady || durationWaitOver)
    ) {
      fetchSyncedLyricsForTrack(key, title, artist, duration, shelf);
    }

    const lyricsPane = host.querySelector("#ytm-dual-lyrics");
    const fsStage = fsOverlay.querySelector("#ytm-fs-stage");
    if (!lyricsPane) return;

    if (!cached) {
      if (renderedTrackKey !== `${key}::LOADING`) {
        renderedTrackKey = `${key}::LOADING`;
        const track = lyricsPane.querySelector("#ytm-lyrics-track");
        updateMetaPanel("Memuat lirik...", null);
        setLyricsEmptyState(false);
        if (track) track.replaceChildren();
        // The stage keeps a placeholder, otherwise the overlay would have
        // nothing to show and would disappear while the lyrics load.
        if (fsStage) {
          fsStage.innerHTML = `<div class="ytm-fs-empty">Memuat lirik...</div>`;
        }
        lyricItems = [];
        fsLyricItems = [];
      }
      updateSurfaceVisibility(fullscreenActive, tabSelected);
      return;
    }

    let baseTimed = [];
    let sourceName = "";

    if (cached.synced && cached.synced.length >= 2) {
      baseTimed = cached.synced;
      sourceName = cached.source || "LRCLIB (Synced)";
    } else if (Array.isArray(cached.plain) && cached.plain.filter(Boolean).length >= 2) {
      baseTimed = buildEstimatedTimings(cached.plain, duration);
      sourceName = cached.source || "LRCLIB (Plain)";
    } else {
      // The native lyrics can arrive after the first fetch, so re-read them here
      // - but only when they demonstrably belong to this track.
      const domLines = extractNativeDomLyrics(shelf);
      const domText = domLines.filter(Boolean).join("\n");
      if (!isNativeLyricsStale(domText) && domLines.filter(Boolean).length >= 2) {
        baseTimed = buildEstimatedTimings(domLines, duration);
        sourceName = "YTM Fallback (Estimated)";
      }
    }

    if (!baseTimed.length) {
      lyricItems = [];
      fsLyricItems = [];
      if (renderedTrackKey !== `${key}::NONE`) {
        renderedTrackKey = `${key}::NONE`;
        const track = lyricsPane.querySelector("#ytm-lyrics-track");
        updateMetaPanel("", null);
        setLyricsEmptyState(true);
        if (track) track.replaceChildren();
        if (fsStage) {
          fsStage.innerHTML = `<div class="ytm-fs-empty">Lirik tidak tersedia untuk lagu ini.</div>`;
        }
      }
      updateSurfaceVisibility(fullscreenActive, tabSelected);
      return;
    }

    const renderId = `${key}::${sourceName}`;
    if (!forceRefresh && !tabJustSwitched && renderedTrackKey === renderId && lyricItems.length > 0) {
      updateSurfaceVisibility(fullscreenActive, tabSelected);
      return;
    }

    renderedTrackKey = renderId;
    const timeline = buildCleanTimeline(baseTimed);

    const lyricsTrack = lyricsPane.querySelector("#ytm-lyrics-track");
    updateMetaPanel(sourceName, cached.credits);
    setLyricsEmptyState(false);

    const frag = document.createDocumentFragment();
    const fsFrag = document.createDocumentFragment();

    lyricItems = timeline.map((item, idx) => {
      const p = document.createElement("p");
      const classes = ["ytm-lyric-line", "align-center"];

      if (item.isInstrumental) {
        classes.push("ytm-lyric-instrumental");
      } else if (item.isSectionShift) {
        classes.push("is-section-shift");
      }

      if (item.speaker === 1) {
        classes.push("ytm-speaker-left");
      } else if (item.speaker === 2) {
        classes.push("ytm-speaker-right");
      }

      p.className = classes.join(" ");
      p.textContent = item.isInstrumental ? "♫" : item.text;

      p.addEventListener("click", () => {
        const v = getVideoEl();
        if (v) {
          v.currentTime = Math.max(0, item.rawTime - trackOffsetSec + 0.05);
        }
        userScrolledAt = 0;
        activeIndex = idx;
        applyCenteredFiveLineWindow(idx, true);
        applyFullscreenWindow(idx);
      });

      frag.appendChild(p);
      return { ...item, el: p, index: idx };
    });

    fsLyricItems = timeline.map((item, idx) => {
      const fp = document.createElement("p");
      fp.className = "ytm-fs-line is-fs-hidden";
      if (item.isInstrumental) fp.classList.add("ytm-fs-instrumental");
      if (item.speaker === 1) fp.classList.add("is-fs-speaker-left");
      if (item.speaker === 2) fp.classList.add("is-fs-speaker-right");
      fp.textContent = item.isInstrumental ? "♫" : item.text;

      fp.addEventListener("click", (e) => {
        e.stopPropagation();
        const v = getVideoEl();
        if (v) {
          v.currentTime = Math.max(0, item.rawTime - trackOffsetSec + 0.05);
        }
        activeIndex = idx;
        applyCenteredFiveLineWindow(idx, true);
        applyFullscreenWindow(idx);
      });

      fsFrag.appendChild(fp);
      return { el: fp, index: idx };
    });

    if (lyricsTrack) {
      lyricsTrack.replaceChildren(frag);
      lyricsTrack.dataset.ytmOffset = "0";
      lyricsTrack.style.transform = "translateY(0)";
      // New lines mean new content, so the spacer padding is measured again.
      lastSpacerHeight = 0;
    }
    if (fsStage) {
      fsStage.replaceChildren(fsFrag);
    }
    setLyricsEndedState(false);
    activeIndex = -1;
    lastWindowStart = -1;
    updateSurfaceVisibility(fullscreenActive, tabSelected);
    syncHighlight(true);
  }

  function bindVideoListener() {
    const v = getVideoEl();
    if (v && v !== boundVideoEl) {
      boundVideoEl = v;
      v.addEventListener("timeupdate", () => syncHighlight(false));
      v.addEventListener("seeked", () => syncHighlight(true));
    }
  }

  document.addEventListener("fullscreenchange", () => {
    renderLyricsView(false);
    syncHighlight(true);
  });

  window.addEventListener("resize", () => {
    // The panel height changed, so the spacer padding has to be measured
    // again. That moves the content, so the position is corrected on the
    // frame after the new padding is in place.
    lastSpacerHeight = 0;
    requestAnimationFrame(() => {
      refreshLyricSpacers();
      requestAnimationFrame(() => syncHighlight(true));
    });
  });

  document.addEventListener("mousemove", trackBottomHover, { passive: true });
  document.addEventListener("mouseleave", () => syncBottomHoverState(false));

  document.addEventListener(
    "click",
    () => {
      setTimeout(() => {
        bindVideoListener();
        renderLyricsView(false);
      }, 120);
    },
    true
  );

  renderLyricsView(true);
  pollTimer = setInterval(() => {
    bindVideoListener();
    renderLyricsView(false);
  }, 1500);
})();