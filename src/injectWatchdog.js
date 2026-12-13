/*
 * TizenTube injection watchdog (runs in the module's TizenBrew service, on the TV).
 *
 * TizenBrew injects TizenTube through a DevTools connection, but its launcher
 * sends "launch module" to the service and navigates to YouTube at the same
 * time. If the page wins that race (or after any page reload), TizenTube is
 * never injected and YouTube runs with ads.
 *
 * This watchdog finds the app's DevTools endpoint, checks every few seconds
 * whether the YouTube TV page has TizenTube, and injects it when missing.
 * The userscript bundle is guarded (window.__ttBundle), so a late injection by
 * TizenBrew itself is harmless.
 *
 * Strict-mode ES5 with Node built-ins only: TizenBrew's service runs an old
 * Node.js (v4 on Tizen 5).
 */
(function () {
    var http = require('http');
    var https = require('https');
    var net = require('net');
    var fs = require('fs');
    var os = require('os');
    var crypto = require('crypto');

    var BUNDLE_URL = '__TT_BUNDLE_URL__';
    var CHECK_MS = 2500;
    var MISSES_BEFORE_INJECT = 2;      // ~5 s grace for TizenBrew's own injection
    var SKIP_PORTS = [8001, 8002, 8080, 8081, 8085, 9197, 9119, 26101];

    var knownTarget = null;            // { host, port }
    var bundleCache = null;
    var misses = 0;
    var busy = false;
    var lastScan = 0;

    // Never let an error escape into TizenBrew's service process.
    function safe(fn) {
        return function () {
            try { return fn.apply(this, arguments); } catch (e) {
                busy = false;
                log('error: ' + (e && e.message));
            }
        };
    }

    function log(msg) {
        try { console.log('[TT-Watchdog] ' + msg); } catch (e) { /* ignore */ }
    }

    function toBuffer(str) {
        return (typeof Buffer.from === 'function' && Buffer.from !== Uint8Array.from)
            ? Buffer.from(str, 'utf8') : new Buffer(str, 'utf8');
    }

    function localHosts() {
        var hosts = ['127.0.0.1'];
        try {
            var ifs = os.networkInterfaces();
            Object.keys(ifs).forEach(function (name) {
                ifs[name].forEach(function (a) {
                    if (a.family === 'IPv4' && !a.internal) hosts.push(a.address);
                });
            });
        } catch (e) { /* ignore */ }
        return hosts;
    }

    function listeningPorts(cb) {
        var ports = [];
        var pending = 2;
        ['/proc/net/tcp', '/proc/net/tcp6'].forEach(function (file) {
            fs.readFile(file, 'utf8', safe(function (err, data) {
                if (!err && data) {
                    data.split('\n').slice(1).forEach(function (line) {
                        var parts = line.trim().split(/\s+/);
                        if (parts.length > 3 && parts[3] === '0A') {
                            var port = parseInt(parts[1].split(':').pop(), 16);
                            if (port && ports.indexOf(port) === -1 && SKIP_PORTS.indexOf(port) === -1) ports.push(port);
                        }
                    });
                }
                if (--pending === 0) {
                    if (ports.length) return cb(ports);
                    scanRange(32768, 65535, cb);
                }
            }));
        });
    }

    // Fallback when /proc is not readable: connect-scan the ephemeral port range.
    function scanRange(from, to, cb) {
        var host = localHosts().pop();
        var open = [];
        var next = from;
        var active = 0;
        var CONCURRENCY = 150;
        (function pump() {
            while (active < CONCURRENCY && next <= to) {
                (function (port) {
                    active++;
                    var s = net.connect({ host: host, port: port });
                    var settled = false;
                    function settle(ok) {
                        if (settled) return;
                        settled = true;
                        try { s.destroy(); } catch (e) { /* ignore */ }
                        if (ok && SKIP_PORTS.indexOf(port) === -1) open.push(port);
                        active--;
                        if (next > to && active === 0) cb(open);
                        else pump();
                    }
                    s.setTimeout(400, safe(function () { settle(false); }));
                    s.on('connect', safe(function () { settle(true); }));
                    s.on('error', safe(function () { settle(false); }));
                })(next++);
            }
        })();
    }

    function getJson(host, port, path, cb) {
        var done = false;
        function finish(err, val) { if (!done) { done = true; cb(err, val); } }
        var req = http.get({ host: host, port: port, path: path }, safe(function (res) {
            var body = '';
            res.setEncoding('utf8');
            res.on('data', function (c) { body += c; if (body.length > 200000) req.abort(); });
            res.on('end', safe(function () {
                try { finish(null, JSON.parse(body)); } catch (e) { finish(e); }
            }));
        }));
        req.on('error', safe(function (e) { finish(e); }));
        req.setTimeout(1500, safe(function () { req.abort(); finish(new Error('timeout')); }));
    }

    function youtubePage(list) {
        if (!list || typeof list.length !== 'number') return null;
        for (var i = 0; i < list.length; i++) {
            var p = list[i];
            if (p && p.type === 'page' && p.webSocketDebuggerUrl &&
                /youtube\.com\/tv/.test(p.url || '')) return p;
        }
        return null;
    }

    // Try host/port pairs one by one until a DevTools page for YouTube TV answers.
    function probeTargets(targets, cb) {
        var i = 0;
        (function next() {
            if (i >= targets.length) return cb(null);
            var t = targets[i++];
            getJson(t.host, t.port, '/json', function (err, list) {
                var page = err ? null : youtubePage(list);
                if (page) return cb({ host: t.host, port: t.port, page: page });
                next();
            });
        })();
    }

    function findYoutubePage(cb) {
        if (knownTarget) {
            return probeTargets([knownTarget], function (found) {
                if (found) return cb(found);
                knownTarget = null;
                findYoutubePage(cb);
            });
        }
        // Don't rescan more often than every 10 s, and only while TizenBrew is on screen.
        if (Date.now() - lastScan < 10000) return cb(null);
        lastScan = Date.now();
        getJson('127.0.0.1', 8001, '/api/v2/applications/xvvl3S1bvH.TizenBrewStandalone', function (err, app) {
            if (!err && app && app.id && !app.visible) return cb(null);
            scanForPage(cb);
        });
    }

    function scanForPage(cb) {
        listeningPorts(function (ports) {
            var hosts = localHosts();
            var targets = [];
            ports.forEach(function (port) {
                hosts.forEach(function (host) { targets.push({ host: host, port: port }); });
            });
            probeTargets(targets, function (found) {
                if (found) {
                    knownTarget = { host: found.host, port: found.port };
                    log('DevTools found at ' + found.host + ':' + found.port);
                }
                cb(found);
            });
        });
    }

    // Minimal WebSocket client: one Runtime.evaluate, then close.
    function evaluate(wsUrl, expression, cb) {
        var m = /^ws:\/\/([^\/:]+):(\d+)(\/.*)$/.exec(wsUrl);
        if (!m) return cb(new Error('bad ws url'));
        var done = false;
        function finish(err, val) {
            if (done) return;
            done = true;
            try { sock.destroy(); } catch (e) { /* ignore */ }
            cb(err, val);
        }
        var sock = net.connect({ host: m[1], port: Number(m[2]) });
        var buf = new Buffer(0);
        var upgraded = false;
        var fragments = [];
        sock.setTimeout(30000, safe(function () { finish(new Error('ws timeout')); }));
        sock.on('error', safe(function (e) { finish(e); }));
        sock.on('close', safe(function () { finish(new Error('ws closed')); }));
        sock.on('connect', safe(function () {
            var key = crypto.randomBytes(16).toString('base64');
            sock.write('GET ' + m[3] + ' HTTP/1.1\r\nHost: ' + m[1] + ':' + m[2] +
                '\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ' + key +
                '\r\nSec-WebSocket-Version: 13\r\n\r\n');
        }));
        sock.on('data', safe(function (chunk) {
            buf = Buffer.concat([buf, chunk]);
            if (!upgraded) {
                var end = buf.toString('binary').indexOf('\r\n\r\n');
                if (end === -1) return;
                if (!/^HTTP\/1\.1 101/.test(buf.toString('binary', 0, 12))) return finish(new Error('handshake failed'));
                upgraded = true;
                buf = buf.slice(end + 4);
                sendText(JSON.stringify({
                    id: 1, method: 'Runtime.evaluate',
                    params: { expression: expression, returnByValue: true }
                }));
            }
            readFrames();
        }));

        function sendText(text) {
            var data = toBuffer(text);
            var len = data.length;
            var header;
            if (len < 126) {
                header = new Buffer(2);
                header[1] = 0x80 | len;
            } else if (len < 65536) {
                header = new Buffer(4);
                header[1] = 0x80 | 126;
                header.writeUInt16BE(len, 2);
            } else {
                header = new Buffer(10);
                header[1] = 0x80 | 127;
                header.writeUInt32BE(0, 2);
                header.writeUInt32BE(len, 6);
            }
            header[0] = 0x81;
            var mask = crypto.randomBytes(4);
            for (var i = 0; i < len; i++) data[i] = data[i] ^ mask[i & 3];
            sock.write(Buffer.concat([header, mask, data]));
        }

        function readFrames() {
            while (buf.length >= 2) {
                var b1 = buf[0];
                var b2 = buf[1];
                var len = b2 & 0x7f;
                var off = 2;
                if (len === 126) {
                    if (buf.length < 4) return;
                    len = buf.readUInt16BE(2); off = 4;
                } else if (len === 127) {
                    if (buf.length < 10) return;
                    len = buf.readUInt32BE(6); off = 10;
                }
                if (buf.length < off + len) return;
                var payload = buf.slice(off, off + len);
                buf = buf.slice(off + len);
                var op = b1 & 0x0f;
                if (op === 8) return finish(new Error('ws closed by peer'));
                if (op === 9 || op === 10) continue;
                fragments.push(payload);
                if (!(b1 & 0x80)) continue;
                var text = Buffer.concat(fragments).toString('utf8');
                fragments = [];
                var msg;
                try { msg = JSON.parse(text); } catch (e) { continue; }
                if (msg.id === 1) {
                    var r = msg.result || {};
                    if (r.exceptionDetails) return finish(new Error('page exception'));
                    return finish(null, r.result ? r.result.value : undefined);
                }
            }
        }
    }

    function fetchText(url, cb, redirects) {
        redirects = redirects || 0;
        https.get(url, safe(function (res) {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects < 3) {
                res.resume();
                return fetchText(res.headers.location, cb, redirects + 1);
            }
            if (res.statusCode !== 200) {
                res.resume();
                return cb(new Error('HTTP ' + res.statusCode));
            }
            var chunks = [];
            res.on('data', function (c) { chunks.push(c); });
            res.on('end', safe(function () { cb(null, Buffer.concat(chunks).toString('utf8')); }));
        })).on('error', safe(function (e) { cb(e); }));
    }

    function getBundle(cb) {
        if (bundleCache) return cb(null, bundleCache);
        fetchText(BUNDLE_URL, function (err, text) {
            if (err) return cb(err);
            bundleCache = text;
            cb(null, text);
        });
    }

    var CHECK_EXPR = '(document.readyState === "complete" && !!window._yttv) ? ' +
        '(window.__ttBundle ? "loaded" : "missing") : "not-ready"';

    function tick() {
        if (busy) return;
        busy = true;
        findYoutubePage(function (found) {
            if (!found) { misses = 0; busy = false; return; }
            evaluate(found.page.webSocketDebuggerUrl, CHECK_EXPR, function (err, state) {
                if (err) { log('check failed: ' + err.message); knownTarget = null; busy = false; return; }
                if (state !== 'missing') { misses = 0; busy = false; return; }
                misses++;
                if (misses < MISSES_BEFORE_INJECT) { busy = false; return; }
                getBundle(function (err2, bundle) {
                    if (err2) { log('bundle download failed: ' + err2.message); busy = false; return; }
                    log('TizenTube missing on YouTube page, injecting');
                    evaluate(found.page.webSocketDebuggerUrl, bundle + '\n;"injected"', function (err3) {
                        if (err3) log('inject failed: ' + err3.message);
                        misses = 0;
                        busy = false;
                    });
                });
            });
        });
    }

    setInterval(safe(tick), CHECK_MS);
    log('started');
})();
