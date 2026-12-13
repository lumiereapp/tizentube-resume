/*
 * TizenTube Resume Recovery (v3)
 *
 * Problem (verified on a 2019 Frame, Tizen 5, via remote DevTools):
 * when another app is opened, Tizen detaches the media pipeline from YouTube's
 * <video> element. After returning, that specific element is permanently
 * broken: play() returns a promise that never settles, even after YouTube
 * reloads the stream into it. A freshly created <video> element plays fine.
 *
 * A page reload is not an option: TizenBrew injects TizenTube through a
 * debugger connection that is gone by then, so a reload loses TizenTube.
 *
 * Fix: after returning to the app, replace YouTube's <video> element with a
 * fresh one inside YouTube's own media-element wrapper (moving its event
 * listeners over), then ask YouTube's PlayerService to reload the video and
 * seek back to where you were.
 *
 * Written in ES5 so it runs on old Tizen browsers without a build step.
 */
(function () {
    if (window.__ttResumeRecovery) return;
    window.__ttResumeRecovery = 3;

    var TAG = '[TT-Resume]';
    var TICK_MS = 1000;
    var SUSPEND_GAP_MS = 4000;   // timer gap that means "we were suspended"
    var MIN_HIDDEN_MS = 1000;    // ignore very short visibility flickers
    var SETTLE_MS = 1500;        // let YouTube run its own resume logic first

    var lastTick = Date.now();
    var hiddenAt = 0;
    var lastSnapshot = null;
    var busy = false;

    function log() {
        try {
            var args = Array.prototype.slice.call(arguments);
            args.unshift(TAG);
            console.info.apply(console, args);
        } catch (e) { /* ignore */ }
    }

    function toast(text) {
        try {
            var el = document.createElement('div');
            el.textContent = text;
            el.style.cssText = 'position:fixed;top:3vh;right:3vw;z-index:2147483647;' +
                'background:rgba(15,15,15,0.92);color:#fff;font:2.2vh sans-serif;' +
                'padding:1.4vh 2vw;border-radius:1vh;pointer-events:none;';
            document.body.appendChild(el);
            setTimeout(function () {
                if (el.parentNode) el.parentNode.removeChild(el);
            }, 3000);
        } catch (e) { /* ignore */ }
    }

    function getPlayerService() {
        try {
            var yttv = window._yttv;
            if (!yttv) return null;
            for (var k in yttv) {
                var v = yttv[k];
                if (v && v.mappings && typeof v.mappings.get === 'function') {
                    var ps = v.mappings.get('PlayerService');
                    // Newer YouTube TV builds wrap it as { type: 'mapping', value: instance }.
                    if (ps && ps.value && typeof ps.value === 'object') ps = ps.value;
                    if (ps) return ps;
                }
            }
        } catch (e) { /* ignore */ }
        return null;
    }

    function isWatchPage() {
        return location.hash.indexOf('/watch') !== -1;
    }

    function getVideo() {
        return document.querySelector('video.html5-main-video') || document.querySelector('video');
    }

    function takeSnapshot() {
        var v = getVideo();
        return {
            watching: isWatchPage() && !!v,
            time: v ? (v.currentTime || 0) : 0,
            paused: v ? !!v.paused : true
        };
    }

    // Find every object reachable from window._yttv that holds a reference to `el`.
    function findReferences(el) {
        var seen = [];
        var queue = [];
        var refs = [];
        var yttv = window._yttv || {};
        for (var k in yttv) queue.push([yttv[k], 0]);
        var visited = 0;
        var hasSet = typeof Set === 'function';
        var seenSet = hasSet ? new Set() : null;
        function isSeen(o) { return hasSet ? seenSet.has(o) : seen.indexOf(o) !== -1; }
        function markSeen(o) { if (hasSet) seenSet.add(o); else seen.push(o); }

        while (queue.length && visited < 80000) {
            var item = queue.shift();
            var o = item[0];
            var depth = item[1];
            visited++;
            if (!o || (typeof o !== 'object' && typeof o !== 'function')) continue;
            if (isSeen(o) || (typeof Node !== 'undefined' && o instanceof Node)) continue;
            markSeen(o);
            var keys;
            try { keys = Object.getOwnPropertyNames(o); } catch (e) { continue; }
            for (var i = 0; i < keys.length; i++) {
                var val;
                try { val = o[keys[i]]; } catch (e) { continue; }
                if (val === el) {
                    refs.push({ obj: o, key: keys[i] });
                } else if (depth < 9 && val && (typeof val === 'object' || typeof val === 'function') && !isSeen(val)) {
                    queue.push([val, depth + 1]);
                }
            }
        }
        log('scanned ' + visited + ' objects, ' + refs.length + ' references');
        return refs;
    }

    // Replace YouTube's broken <video> with a fresh one, keeping its listeners.
    function swapVideoElement() {
        var old = getVideo();
        if (!old || !old.parentNode) return false;
        var refs = findReferences(old);
        var wrappers = [];
        for (var i = 0; i < refs.length; i++) {
            if (typeof refs[i].obj.listener === 'function') wrappers.push(refs[i].obj);
        }
        if (!wrappers.length) {
            log('media element wrapper not found; cannot swap');
            return false;
        }

        var fresh = document.createElement('video');
        for (var a = 0; a < old.attributes.length; a++) {
            var attr = old.attributes[a];
            if (attr.name !== 'src') fresh.setAttribute(attr.name, attr.value);
        }

        // Move the wrapper's event listeners (stored as {eventName: listener}).
        for (var w = 0; w < wrappers.length; w++) {
            var wrapper = wrappers[w];
            for (var key in wrapper) {
                var map = wrapper[key];
                if (!map || typeof map !== 'object' || Object.prototype.toString.call(map) !== '[object Object]') continue;
                var events = Object.keys(map);
                if (!events.length) continue;
                var allListener = true;
                for (var e = 0; e < events.length; e++) {
                    if (map[events[e]] !== wrapper.listener) { allListener = false; break; }
                }
                if (!allListener) continue;
                for (var e2 = 0; e2 < events.length; e2++) {
                    try { old.removeEventListener(events[e2], wrapper.listener); } catch (x) { /* ignore */ }
                    fresh.addEventListener(events[e2], wrapper.listener);
                }
                log('moved ' + events.length + ' listeners');
            }
        }

        try { old.pause(); } catch (x) { /* ignore */ }
        old.parentNode.replaceChild(fresh, old);
        for (var r = 0; r < refs.length; r++) {
            try { refs[r].obj[refs[r].key] = fresh; } catch (x) { /* ignore */ }
        }
        try { old.removeAttribute('src'); old.load(); } catch (x) { /* ignore */ }
        log('video element replaced');
        return true;
    }

    var ENFORCE_MS = 12000;     // keep the restored state while YouTube runs its own resume logic
    var MAX_SEEKS = 4;
    // The TV decoder only seeks to keyframes (a few seconds apart), so a seek can
    // land up to ~5 s early. Only correct jumps bigger than that.
    var SEEK_TOLERANCE_S = 6;
    var enforcing = null;

    function psCall(name, arg) {
        var ps = getPlayerService();
        if (ps && typeof ps[name] === 'function') {
            try { ps[name](arg); return true; } catch (e) { /* fall through */ }
        }
        return false;
    }

    // YouTube runs its own resume (reload at its last synced position, its own
    // play/pause choice) at about the same time as we do, in either order. So
    // instead of a one-shot seek, hold position and paused state for a while,
    // and stop as soon as the user presses a key.
    function enforceState(time, keepPaused) {
        if (enforcing) enforcing.stop();
        var until = Date.now() + ENFORCE_MS;
        var seeks = 0;
        var stopped = false;
        function onKey() { log('user input, stop restoring'); stop(); }
        function stop() {
            if (stopped) return;
            stopped = true;
            clearInterval(iv);
            document.removeEventListener('keydown', onKey, true);
            enforcing = null;
        }
        document.addEventListener('keydown', onKey, true);
        var iv = setInterval(function () {
            if (Date.now() > until) return stop();
            var v = getVideo();
            if (!v || v.readyState < 1 || !(v.duration > 0) || v.seeking) return;
            if (time > 3 && time < v.duration - 2 && Math.abs(v.currentTime - time) > SEEK_TOLERANCE_S && seeks < MAX_SEEKS) {
                seeks++;
                log('restoring position ' + Math.round(time) + 's (was ' + Math.round(v.currentTime) + 's)');
                if (!psCall('seekTo', time)) {
                    try { v.currentTime = time; } catch (e) { /* ignore */ }
                }
                return;
            }
            if (keepPaused && !v.paused) {
                log('restoring paused state');
                if (!psCall('pause')) {
                    try { v.pause(); } catch (e) { /* ignore */ }
                }
            } else if (!keepPaused && v.paused && v.readyState >= 3) {
                if (!psCall('play')) {
                    try { var p = v.play(); if (p && p.catch) p.catch(function () {}); } catch (e) { /* ignore */ }
                }
            }
        }, 300);
        enforcing = { stop: stop };
    }

    function recover(snap) {
        if (busy) return;
        busy = true;
        setTimeout(function () { busy = false; }, 8000);

        var swapped = swapVideoElement();
        if (!swapped) return;

        if (!snap || !snap.watching || !isWatchPage()) {
            // Not watching anything: the fresh element is ready for the next video.
            log('element replaced while browsing');
            return;
        }

        var ps = getPlayerService();
        try {
            if (ps && typeof ps.reloadVideo === 'function') {
                ps.reloadVideo();
            } else if (ps && typeof ps.loadVideo === 'function' && ps.loadedPlaybackConfig) {
                ps.loadVideo(ps.loadedPlaybackConfig);
            } else {
                log('PlayerService not available');
                return;
            }
        } catch (e) {
            log('reload threw', e);
            return;
        }
        toast('TizenTube: playback restored');
        enforceState(snap.time, snap.paused);
    }

    function onResume(source, awayMs) {
        log('resumed via ' + source + ' after ' + Math.round(awayMs / 1000) + 's');
        var snap = lastSnapshot;
        lastSnapshot = null;
        setTimeout(function () { recover(snap); }, SETTLE_MS);
    }

    document.addEventListener('visibilitychange', function () {
        if (document.hidden) {
            hiddenAt = Date.now();
        } else if (hiddenAt) {
            var away = Date.now() - hiddenAt;
            hiddenAt = 0;
            lastTick = Date.now();
            if (away >= MIN_HIDDEN_MS) onResume('visibilitychange', away);
        }
    });

    // Tizen sometimes suspends without firing visibilitychange: watch for timer gaps.
    setInterval(function () {
        var now = Date.now();
        var gap = now - lastTick;
        lastTick = now;
        if (document.hidden || hiddenAt) return;
        if (gap > SUSPEND_GAP_MS) {
            onResume('timer-gap', gap);
            return;
        }
        var snap = takeSnapshot();
        if (snap.watching && snap.time > 0) lastSnapshot = snap;
        else if (!isWatchPage()) lastSnapshot = null;
    }, TICK_MS);

    window.__ttResumeRecover = function () { recover(takeSnapshot()); };

    log('loaded (v3)');
})();
