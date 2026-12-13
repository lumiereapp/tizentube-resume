/*
 * TizenTube Resume Recovery
 *
 * On Tizen (seen on 2019 Frame TVs, Tizen 5) the media pipeline is torn down
 * when another app is opened. YouTube's web player never notices, so after
 * returning the UI works but video stays frozen or black until the whole app
 * is force-restarted.
 *
 * This script:
 *  1. Detects a return from the background (visibilitychange, or a gap in
 *     timer ticks for when Tizen suspends the page without firing the event).
 *  2. Checks whether video actually plays (the one on screen, or the next one
 *     you open).
 *  3. If not, reloads the video through YouTube's own PlayerService at the
 *     same position (soft recovery).
 *  4. If that fails too, reloads the page and seeks back (hard recovery),
 *     which is the same as a force-restart but keeps your place.
 *
 * Written in ES5 so it runs on old Tizen browsers without a build step.
 */
(function () {
    if (window.__ttResumeRecovery) return;
    window.__ttResumeRecovery = true;

    var TAG = '[TT-Resume]';
    var TICK_MS = 1000;
    var SUSPEND_GAP_MS = 4000;      // timer gap that means "we were suspended"
    var MIN_HIDDEN_MS = 1500;       // ignore very short visibility flickers
    var ARM_WINDOW_MS = 30 * 60 * 1000; // keep checking new videos for 30 min after resume
    var HARD_RELOAD_COOLDOWN_MS = 90 * 1000;
    var PENDING_KEY = 'tt-resume-pending';
    var LAST_RELOAD_KEY = 'tt-resume-last-reload';

    var lastTick = Date.now();
    var hiddenAt = 0;
    var lastSnapshot = null;
    var armedUntil = 0;
    var checking = false;
    var verifiedKey = null;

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
            }, 3500);
        } catch (e) { /* ignore */ }
    }

    function getPlayerService() {
        try {
            var yttv = window._yttv;
            if (!yttv) return null;
            for (var k in yttv) {
                if (!Object.prototype.hasOwnProperty.call(yttv, k)) continue;
                var v = yttv[k];
                if (v && v.mappings && typeof v.mappings.get === 'function') {
                    var ps = v.mappings.get('PlayerService');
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
        return document.querySelector('video');
    }

    function currentVideoId() {
        var ps = getPlayerService();
        var cfg = ps && ps.loadedPlaybackConfig;
        if (cfg && cfg.watchEndpoint && cfg.watchEndpoint.videoId) return cfg.watchEndpoint.videoId;
        var m = /[?&]v=([^&]+)/.exec(location.hash);
        return m ? decodeURIComponent(m[1]) : null;
    }

    function takeSnapshot() {
        var v = getVideo();
        return {
            watching: isWatchPage() && !!v,
            videoId: currentVideoId(),
            time: v ? Math.floor(v.currentTime || 0) : 0,
            paused: v ? !!v.paused : true
        };
    }

    // Plays the video briefly and reports whether time actually advances.
    function probePlayback(done) {
        var v = getVideo();
        if (!v) return done(false);
        var wasPaused = v.paused;
        var t0 = v.currentTime;
        try {
            var p = v.play();
            if (p && typeof p.catch === 'function') p.catch(function () { /* ignore */ });
        } catch (e) { /* ignore */ }
        setTimeout(function () {
            var v2 = getVideo();
            var ok = !!v2 && v2 === v && v2.readyState >= 2 && (v2.currentTime - t0) > 0.3;
            if (ok && wasPaused && lastSnapshot && lastSnapshot.paused) {
                try { v2.pause(); } catch (e) { /* ignore */ }
            }
            done(ok);
        }, 3000);
    }

    function softRecover(snap, done) {
        var ps = getPlayerService();
        var cfg = ps && ps.loadedPlaybackConfig;
        if (!ps || !cfg || !cfg.watchEndpoint || typeof ps.loadVideo !== 'function') {
            log('soft recovery unavailable');
            return done(false);
        }
        log('soft recovery: reloading video', cfg.watchEndpoint.videoId, 'at', snap.time);
        toast('TizenTube: restarting player…');
        try {
            cfg.watchEndpoint.startTimeSeconds = snap.time;
            ps.loadVideo(cfg);
        } catch (e) {
            log('soft recovery threw', e);
            return done(false);
        }
        setTimeout(function () { probePlayback(done); }, 3000);
    }

    function hardRecover(snap) {
        var last = 0;
        try { last = parseInt(sessionStorage.getItem(LAST_RELOAD_KEY) || '0', 10); } catch (e) { /* ignore */ }
        if (Date.now() - last < HARD_RELOAD_COOLDOWN_MS) {
            log('hard recovery skipped (cooldown)');
            toast('TizenTube: could not restart video — please relaunch');
            return;
        }
        log('hard recovery: reloading page');
        toast('TizenTube: reloading…');
        try {
            sessionStorage.setItem(LAST_RELOAD_KEY, String(Date.now()));
            if (snap.videoId) {
                sessionStorage.setItem(PENDING_KEY, JSON.stringify({ videoId: snap.videoId, time: snap.time }));
            }
        } catch (e) { /* ignore */ }
        var base = location.href.split('#')[0];
        var target = snap.videoId
            ? base + '#/watch?v=' + encodeURIComponent(snap.videoId) + '&t=' + snap.time + 's'
            : base;
        setTimeout(function () {
            location.replace(target);
            setTimeout(function () { location.reload(); }, 200);
        }, 800);
    }

    function checkAndRecover(reason) {
        if (checking) return;
        if (!isWatchPage() || !getVideo()) return;
        var snap = takeSnapshot();
        // Use the pre-suspend position if it is the same video.
        if (lastSnapshot && lastSnapshot.videoId === snap.videoId && lastSnapshot.time > snap.time) {
            snap.time = lastSnapshot.time;
        }
        var key = snap.videoId + '@' + armedUntil;
        if (verifiedKey === key) return;
        checking = true;
        log('checking playback (' + reason + ')', snap.videoId);
        probePlayback(function (ok) {
            if (ok) {
                log('playback healthy');
                verifiedKey = key;
                armedUntil = 0;
                checking = false;
                return;
            }
            softRecover(snap, function (ok2) {
                checking = false;
                if (ok2) {
                    log('soft recovery worked');
                    toast('TizenTube: playback restored');
                    verifiedKey = key;
                    armedUntil = 0;
                } else {
                    hardRecover(snap);
                }
            });
        });
    }

    function onResume(source, awayMs) {
        log('resumed via ' + source + ' after ' + Math.round(awayMs / 1000) + 's');
        armedUntil = Date.now() + ARM_WINDOW_MS;
        verifiedKey = null;
        setTimeout(function () { checkAndRecover('resume'); }, 1500);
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
        if (document.hidden) return;
        if (gap > SUSPEND_GAP_MS && !hiddenAt) {
            onResume('timer-gap', gap);
            return;
        }
        var snap = takeSnapshot();
        if (snap.watching) lastSnapshot = snap;
    }, TICK_MS);

    // After a resume, also check the next video you open (it may show black).
    window.addEventListener('hashchange', function () {
        if (armedUntil && Date.now() < armedUntil && isWatchPage()) {
            setTimeout(function () { checkAndRecover('new video after resume'); }, 4000);
        }
    });

    // After a hard reload, seek back to where you were.
    (function restorePending() {
        var pending = null;
        try {
            pending = JSON.parse(sessionStorage.getItem(PENDING_KEY) || 'null');
            sessionStorage.removeItem(PENDING_KEY);
        } catch (e) { /* ignore */ }
        if (!pending || !pending.time) return;
        var tries = 0;
        var iv = setInterval(function () {
            tries++;
            var v = getVideo();
            if (v && v.readyState >= 1 && currentVideoId() === pending.videoId) {
                if (Math.abs(v.currentTime - pending.time) > 5) {
                    try { v.currentTime = pending.time; } catch (e) { /* ignore */ }
                }
                log('restored position', pending.time);
                clearInterval(iv);
            } else if (tries > 60) {
                clearInterval(iv);
            }
        }, 1000);
    })();

    log('loaded');
})();
