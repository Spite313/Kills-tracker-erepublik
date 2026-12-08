// ==UserScript==
// @name         eRep Fighter Kills Export
// @namespace    http://tampermonkey.net/
// @version      2.2
// @description  Opponents Defeated per player: country download, custom dashboards, weekly challenge estimate.
// @match        https://www.erepublik.com/en/main/leaderboards*
// @grant        none
// @run-at       document-end
// ==/UserScript==

(function () {
    'use strict';
    const COUNTRIES = ("1:Romania,9:Brazil,10:Italy,11:France,12:Germany,13:Hungary,14:China,15:Spain,23:Canada,24:USA,26:Mexico,27:Argentina,28:Venezuela,29:United Kingdom,30:Switzerland,31:Netherlands,32:Belgium,33:Austria,34:Czech Republic,35:Poland,36:Slovakia,37:Norway,38:Sweden,39:Finland,40:Ukraine,41:Russia,42:Bulgaria,43:Turkey,44:Greece,45:Japan,47:South Korea,48:India,49:Indonesia,50:Australia,51:South Africa,52:Moldova,53:Portugal,54:Ireland,55:Denmark,56:Iran,57:Pakistan,58:Israel,59:Thailand,61:Slovenia,63:Croatia,64:Chile,65:Serbia,66:Malaysia,67:Philippines,68:Singapore,69:Bosnia,70:Estonia,71:Latvia,72:Lithuania,73:North Korea,74:Uruguay,75:Paraguay,76:Bolivia,77:Peru,78:Colombia,79:North Macedonia,80:Montenegro,81:Taiwan,82:Cyprus,83:Belarus,84:New Zealand,164:Saudi Arabia,165:Egypt,166:UAE,167:Albania,168:Georgia,169:Armenia,170:Nigeria,171:Cuba")
        .split(",").map(s => s.split(":")).sort((a, b) => a[1].localeCompare(b[1]));
    const NAMES = Object.fromEntries(COUNTRIES);
    const GROUND = "#d08770", AIR = "#5ea8e0";
    const el = (tag, css, text) => {
        const e = document.createElement(tag);
        if (css) e.style.cssText = css;
        if (text !== undefined) e.textContent = text;
        return e;
    };
    const CONTROL = "font-size:16px;padding:9px;margin:0 6px 6px 0;background:#2e3440;color:#fff;border:1px solid #4c566a;border-radius:6px;height:auto;width:auto";
    const button = (text, fn) => { const b = el("button", CONTROL, text); b.onclick = fn; return b; };
    const select = options => {
        const s = el("select", CONTROL);
        options.forEach(([value, label]) => { const o = el("option", "", label); o.value = value; s.appendChild(o); });
        return s;
    };
    const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch (e) { return d; } };
    const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { status.textContent = "Could not save on this device"; } };
    const fmt = n => n.toLocaleString("en-GB");

    const launcher = button("🎯 Fighter kills");
    const panel = el("div", "display:none;box-sizing:border-box;padding:10px;background:#191e24;color:#eee;overflow:auto;font:14px Arial,sans-serif;text-align:left");
    [launcher, panel].forEach(e => {
        Object.assign(e.style, { position: "fixed", zIndex: "2147483647", transformOrigin: "0 0" });
        document.documentElement.appendChild(e);
    });
    function place() {
        const v = window.visualViewport;
        const s = v ? v.scale : 1, w = v ? v.width : innerWidth, h = v ? v.height : innerHeight;
        const x = v ? v.offsetLeft : 0, y = v ? v.offsetTop : 0, t = "scale(" + 1 / s + ")";
        Object.assign(panel.style, { left: x + "px", top: y + "px", width: w * s + "px", height: h * s + "px", transform: t });
        Object.assign(launcher.style, { left: x + (w - launcher.offsetWidth / s) / 2 + "px", top: y + (h - launcher.offsetHeight / s) / 2 + "px", transform: t });
    }
    setInterval(place, 300);
    launcher.onclick = () => { panel.style.display = "block"; launcher.style.display = "none"; };

    /* ---- weekly challenge model ---- */
    let detected = null;
    const override = el("input", CONTROL + ";width:130px");
    override.type = "number";
    override.placeholder = "Week PP";
    // PP is remembered per week, keyed by the week's start date (reset assumed Tuesday 08:00 UTC)
    const ppWeeks = load("fk-pp-weeks", {});
    const weekStart = off => {
        const W = 7 * 864e5, anchor = Date.UTC(2024, 0, 2, 8);
        return new Date(anchor + (Math.floor((Date.now() - anchor) / W) - Number(off)) * W).toISOString().slice(0, 10);
    };

    // Same detection as Lux Mechanos: largest reward tier in the weekly challenge popup
    async function weeklyPP() {
        if (detected) return detected;
        try {
            for (const method of ["GET", "POST"]) {
                const r = await fetch("/en/main/weekly-challenge-rewards", { method, credentials: "same-origin", cache: "no-store", headers: { "X-Requested-With": "XMLHttpRequest" } });
                const html = r.ok ? await r.text() : "";
                if (!html.includes("WeeklyRewardsList")) continue;
                const text = new DOMParser().parseFromString(html, "text/html").body.textContent;
                const found = (text.match(/\d{1,3}(?:[,. ]\d{3})+|\d{5,6}/g) || [])
                    .map(m => Number(m.replace(/[,. ]/g, "")))
                    .filter(n => n >= 40000 && n <= 200000 && n % 500 === 0);
                if (found.length) return (detected = { max: Math.max(...found), src: "detected" });
            }
        } catch (e) { /* fall through */ }
        return { max: 40000, src: "ASSUMED - detection failed" };
    }
    const EPIC_KILLS = 20000 / 9;
    const limitKills = max => Math.ceil(EPIC_KILLS + (max - 20000) / 3);
    const estPP = kills => Math.round(kills <= EPIC_KILLS ? kills * 9 : 20000 + (kills - EPIC_KILLS) * 3);

    /* ---- polling ---- */
    let busy = false;
    const sleep = ms => new Promise(done => setTimeout(done, ms));

    async function board(type, cid, off, div, slow) {
        const r = await fetch(`/en/main/leaderboards-${type}-rankings/${cid}/${off}/0/${div}`, {
            credentials: "same-origin", cache: "no-store",
            headers: { "X-Requested-With": "XMLHttpRequest", "Accept": "application/json" }
        });
        if (!r.ok) throw new Error("HTTP " + r.status + " (stopped; wait before trying again)");
        const j = await r.json();
        await sleep(slow ? 2000 + Math.random() * 1000 : 800);
        return Object.values(j.top || {});
    }

    async function fetchCountry(cid, divs, slow, off = "0") {
        const players = {};
        const add = (rows, key) => rows.forEach(o => {
            const p = players[o.id] || (players[o.id] = { id: o.id, name: o.name, cid });
            p[key] = (p[key] || 0) + (Number(String(o.values).replace(/,/g, "")) || 0);
        });
        for (const d of divs) {
            status.textContent = "Fetching " + NAMES[cid] + " D" + d + "...";
            add(await board("kills", cid, off, d, slow), "ground");
        }
        status.textContent = "Fetching " + NAMES[cid] + " air...";
        add(await board("kills-aircraft", cid, off, "0", slow), "air");
        return Object.values(players).map(p => Object.assign(p, { total: (p.ground || 0) + (p.air || 0) }));
    }

    async function guard(job) {
        if (busy) return;
        busy = true;
        try { await job(); } catch (e) { status.textContent = "Failed: " + e.message; }
        busy = false;
    }

    const week = select([["0", "This week"], ["1", "1 week ago"], ["2", "2 weeks ago"], ["3", "3 weeks ago"]]);
    async function ppFor(off) {
        const key = weekStart(off), saved = ppWeeks[key];
        if (saved && (saved.src === "manual" || off !== "0")) return saved;
        if (off !== "0") return { max: 0 };
        const pp = await weeklyPP();
        if (pp.src === "detected") { ppWeeks[key] = pp; store("fk-pp-weeks", ppWeeks); showPP(); }
        return pp;
    }
    const showPP = () => { override.value = ppWeeks[weekStart(week.value)]?.max || ""; };
    week.onchange = showPP;
    override.onchange = () => {
        const key = weekStart(week.value), max = Number(override.value);
        if (max >= 20000) ppWeeks[key] = { max, src: "manual" }; else delete ppWeeks[key];
        store("fk-pp-weeks", ppWeeks);
        showPP();
        // redraw what is already on screen, without polling again
        if (result && result.start === key) {
            result.pp = ppWeeks[key] || { max: 0 };
            result.full = result.all && result.pp.max > 0;
            draw();
        }
    };
    showPP();
    const suffix = off => off === "0" ? "" : " " + off + "wk ago";

    /* ---- shared output ---- */
    const status = el("div", "margin:4px 0;color:#81a1c1");
    const chart = el("div");
    let result = null, showAll = false;

    function show(title, list, pp, all, off) {
        list.sort((a, b) => (b.total ?? -1) - (a.total ?? -1));
        result = { title: title + suffix(off), list, pp, all, full: all && pp.max > 0, off, start: weekStart(off), date: new Date().toISOString().slice(0, 10) };
        showAll = false;
        status.textContent = result.title + " · " + list.length + " players";
        draw();
    }

    function draw() {
        const { list, pp, full } = result;
        chart.textContent = "";
        const listed = list.filter(p => p.total !== undefined);
        const limit = limitKills(pp.max);
        const over = listed.filter(p => p.total > limit).length;
        if (full && listed.length) {
            const s = listed.map(p => estPP(p.total) / pp.max * 100).sort((a, b) => a - b);
            const m = s.length >> 1;
            const median = s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
            chart.append(el("div", "padding:8px;margin:6px 0;background:#2e3440;font-weight:bold",
                over + " of " + listed.length + " listed players over · median " + Math.round(median) + "% of weekly · " + fmt(pp.max) + " PP (" + pp.src + ")"));
        } else if (!full) {
            chart.append(el("div", "margin:6px 0", result.all ? "PP unknown for this week: enter it in the PP box." : "Weekly estimate needs D1-D4."));
        }
        chart.append(el("div", "margin:4px 0", "Orange ground · blue air · * one board only" + (full && over ? " · white line = weekly (" + fmt(limit) + " kills)" : "")));
        const max = Math.max(1, ...listed.map(p => p.total));
        list.slice(0, showAll ? undefined : 20).forEach((p, i) => {
            const row = el("div", "margin:7px 0");
            const label = (i + 1) + ". " + p.name + " (" + NAMES[p.cid] + ")";
            if (p.total === undefined) {
                row.textContent = label + " — not listed";
            } else {
                const one = p.ground === undefined || p.air === undefined;
                row.append(el("div", "", label + (one ? " *" : "") + " — " + fmt(p.total) + " (G " + (p.ground ?? "–") + " / A " + (p.air ?? "–") + ")" +
                    (full ? " · " + Math.round(estPP(p.total) / pp.max * 100) + "%" : "")));
                const bar = el("div", "display:flex;height:12px;background:#2e3440;position:relative");
                bar.append(el("div", "background:" + GROUND + ";width:" + 100 * (p.ground || 0) / max + "%"),
                    el("div", "background:" + AIR + ";width:" + 100 * (p.air || 0) / max + "%"));
                if (full && over) bar.append(el("div", "position:absolute;top:-2px;bottom:-2px;width:2px;background:#fff;left:" + 100 * limit / max + "%"));
                row.append(bar);
            }
            chart.append(row);
        });
        if (list.length > 20) chart.append(button(showAll ? "Show top 20" : "Show all " + list.length, () => { showAll = !showAll; draw(); }));
    }

    function csv() {
        const q = v => {
            let s = String(v ?? "");
            if (/^[=+\-@]/.test(s)) s = "'" + s;
            return '"' + s.replace(/"/g, '""') + '"';
        };
        const { list, pp, full, off, start, date } = result;
        const rows = list.map(p => [date, start, off, NAMES[p.cid], p.name, p.id, p.ground, p.air, p.total,
            full && p.total !== undefined ? estPP(p.total) : "", pp.max || "",
            full && p.total !== undefined ? Math.round(estPP(p.total) / pp.max * 100) : ""]);
        return [["date", "week_start", "weeks_back", "country", "player", "id", "ground", "air", "total", "est_pp", "weekly_pp", "pct_weekly"]]
            .concat(rows).map(r => r.map(q).join(",")).join("\r\n");
    }
    const save = button("Download CSV", () => {
        if (!result) return;
        const a = el("a");
        a.href = URL.createObjectURL(new Blob(["\ufeff" + csv()], { type: "text/csv;charset=utf-8" }));
        a.download = "kills-" + result.title.replace(/[^\w]+/g, "-") + "-" + result.date + ".csv";
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    });
    const copy = button("Copy CSV", async () => {
        if (!result) return;
        try { await navigator.clipboard.writeText(csv()); status.textContent = "CSV copied"; }
        catch (e) { status.textContent = "Copy blocked - use Download CSV"; }
    });

    /* ---- tab 1: country download ---- */
    const country = select(COUNTRIES);
    country.value = load("fk-country", "166");
    const division = select([["all", "Ground: D1-D4"], ["1", "D1"], ["2", "D2"], ["3", "D3"], ["4", "D4"]]);
    const tab1 = el("div");
    tab1.append(country, division, button("Fetch", () => guard(async () => {
        const cid = country.value, all = division.value === "all", off = week.value;
        store("fk-country", cid);
        chart.textContent = "";
        result = null;
        const pp = await ppFor(off);
        show(NAMES[cid], await fetchCountry(cid, all ? ["1", "2", "3", "4"] : [division.value], false, off), pp, all, off);
    })));

    /* ---- tab 2: custom dashboards ---- */
    let dashes = load("fk-dashboards", {});
    const cache = {};
    const picker = select([]);
    const members = el("div", "margin:6px 0");
    const warning = el("div", "margin:6px 0;color:#ebcb8b");
    const addCountry = select(COUNTRIES);
    addCountry.value = country.value;
    const search = el("input", CONTROL);
    search.placeholder = "Search player name";
    const matches = el("div");
    const current = () => dashes[picker.value] || [];
    const countriesOf = list => [...new Set(list.map(p => p.cid))];

    function refresh(name) {
        picker.textContent = "";
        Object.keys(dashes).forEach(n => { const o = el("option", "", n); o.value = n; picker.appendChild(o); });
        if (name && dashes[name]) picker.value = name;
        members.textContent = "";
        current().forEach(p => members.append(button(p.name + " (" + NAMES[p.cid] + ") ✕", () => {
            dashes[picker.value] = current().filter(x => x.id !== p.id);
            store("fk-dashboards", dashes);
            refresh(picker.value);
        })));
        const n = countriesOf(current()).length;
        warning.textContent = "⚠ Running this makes " + n * 5 + " leaderboard polls (" + n + " countries × 5), plus up to 2 to check weekly PP. " +
            (n * 5 > 25 ? "Gaps will be 2-3s. " : "") + "Don't run it often or with many countries.";
    }
    picker.onchange = () => refresh(picker.value);

    function findPlayers() {
        matches.textContent = "";
        const q = search.value.trim().toLowerCase();
        (cache[addCountry.value] || []).filter(p => p.name.toLowerCase().includes(q)).slice(0, 15).forEach(p => {
            matches.append(button("+ " + p.name, () => {
                if (!picker.value) { status.textContent = "Create a dashboard first"; return; }
                if (!current().some(x => x.id === p.id)) current().push({ id: p.id, name: p.name, cid: p.cid });
                store("fk-dashboards", dashes);
                refresh(picker.value);
            }));
        });
    }
    search.oninput = findPlayers;
    addCountry.onchange = findPlayers;

    const tab2 = el("div", "display:none");
    tab2.append(picker, button("New", () => {
        const name = (prompt("Dashboard name") || "").trim();
        if (!name) return;
        if (!Object.hasOwn(dashes, name)) dashes[name] = [];
        store("fk-dashboards", dashes);
        refresh(name);
    }), button("Delete", () => {
        if (!picker.value || !confirm("Delete dashboard " + picker.value + "?")) return;
        delete dashes[picker.value];
        store("fk-dashboards", dashes);
        refresh();
    }), members, warning, button("Run dashboard", () => guard(async () => {
        const off = week.value, name = picker.value, wanted = current().slice(), cids = countriesOf(wanted);
        const polls = cids.length * 5;
        if (!polls || !confirm("This will make " + polls + " leaderboard polls. Continue?")) return;
        chart.textContent = "";
        result = null;
        const pp = await ppFor(off);
        const found = {};
        for (const cid of cids) (await fetchCountry(cid, ["1", "2", "3", "4"], polls > 25, off)).forEach(p => { found[p.id] = p; });
        show(name, wanted.map(p => found[p.id] || Object.assign({}, p)), pp, true, off);
    })), el("div", "margin:10px 0 4px;font-weight:bold", "Add players (loading a country = 5 polls)"),
    addCountry, button("Load players", () => guard(async () => {
        const cid = addCountry.value;
        if (!cache[cid]) cache[cid] = await fetchCountry(cid, ["1", "2", "3", "4"], false);
        status.textContent = NAMES[cid] + ": " + cache[cid].length + " players loaded";
        findPlayers();
    })), search, matches);

    const switchTab = n => {
        if (busy) return;
        tab1.style.display = n === 1 ? "" : "none";
        tab2.style.display = n === 2 ? "" : "none";
        chart.textContent = "";
        status.textContent = "";
        result = null;
    };
    panel.append(button("✕", () => { panel.style.display = "none"; launcher.style.display = ""; }),
        button("Country download", () => switchTab(1)), button("Custom dashboards", () => switchTab(2)),
        el("br"), week, override, tab1, tab2, save, copy, status, chart);
    refresh();
    place();
})();
