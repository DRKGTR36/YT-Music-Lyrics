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
  let ambientKey = "";
  let ambientColors = null;
  let ambientRun = 0;
  // The track whose lookup is running right now.
  let ambientBusyKey = "";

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

  // The settings of the extension page. They are read once and then again
  // whenever the page writes them, so the page and the tab always agree.
  const SETTINGS_KEY = "ytmSettings";
  const STATS_KEY = "ytmSyncedStats";
  const DEFAULT_SETTINGS = {
    hideSidebar: false,
    hidePlayerBar: false,
    ambient: true
  };

  let settings = { ...DEFAULT_SETTINGS };

  function applySettings() {
    document.body.classList.toggle("ytm-hide-sidebar", Boolean(settings.hideSidebar));
    document.body.classList.toggle("ytm-hide-player-bar", Boolean(settings.hidePlayerBar));
    document.body.classList.toggle("ytm-ambient-off", !settings.ambient);
    if (!settings.ambient) {
      // The light is off, so the chrome of YouTube Music brings its own
      // background back.
      document.body.classList.remove("ytm-ambient-on");
      return;
    }
    // The light is asked for again, so the colour comes back without waiting
    // for the next song.
    if (ambientKey && ambientKey === activeTrackKey) {
      ambientBusyKey = "";
      updateAmbientLight(ambientKey);
    }
  }

  function loadSettings() {
    if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) {
      applySettings();
      return;
    }
    chrome.storage.local.get([SETTINGS_KEY], (res) => {
      const stored = res && res[SETTINGS_KEY];
      settings = { ...DEFAULT_SETTINGS, ...(stored && typeof stored === "object" ? stored : {}) };
      applySettings();
    });
  }

  if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !changes[SETTINGS_KEY]) return;
      const stored = changes[SETTINGS_KEY].newValue;
      settings = { ...DEFAULT_SETTINGS, ...(stored && typeof stored === "object" ? stored : {}) };
      applySettings();
    });
  }

  loadSettings();

  // The songs that got synced lyrics. The settings page shows how many there
  // are and which ones came last.
  function recordSyncedTrack(key, title, artist) {
    if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) return;
    if (!key || !title || !artist) return;
    chrome.storage.local.get([STATS_KEY], (res) => {
      const stored = res && res[STATS_KEY];
      const list = Array.isArray(stored) ? stored.slice() : [];
      const existing = list.find((entry) => entry.key === key);
      if (existing) {
        existing.at = Date.now();
        existing.title = title;
        existing.artist = artist;
      } else {
        list.unshift({ key, title, artist, at: Date.now() });
      }
      if (list.length > 200) list.length = 200;
      chrome.storage.local.set({ [STATS_KEY]: list });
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

    // The player bar is not there yet when the page opens, so the track is
    // unknown for a moment. A lookup with the wrong title finds the wrong
    // song, so the title has to be waited for.
    const title = titleEl ? titleEl.textContent.trim() : "";
    const rawByline = bylineEl ? bylineEl.textContent.trim() : "";
    const artist = rawByline.split("•")[0].trim();
    const videoId = getVideoIdFromUrl();

    return { title, artist, videoId, known: Boolean(title && artist) };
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

  // The byline holds every singer of the track, so it is kept whole. Trimming
  // it to the first name makes "DJ Snake & Future" and "DJ Snake" the same
  // query, and the lyric source then answers with both versions of the song.
  function cleanSearchArtist(artist) {
    return String(artist || "")
      .replace(/\s*-\s*Topic$/i, "")
      .trim();
  }

  // The same names are written in different ways across the lyric source:
  // "DJ Snake, Future", "DJ Snake & Future" and "DJ Snake feat. Future" are
  // all the same two people. Punctuation and spacing carry no meaning here.
  function normalizeArtistName(name) {
    return String(name || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "");
  }

  // The singers of the track, taken from the byline.
  function artistNamesFrom(byline) {
    const parts = String(byline || "")
      .split(/\s*(?:,|&|\/|\||•|·|\+)\s*/)
      .flatMap((part) => part.split(/\s+(?:feat|ft|with)\.?\s+/i))
      .map((part) => part.replace(/\s*-\s*Topic$/i, "").trim())
      .filter(Boolean);

    const seen = new Set();
    const names = [];
    for (const part of parts) {
      const norm = normalizeArtistName(part);
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      names.push(part);
    }
    return names;
  }

  // The singers that the title names, like "Youth (Remix) (feat. Khalid &
  // Jessie Reyez)". YouTube Music puts them in the title instead of the
  // byline.
  function artistNamesFromTitle(title) {
    const match = String(title || "").match(/\((?:feat|ft|with)\.?\s*([^)]*)\)/i);
    if (!match) return [];
    return artistNamesFrom(match[1]);
  }

  // How many of the singers of the track the candidate credits. A song with a
  // featured artist has a version without that artist, and both are filed
  // under the same title.
  function artistCoverScore(artistNames, candidate) {
    if (!artistNames.length) return 0;
    const credited = normalizeArtistName(candidate.artistName);
    if (!credited) return 0;
    let hit = 0;
    for (const name of artistNames) {
      const norm = normalizeArtistName(name);
      if (norm && credited.includes(norm)) hit++;
    }
    return hit;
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

  // The last moment the lyrics reach. A candidate that stops before its own
  // length is a recording that fits the track, one that runs past it belongs
  // to another recording whose length was filed wrong.
  function lyricsFitDuration(candidate) {
    if (typeof candidate.duration !== "number") return true;
    if (!isFinite(candidate.duration) || candidate.duration <= 0) return true;
    const last = candidate.parsed[candidate.parsed.length - 1].time;
    return last <= candidate.duration + 2;
  }

  function pickBestSyncedCandidate(candidates, targetDuration, artistNames) {
    const withSynced = candidates
      .map((item) => ({
        ...item,
        parsed: parseLRC(item.syncedLyrics || "")
      }))
      .filter((item) => item.parsed.length >= 2);

    if (withSynced.length === 0) return null;

    const names = artistNames || [];
    const knownDuration = !isPlaceholderDuration(targetDuration);

    // The length of the candidate is the best hint, but a mashup has several
    // entries for the same song: one for the first track and one for the
    // whole video. The entry whose lyrics cover the track best wins.
    withSynced.sort((a, b) => {
      // A recording that leaves out one of the singers of the track is a
      // different version of the song.
      const missA = names.length - artistCoverScore(names, a);
      const missB = names.length - artistCoverScore(names, b);
      if (missA !== missB) return missA - missB;

      // Lyrics that run past the length the candidate itself claims belong to
      // another recording, so they are not the track that is playing.
      const fitA = lyricsFitDuration(a) ? 0 : 1;
      const fitB = lyricsFitDuration(b) ? 0 : 1;
      if (fitA !== fitB) return fitA - fitB;

      if (!knownDuration) return 0;

      const diffA = typeof a.duration === "number" ? Math.abs(a.duration - targetDuration) : 9999;
      const diffB = typeof b.duration === "number" ? Math.abs(b.duration - targetDuration) : 9999;
      if (diffA !== diffB) return diffA - diffB;
      const coverA = lyricCoverage(a.parsed, targetDuration);
      const coverB = lyricCoverage(b.parsed, targetDuration);
      return coverB - coverA;
    });

    const best = withSynced[0];
    if (typeof best.duration === "number") {
      const gap = targetDuration - best.duration;
      // Only shift for a small lead-in. A large positive gap means the video
      // holds more than one song (mashup/medley): the lyrics cover only the
      // first track, so shifting would push them past the end of the audio.
      if (gap >= 3 && gap <= 20) {
        best.parsed = best.parsed.map((line) => ({
          ...line,
          time: line.time + gap
        }));
      }
    }

    return best;
  }

  // How much of the track the lyrics cover. A mashup or medley holds more
  // than one song, and the lyrics only reach the end of the first one, so the
  // coverage stays well below one. An ordinary outro leaves a gap at the end
  // of the lyrics but still covers most of the track.
  function lyricCoverage(lines, trackDuration) {
    if (!lines.length) return 1;
    if (!trackDuration || !isFinite(trackDuration) || trackDuration <= 60) return 1;
    const last = lastLyricTime(lines);
    return last / trackDuration;
  }

  // The last timestamp of a set of lines. The raw lines carry "time", the
  // rendered timeline carries "startTime".
  function lastLyricTime(lines) {
    const last = lines[lines.length - 1];
    if (!last) return 0;
    const value = typeof last.time === "number" ? last.time : last.startTime;
    return typeof value === "number" ? value : 0;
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

  // The lyrics are fetched from the page itself. The lyric source sends
  // "access-control-allow-origin: *", so no background script is needed for
  // it - and Chrome refuses the "background.scripts" key in Manifest V3
  // anyway, while Firefox has no service worker to read.
  async function fetchLrclibCandidates(cleanTitle, cleanArtist) {
    const params = new URLSearchParams({
      track_name: cleanTitle,
      artist_name: cleanArtist
    });
    const url = `${LRCLIB_ENDPOINT}?${params.toString()}`;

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
    // The lyrics were picked against a length that is not the one the track
    // has now. YouTube Music reports a wrong length while the stream loads,
    // and the entry picked against it stays cached, so the lookup is repeated
    // as long as the length keeps changing.
    const needsLengthRefetch =
      cached &&
      !isPlaceholderDuration(durationSec) &&
      Math.abs(cached.durationUsed - durationSec) > 5;
    if (
      cached &&
      !needsDurationRefetch &&
      !needsPlainUpgrade &&
      !needsLengthRefetch &&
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
    const artistNames = artistNamesFrom(artist).concat(artistNamesFromTitle(title));

    try {
      const candidates = await fetchLrclibCandidates(cleanTitle, cleanArtist);
      const bestSynced = pickBestSyncedCandidate(candidates, durationSec, artistNames);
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

      // A song with synced lyrics is worth counting, so the settings page can
      // show how many there are.
      if (bestSynced) {
        recordSyncedTrack(key, title, artist);
      }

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
      // The lines point at elements of the panel that is gone, so the next
      // render has to build them again.
      lyricItems = [];
      fsLyricItems = [];
      renderedTrackKey = "";
      activeIndex = -1;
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

  // ================= AMBIENT LIGHT =================
  // The background of the player page takes the colours of the cover art, the
  // way Apple Music does it. The colours are sampled from the cover art on a
  // small canvas; the canvas is only usable when the image was loaded with
  // CORS, so the image is fetched again on its own when the one in the page
  // cannot be read.
  //
  // For a track with a video, the colours come from the picture on the screen
  // instead, and they follow the video as it plays.
  //
  // Two stacks of colour are kept, and a change of track crossfades between
  // them, so the light never blinks.

  const AMBIENT_SLOTS = ["a", "b"];
  let ambientSlot = "b";
  // The cover art is sampled again for a while after the track starts, because
  // YouTube Music loads the picture late and the first try finds nothing.
  const AMBIENT_RESAMPLE_MS = 2500;
  const AMBIENT_RESAMPLE_TRIES = 12;
  // A track with a video gets its colours from the picture on the screen.
  // The picture changes on every frame, so it is read often. The colours of
  // a single frame jump around, so a few of them are averaged to keep the
  // light calm without making it lag behind the picture.
  const AMBIENT_VIDEO_INTERVAL_MS = 90;
  // How many readings go into one colour.
  const AMBIENT_VIDEO_SAMPLES = 2;
  // The lookup is tried again while the light is still empty, because the
  // artwork of a track can take a while to arrive.
  const AMBIENT_RETRY_INTERVAL_MS = 2500;

  // The player bar sits at the bottom of the window. This is how close to it
  // the cursor has to be before the bar turns more solid.
  const STOW_BOTTOM_ZONE = 90;
  // How close to the edge the cursor has to be before the sidebar comes
  // back. Once it is there it stays as long as the cursor is over it.
  const STOW_EDGE_ZONE = 16;

  function ambientLayerMarkup(slot) {
    return `
      <div class="ytm-ambient-blur"></div>
      <div class="ytm-ambient-glow ytm-ambient-glow-a"></div>
      <div class="ytm-ambient-glow ytm-ambient-glow-b"></div>
      <div class="ytm-ambient-glow ytm-ambient-glow-c"></div>
      <div class="ytm-ambient-scrim"></div>
    `;
  }

  // One light for the whole tab of YouTube Music. It covers the entire
  // window, so the top bar, the sidebar, the player and the player bar all
  // sit on the same colours and the light runs through the page without a
  // seam.
  //
  // The parts of YouTube Music that paint a background of their own are
  // turned see-through, so the light shows through them.
  function ensureAmbientLayer() {
    let layer = document.getElementById("ytm-dynamic-ambient-bg");
    if (!layer) {
      layer = document.createElement("div");
      layer.id = "ytm-dynamic-ambient-bg";
      layer.setAttribute("aria-hidden", "true");
      // The picture of a music video is painted into this canvas, so the
      // light moves with the video.
      const canvas = document.createElement("canvas");
      canvas.className = "ytm-ambient-video";
      canvas.width = 96;
      canvas.height = 96;
      layer.appendChild(canvas);
      for (const slot of AMBIENT_SLOTS) {
        const stack = document.createElement("div");
        stack.className = "ytm-ambient-stack";
        stack.dataset.slot = slot;
        stack.innerHTML = ambientLayerMarkup(slot);
        layer.appendChild(stack);
      }
      document.body.appendChild(layer);
    }
    return layer;
  }

  // The cover art of the track that is playing. YouTube Music shows it in the
  // player bar, and the big one in the player page is a canvas, so the player
  // bar is the reliable source.
  function findCoverArt() {
    const candidates = [
      "ytmusic-player-bar .thumbnail-image-wrapper img",
      "ytmusic-player-bar img.image",
      "ytmusic-player-bar img"
    ];
    for (const selector of candidates) {
      const img = document.querySelector(selector);
      if (!img) continue;
      const src = img.currentSrc || img.src || "";
      if (!src) continue;
      // YouTube Music puts a one pixel placeholder in the player bar while the
      // real picture loads, and that one has no colours to take.
      if (img.naturalWidth && img.naturalWidth <= 1) continue;
      return { img, src };
    }
    return null;
  }

  // Reads the colours of a picture that can be drawn on a canvas. The two
  // ends of the picture are kept apart, so the colours of the light do not
  // average into a muddy middle.
  function readColors(source, size = 24) {
    try {
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return null;
      ctx.clearRect(0, 0, size, size);
      ctx.drawImage(source, 0, 0, size, size);
      const data = ctx.getImageData(0, 0, size, size).data;
      const pixels = [];
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 32) continue;
        pixels.push({
          r: data[i],
          g: data[i + 1],
          b: data[i + 2],
          lum: 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]
        });
      }
      if (!pixels.length) return null;
      pixels.sort((a, b) => b.lum - a.lum);
      const pick = (list) => {
        const wanted = list.slice(0, Math.max(1, Math.round(list.length * 0.12)));
        let r = 0;
        let g = 0;
        let b = 0;
        for (const px of wanted) {
          r += px.r;
          g += px.g;
          b += px.b;
        }
        return {
          r: Math.round(r / wanted.length),
          g: Math.round(g / wanted.length),
          b: Math.round(b / wanted.length)
        };
      };
      return {
        bright: pick(pixels),
        dark: pick(pixels.slice().reverse())
      };
    } catch {
      // A tainted canvas cannot be read.
      return null;
    }
  }

  // The dominant colours of the cover art. The picture in the page was loaded
  // without CORS, so it taints the canvas. The image is fetched again on its
  // own and turned into a blob, which carries the origin of the page and so
  // can be read.
  function sampleColors(img, src) {
    return new Promise((resolve) => {
      const probe = new Image();
      probe.crossOrigin = "anonymous";
      probe.onload = () => resolve(readColors(probe));
      probe.onerror = async () => {
        try {
          const res = await fetch(src, { mode: "cors" });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const blob = await res.blob();
          const objectUrl = URL.createObjectURL(blob);
          const fetched = new Image();
          fetched.onload = () => {
            const colors = readColors(fetched);
            URL.revokeObjectURL(objectUrl);
            resolve(colors);
          };
          fetched.onerror = () => {
            URL.revokeObjectURL(objectUrl);
            resolve(null);
          };
          fetched.src = objectUrl;
        } catch {
          // No CORS on the picture either, so the light falls back to the
          // blurred cover art alone.
          resolve(null);
        }
      };
      probe.src = src;
    });
  }

  // The colours of the picture on the screen. The video comes from a blob of
  // the page, so the canvas stays clean and the colours can be read. This is
  // what makes the light follow a music video.
  function sampleVideoColors() {
    const video = getVideoEl();
    if (!video) return null;
    // Without any picture on the screen there is nothing to read.
    if (!video.videoWidth || !video.videoHeight) return null;
    if (video.readyState < 2) return null;
    return readColors(video);
  }

  // Paints the picture of the video into the canvas of the light, so the
  // background of the player is a blurred version of the video itself.
  //
  // The bars take a small bright part of the frame. The whole frame is dark
  // most of the time, and the average of it would wash the bars out.
  function paintVideoToCanvas() {
    const video = getVideoEl();
    if (!video || !video.videoWidth || !video.videoHeight) return false;
    if (video.readyState < 2) return false;

    const layer = ensureAmbientLayer();
    const canvas = layer.querySelector(".ytm-ambient-video");
    if (!canvas) return false;
    const ctx = canvas.getContext("2d");
    if (!ctx) return false;
    try {
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      return true;
    } catch {
      return false;
    }
  }

  function rgb(color) {
    return `rgb(${color.r}, ${color.g}, ${color.b})`;
  }

  // Writes the colours into the stack that is not in front, and brings it
  // forward. The old stack fades out underneath, so the change is a crossfade.
  function applyAmbientColors(colors, coverSrc, fromVideo) {
    const layer = ensureAmbientLayer();
    const nextSlot = ambientSlot === "a" ? "b" : "a";
    const stack = layer.querySelector(`.ytm-ambient-stack[data-slot="${nextSlot}"]`);
    if (!stack) return;

    // The light only shows through the chrome of the page while a track
    // plays. The mode is set here as well, because the colours can arrive
    // before the next tick of the poll loop.
    document.body.classList.toggle("ytm-player-mode", isPlayerPageOpen());

    if (colors) {
      stack.style.setProperty("--ytm-ambient-bright", rgb(colors.bright));
      stack.style.setProperty("--ytm-ambient-dark", rgb(colors.dark));
    } else {
      stack.style.removeProperty("--ytm-ambient-bright");
      stack.style.removeProperty("--ytm-ambient-dark");
    }
    if (coverSrc) {
      stack.style.setProperty("--ytm-ambient-cover", `url("${coverSrc}")`);
    }
    // A music video paints its own picture into the light, so the blurred
    // cover art is not used there.
    stack.classList.toggle("is-video", Boolean(fromVideo));

    for (const slot of AMBIENT_SLOTS) {
      const el = layer.querySelector(`.ytm-ambient-stack[data-slot="${slot}"]`);
      if (el) el.classList.toggle("is-front", slot === nextSlot);
    }
    ambientSlot = nextSlot;
    layer.classList.add("is-active");
    document.body.classList.toggle("ytm-ambient-on", settings.ambient && Boolean(colors));
  }

  // The colours are sampled again for a while after the track starts, because
  // YouTube Music loads the artwork late and the first try finds nothing.
  // A track with a video takes its colours from the picture on the screen, so
  // the artwork is only the first guess there.
  //
  // The work is bound to the track it belongs to, so a change of track during
  // the retries does not block the new one.
  async function updateAmbientLight(key) {
    // One run per track at a time. The retry that runs later finds the work
    // already going and leaves it alone.
    if (ambientBusyKey === key) return;
    ambientBusyKey = key;
    const token = ambientRun;

    try {
      for (let tryIndex = 0; tryIndex < AMBIENT_RESAMPLE_TRIES; tryIndex++) {
        if (key !== ambientKey || token !== ambientRun) return;
        // The light is switched off in the settings, so nothing is sampled.
        if (!settings.ambient) return;

        // A music video takes its colours from the picture on the screen, and
        // that clock runs on its own. The artwork is only used while the
        // video is not ready yet, otherwise the light would cross over
        // between the two for a second and a half on every track.
        if (isVideoTrack()) {
          if (sampleVideoColors()) return;
          await new Promise((resolve) => setTimeout(resolve, AMBIENT_RESAMPLE_MS));
          continue;
        }

        const cover = findCoverArt();
        if (cover) {
          const colors = await sampleColors(cover.img, cover.src);
          if (key !== ambientKey || token !== ambientRun) return;
          // The video took over while the artwork was fetched. The artwork
          // must not take the light back, or the light would lag behind the
          // picture by the time the fetch took.
          if (isVideoTrack()) return;
          if (colors) {
            ambientColors = colors;
            applyAmbientColors(colors, cover.src, false);
            return;
          }
        }

        await new Promise((resolve) => setTimeout(resolve, AMBIENT_RESAMPLE_MS));
      }
    } finally {
      // The run of a track that has been replaced leaves the flag for the new
      // one alone.
      if (ambientBusyKey === key) {
        ambientBusyKey = "";
      }
    }
  }

  // A track with a video takes its colours from the picture on the screen, so
  // the light moves with the video.
  function isVideoTrack() {
    const video = getVideoEl();
    return Boolean(video && video.videoWidth && video.videoHeight);
  }

  // The colours of the last few readings, so the light keeps up with the
  // picture without flickering.
  let videoColorSum = null;
  let videoColorCount = 0;

  function resetVideoColors() {
    videoColorSum = null;
    videoColorCount = 0;
  }

  // Reads the colours of the picture on the screen and moves the light with
  // it. A music video changes all the time, so this runs on its own clock.
  function updateAmbientFromVideo() {
    if (!isEnabled) return;
    if (!settings.ambient) return;
    if (ambientKey !== activeTrackKey) return;
    if (!isVideoTrack()) return;

    // The picture of the video becomes the blurred background of the light.
    const painted = paintVideoToCanvas();
    const colors = sampleVideoColors();
    if (!colors) return;

    // The colours of a single frame jump around, so a few of them are
    // averaged. One frame alone is too twitchy, and a long average would
    // make the light lag behind the picture.
    if (videoColorSum) {
      videoColorSum.bright.r += colors.bright.r;
      videoColorSum.bright.g += colors.bright.g;
      videoColorSum.bright.b += colors.bright.b;
      videoColorSum.dark.r += colors.dark.r;
      videoColorSum.dark.g += colors.dark.g;
      videoColorSum.dark.b += colors.dark.b;
      videoColorCount++;
    } else {
      videoColorSum = {
        bright: { r: colors.bright.r, g: colors.bright.g, b: colors.bright.b },
        dark: { r: colors.dark.r, g: colors.dark.g, b: colors.dark.b }
      };
      videoColorCount = 1;
    }
    const count = Math.min(videoColorCount, AMBIENT_VIDEO_SAMPLES);
    const smooth = {
      bright: {
        r: Math.round(videoColorSum.bright.r / count),
        g: Math.round(videoColorSum.bright.g / count),
        b: Math.round(videoColorSum.bright.b / count)
      },
      dark: {
        r: Math.round(videoColorSum.dark.r / count),
        g: Math.round(videoColorSum.dark.g / count),
        b: Math.round(videoColorSum.dark.b / count)
      }
    };
    if (videoColorCount >= AMBIENT_VIDEO_SAMPLES) {
      resetVideoColors();
    }

    const layer = ensureAmbientLayer();
    // The colours go into the stack that is in front. A track with a video
    // never crosses over to the other stack, so the same one stays in front
    // for as long as the video plays.
    let front = layer.querySelector(".ytm-ambient-stack.is-front");
    if (!front) {
      front = layer.querySelector(`.ytm-ambient-stack[data-slot="${ambientSlot}"]`);
      if (!front) return;
      for (const slot of AMBIENT_SLOTS) {
        const el = layer.querySelector(`.ytm-ambient-stack[data-slot="${slot}"]`);
        if (el) el.classList.toggle("is-front", el === front);
      }
    }
    document.body.classList.toggle("ytm-player-mode", isPlayerPageOpen());
    if (painted) {
      front.classList.add("is-video");
      layer.classList.add("is-video");
    }
    // The light is on as soon as there are colours, even when the artwork
    // could not be read at all.
    layer.classList.add("is-active");
    document.body.classList.toggle("ytm-ambient-on", settings.ambient);
    front.style.setProperty("--ytm-ambient-bright", rgb(smooth.bright));
    front.style.setProperty("--ytm-ambient-dark", rgb(smooth.dark));
    ambientColors = smooth;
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

  // ================= THE CHROME OF THE TAB =================
  // The sidebar stays the way YouTube Music draws it. It is only turned
  // see-through, so the light of the track runs through it, and it keeps
  // its own shape everywhere else.
  //
  // The player bar stays where it is. A tab of YouTube Music without a
  // player bar looks broken, and the bar is where the picture of the track
  // is, so the bar is what the light is built around. It only turns more
  // solid when the cursor comes near it.

  // The cursor is near the player bar, so the bar turns more solid.
  let bottomHover = false;

  // The chrome is only turned see-through while a track plays. On the
  // browse page the sidebar and the player bar are what the user needs to
  // find a song, so they keep their own background.
  //
  // The player page is always in the DOM, hidden by a slide. The attribute of
  // the layout says whether it is open.
  function isPlayerPageOpen() {
    const layout = document.querySelector("ytmusic-app-layout");
    if (layout) return layout.hasAttribute("player-page-open");
    const page = document.querySelector("ytmusic-player-page");
    if (!page) return false;
    const rect = page.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.top < window.innerHeight;
  }

  function syncStowState() {
    const playerOpen = isPlayerPageOpen();
    document.body.classList.toggle("ytm-player-mode", playerOpen);
    if (!playerOpen) {
      // The chrome keeps its own background outside the player, so the flag
      // is cleared.
      bottomHover = false;
    }
    document.body.classList.toggle("ytm-bottom-hover", bottomHover);
  }

  // The player bar stays, but it turns more solid when the cursor comes
  // near it, so the controls are easy to find.
  function bottomHoverFromPointer(clientX, clientY) {
    const bar = document.querySelector("ytmusic-player-bar");
    let nearBar = clientY >= window.innerHeight - STOW_BOTTOM_ZONE;
    if (bar) {
      const rect = bar.getBoundingClientRect();
      if (rect.height > 0 && rect.top <= window.innerHeight) {
        nearBar = nearBar || clientY >= Math.max(rect.top, window.innerHeight - STOW_BOTTOM_ZONE);
      }
    }
    const atEdge = clientY >= window.innerHeight - STOW_EDGE_ZONE;
    bottomHover = nearBar || atEdge;
  }

  function handleStowPointer(event) {
    // The work is done right away. A frame callback would be throttled in a
    // window that is in the background, and the bar would stay clear when it
    // should not.
    bottomHoverFromPointer(event.clientX, event.clientY);
    syncStowState();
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
    const nextIdx = centerIdx + 1;

    for (let i = 0; i < fsLyricItems.length; i++) {
      const el = fsLyricItems[i].el;
      if (!el) continue;

      const isCurrent = i === centerIdx;
      const isPrev = i === prevIdx;
      const isNext = i === nextIdx;
      const visible = isCurrent || isPrev || isNext;

      el.classList.toggle("is-fs-hidden", !visible);
      el.classList.toggle("is-fs-active", isCurrent);
      el.classList.toggle("is-fs-prev", isPrev);
      el.classList.toggle("is-fs-next", isNext);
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

    // A mashup or medley holds more than one song: the lyrics stop halfway
    // and the audio keeps going. The sign of that is not a long gap at the end
    // - an ordinary outro leaves one too - but the lyrics covering only a
    // small part of the track. A track whose lyrics reach most of the way
    // through is just ending, and the last line should stay on screen.
    const lastLine = lyricItems[lyricItems.length - 1];
    const videoDuration = video.duration;
    const lyricsCover = lastLine
      ? lyricCoverage(lyricItems, videoDuration)
      : 1;
    const lyricsEnded =
      nextIdx === lyricItems.length - 1 &&
      lastLine &&
      effectiveTime > lastLine.startTime + 12 &&
      lyricsCover < 0.7;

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

    const { title, artist, videoId, known } = getTrackInfo();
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

    // The ambient light follows the cover art of the track that is playing.
    // The colours are sampled again for a while, because YouTube Music loads
    // the artwork late, and they fade in, so a change of track does not blink.
    if (key !== ambientKey) {
      ambientKey = key;
      ambientColors = null;
      resetVideoColors();
      // The retries of the previous track are dropped, so the new one is not
      // held up by them.
      ambientRun++;
      ambientBusyKey = "";
      const layer = ensureAmbientLayer();
      layer.classList.remove("is-active", "is-video");
      document.body.classList.remove("ytm-ambient-on");
      for (const slot of AMBIENT_SLOTS) {
        const el = layer.querySelector(`.ytm-ambient-stack[data-slot="${slot}"]`);
        if (!el) continue;
        el.classList.remove("is-video");
        // The colours of the previous track are cleared, so the light of the
        // new one does not show up with the old colours.
        el.style.removeProperty("--ytm-ambient-bright");
        el.style.removeProperty("--ytm-ambient-dark");
      }
      updateAmbientLight(key);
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
      known &&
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
    // The panel can be rebuilt while the track stays the same - YouTube Music
    // remounts the shelf now and then. Then the lines have to be put back in,
    // even though nothing about the track changed.
    const lyricsTrack = lyricsPane.querySelector("#ytm-lyrics-track");
    const alreadyRendered =
      lyricsTrack && lyricsTrack.querySelectorAll(".ytm-lyric-line").length > 0;
    if (
      !forceRefresh &&
      !tabJustSwitched &&
      renderedTrackKey === renderId &&
      alreadyRendered &&
      lyricItems.length > 0
    ) {
      updateSurfaceVisibility(fullscreenActive, tabSelected);
      return;
    }

    renderedTrackKey = renderId;
    const timeline = buildCleanTimeline(baseTimed);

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

  // The player bar turns more solid when the cursor comes near it.
  document.addEventListener("mousemove", handleStowPointer, { passive: true });
  document.addEventListener("mouseleave", () => {
    bottomHover = false;
    syncStowState();
  });

  document.addEventListener(
    "click",
    () => {
      setTimeout(() => {
        bindVideoListener();
        renderLyricsView(false);
        syncStowState();
      }, 120);
    },
    true
  );

  renderLyricsView(true);
  pollTimer = setInterval(() => {
    bindVideoListener();
    renderLyricsView(false);
    syncStowState();
  }, 1500);

  // A music video changes all the time, so its colours are read on their own
  // clock. Reading a canvas costs a little, so it is not done every tick.
  setInterval(() => {
    updateAmbientFromVideo();
  }, AMBIENT_VIDEO_INTERVAL_MS);

  // The artwork of a track can take a while to arrive, and a track without a
  // video has nothing else to take the colours from. So the lookup is tried
  // again for as long as the light is still empty.
  setInterval(() => {
    if (!ambientColors && ambientKey && ambientKey === activeTrackKey) {
      updateAmbientLight(ambientKey);
    }
  }, AMBIENT_RETRY_INTERVAL_MS);
})();