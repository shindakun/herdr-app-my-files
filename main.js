// A lazy file browser for the focused pane's folder, with bounded read-only previews.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, TextView } from "gpui-base";
import { spaces, panes, focused, exec, appHome, readTextFile, watchFolder, theme, settings, window, shared, setShared } from "herdr";

const WRAP_KEY = "my-files.wrap";
const wrapOn = () => shared(WRAP_KEY) !== false;

const MD_KEY = "my-files.markdown";
const MD_EXT = new Set(["md", "markdown", "mdown", "mkd"]);
const mdOn = () => shared(MD_KEY) !== false;

// Tree paths are relative to the root; a link target outside the root stays absolute.
// Absolute paths are "/x/y" or, on Windows, "C:/x/y" (link handling uses "/" only).
const slash = p => p.replace(/\\/g, "/");
const isAbsolute = p => p.startsWith("/") || /^[a-z]:[\\/]/i.test(p);
const full = (root, path) => isAbsolute(path) ? path : `${root}/${path}`;

// Joins an absolute folder and a relative path. ".." stops at the top of the drive.
function joinAbsolute(dir, target) {
  dir = slash(dir);
  const drive = /^[a-z]:/i.test(dir) ? dir.slice(0, 2) : "";
  const parts = normalize(`${dir.slice(drive.length)}/${target}`).split("/").filter(p => p !== "..");
  return `${drive}/${parts.join("/")}`;
}

// The root-relative path for an absolute path inside the root, else the absolute path.
function underRoot(root, abs) {
  const r = slash(root).replace(/\/+$/, "");
  const windows = /^[a-z]:/i.test(r);
  const inside = windows ? abs.toLowerCase().startsWith(r.toLowerCase() + "/") : abs.startsWith(r + "/");
  return inside ? abs.slice(r.length + 1) : abs;
}

function normalize(path) {
  const out = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") { if (out.length && out[out.length - 1] !== "..") out.pop(); else out.push(".."); }
    else out.push(part);
  }
  return out.join("/");
}

// Wikilinks: [[Note]], [[Note|label]], [[Note#Heading]], ![[embed]]. The renderer
// knows only Markdown links, so each one becomes a link relative to the shown file.
const WIKI = /(!?)\[\[([^\[\]\n]+?)\]\]/g;
const escLabel = s => s.replace(/[\[\]\\]/g, "\\$&");
const encodePath = p => p.split("/").map(s => s === ".." ? s : encodeURIComponent(s)).join("/");

// The path to `to` from the folder `fromDir`; both are relative to the root.
function relative(fromDir, to) {
  const a = fromDir ? fromDir.split("/") : [], b = to.split("/");
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => ".."), ...b.slice(i)].join("/");
}

// Obsidian aliases from a note's YAML frontmatter: `aliases: [A, "B"]`,
// `aliases: A, B`, or a `- A` list on the next lines. `alias:` works too.
function frontmatterAliases(text) {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return [];
  const unquote = s => s.trim().replace(/^(["'])(.*)\1$/, "$2").trim();
  // Comma-separated items; a quoted item keeps its commas.
  const items = s => [...s.matchAll(/\s*(?:"([^"]*)"|'([^']*)'|([^,]+))/g)].map(m => (m[1] ?? m[2] ?? m[3]).trim());
  const out = [];
  for (let i = 1; i < lines.length && !/^(---|\.\.\.)\s*$/.test(lines[i]); i++) {
    const m = lines[i].match(/^(aliases|alias)\s*:\s*(.*)$/i);
    if (!m) continue;
    const rest = m[2].trim();
    if (rest.startsWith("[")) out.push(...items(rest.replace(/^\[|\]$/g, "")));
    else if (rest) out.push(...items(rest));
    else while (/^\s*-\s+/.test(lines[i + 1] ?? "")) out.push(unquote(lines[++i].replace(/^\s*-\s+/, "")));
  }
  return out.filter(Boolean);
}

// files: paths relative to the root. aliases: lowercase alias to path.
// Targets resolve as in Obsidian: next to the shown file, then by vault path,
// then the shortest path with that name, then a note's alias.
function wikilinks(text, file, files, aliases = new Map()) {
  if (!text.includes("[[")) return text;
  const absolute = isAbsolute(file);
  const dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "";
  const exact = new Map(), byName = new Map();
  for (const f of files) {
    const lower = f.toLowerCase(), base = lower.slice(lower.lastIndexOf("/") + 1);
    exact.set(lower, f);
    if (!byName.has(base) || byName.get(base).length > f.length) byName.set(base, f);
  }
  const find = name => {
    const lower = name.toLowerCase();
    const here = exact.get(normalize(`${dir}/${name}`).toLowerCase());
    if (here) return here;
    if (!lower.includes("/")) return byName.get(lower);
    const fromRoot = exact.get(normalize(name).toLowerCase());
    if (fromRoot) return fromRoot;
    let best;
    for (const [l, f] of exact) if (l.endsWith("/" + lower) && (!best || f.length < best.length)) best = f;
    return best;
  };
  const resolve = page => {
    const withMd = /\.md$/i.test(page) ? page : `${page}.md`;
    if (absolute) return withMd; // A file outside the root: look next to it only.
    const found = find(page) ?? find(withMd) ?? aliases.get(page.toLowerCase());
    return found ? relative(dir, found) : relative(dir, normalize(`${dir}/${withMd}`));
  };
  const convert = (_m, _bang, inner) => {
    const bar = inner.indexOf("|");
    const target = (bar < 0 ? inner : inner.slice(0, bar)).replace(/\\$/, "").trim();
    const alias = bar < 0 ? "" : inner.slice(bar + 1).trim();
    const hash = target.indexOf("#");
    const page = hash < 0 ? target : target.slice(0, hash).trim();
    const heading = hash < 0 ? "" : target.slice(hash + 1).replace(/^\^/, "").trim();
    if (!page) return escLabel(alias || heading); // [[#Heading]]: this file.
    const href = encodePath(resolve(page)) + (heading ? "#" + encodeURIComponent(heading) : "");
    return `[${escLabel(alias || (heading ? `${page} > ${heading}` : page))}](${href})`;
  };
  let fence = null;
  return text.split("\n").map(line => {
    const m = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (fence) {
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length) fence = null;
      return line;
    }
    if (m) { fence = m[1]; return line; }
    // Odd parts are inline code spans.
    return line.split(/(`+[^`]*`+)/).map((part, i) => i % 2 ? part : part.replace(WIKI, convert)).join("");
  }).join("\n");
}

// image() loads only from the app home, so a clicked image is copied there first.
const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "ico", "tif", "tiff"]);
const CACHE = "cache/my-files"; // Not under mods/: a write there reloads the mod.
let previewSeq = 0;
// Windows has no sh; PowerShell does the copy there. Single quotes are doubled, as in directory().
const isWindows = () => window()?.platform === "windows";
const psq = s => "'" + s.replace(/['‘’‚‛]/g, "$&$&") + "'";
const powershell = script => exec("powershell", ["-NoProfile", "-NonInteractive", "-Command", script]);
function clearPreviews() {
  const dir = `${appHome()}/${CACHE}`;
  const r = isWindows()
    ? powershell(`Remove-Item -Path (Join-Path ${psq(dir)} 'preview-*') -Force -ErrorAction SilentlyContinue`)
    : exec("sh", ["-c", 'rm -f "$1"/preview-*', "clear", dir]);
  r.catch(() => {});
}
function copyPreview(src, name) {
  const dir = `${appHome()}/${CACHE}`;
  if (!isWindows()) return exec("sh", ["-c", 'mkdir -p "$1" && rm -f "$1"/preview-* && cp "$2" "$1/$3"', "copy", dir, src, name]);
  return powershell(`$ErrorActionPreference = 'Stop'; $d = ${psq(dir)}; New-Item -ItemType Directory -Force -Path $d | Out-Null; ` +
    `Remove-Item -Path (Join-Path $d 'preview-*') -Force -ErrorAction SilentlyContinue; ` +
    `Copy-Item -LiteralPath ${psq(src)} -Destination (Join-Path $d ${psq(name)})`);
}

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}
const key = () => JSON.stringify(location());
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const PER_FOLDER = 500, TOTAL = 5000;

async function directory(path, on) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows") return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

export default class Files extends View {
  init(_props, cx) {
    clearPreviews();
    this.saved = new Map();
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {};
    this.refresh(cx);
    cx.timer.every(500, cx => this.refreshIfDue(cx));
  }

  refreshIfDue(cx) {
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  current(context) {
    return this.context === context && key() === context.key;
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await directory(path ? `${root}/${path}` : root, on);
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx) {
    const { cwd, on } = location(), next = key();
    const visiting = next !== this.context?.key;
    if (visiting) {
      if (this.context) {
        this.saved.set(this.context.key, { folders: this.folders, file: this.file });
        this.context.watch?.pending?.cancel();
      }
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on, dirtyAt: 0 }; this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.pending = new Set(); this.marks = {}; this.history = []; this.show(null); this.error = null; this.limited = false;
      this.loading = false;
      if (saved?.file) this.show(saved.file, cx);
    }
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading) return;
    if (context.catchUp && !context.dirtyAt) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: visiting || context.catchUp,
      allowInactive: visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        this.watch(cwd, context, cx);
        const dirtyAtListing = context.dirtyAt;
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context);
        }
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        if (!this.current(context)) return;
        const marks = {};
        let covered = dirtyAtListing;
        if (top?.code === 0) {
          const root = top.stdout.trim();
          const scan = await repoStatus(root, on, request, cx, () => this.context === context);
          if (!scan || !this.current(context)) return;
          const { status, started, pollAt, watchAt } = scan;
          context.lastStatus = started;
          context.pollAt = pollAt;
          context.watchAt = watchAt;
          covered = Math.min(dirtyAtListing, started);
          if (request.urgent && request.after > started) context.catchUp = true;
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            marks[`${root}/${entry.slice(3)}`] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
          }
        } else {
          context.watchAt = Date.now();
        }
        if (!this.current(context)) return;
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        this.marks = marks; this.error = null;
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  show(path, cx) {
    const hadImage = Boolean(this.imageAsset);
    this.linkFrom = null;
    this.code?.release(); this.code = null; this.file = path; this.fileError = null; this.imageAsset = null; this.markdown = null;
    if (hadImage && !path) clearPreviews();
    if (!path || !cx) return;
    const context = this.context, root = this.root, on = this.on;
    const ext = path.includes(".") ? path.split(".").pop().toLowerCase() : "";
    if (IMAGE_EXT.has(ext)) { this.showImage(path, ext, context, root, on, cx); return; }
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(full(root, path), { on });
        if (this.file !== path || !this.current(context)) return;
        if (text === null) { this.fileError = "This file is no longer available"; return; }
        if (text.includes("\0")) { this.fileError = "Binary file · no text preview"; return; }
        const t = theme(), ext = path.includes(".") ? path.split(".").pop() : "txt";
        const shown = text.length > 400000 ? text.slice(0, 400000) + "\n… (file truncated)" : text;
        if (MD_EXT.has(ext.toLowerCase())) {
          const index = shown.includes("[[") ? await this.fileIndex(context) : null;
          if (this.file !== path || !this.current(context)) return;
          this.markdown = wikilinks(shown, path, index?.files ?? [], index?.aliases);
        }
        this.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: true, soft_wrap: wrapOn(),
          value: text.length > 400000 ? text.slice(0, 400000) + "\n… (file truncated)" : text,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
      } catch { if (this.file === path && this.current(context)) this.fileError = "Cannot preview this file (binary, too large, or unreadable)"; }
      finally { cx.notify(); }
    });
  }

  // Files under the root, for wikilinks: Git's list (tracked and untracked, not
  // ignored), else the folders loaded so far. Aliases come from the frontmatter
  // of notes that Git finds with an alias key (Git repos only).
  // Kept for 30 s per folder.
  async fileIndex(context) {
    const now = Date.now(), cached = this.index;
    if (cached?.key === context.key && now - cached.at < 30000) return cached;
    const { cwd, on } = context;
    let files = [];
    const aliases = new Map();
    try {
      const r = await exec("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd, on });
      if (r.code === 0) files = [...new Set(r.stdout.split("\0").filter(Boolean))].slice(0, 50000);
    } catch {}
    if (files.length) {
      try {
        const r = await exec("git", ["grep", "--untracked", "-l", "-z", "-i", "-E", "^alias(es)?[[:space:]]*:", "--", "*.md", "*.markdown"], { cwd, on });
        const notes = r.code === 0 ? r.stdout.split("\0").filter(Boolean).slice(0, 1000) : [];
        for (let i = 0; i < notes.length; i += 16) {
          const batch = notes.slice(i, i + 16);
          const texts = await Promise.all(batch.map(p => readTextFile(full(cwd, p), { on }).catch(() => null)));
          batch.forEach((p, j) => {
            for (const a of texts[j] ? frontmatterAliases(texts[j]) : []) {
              const k = a.toLowerCase();
              if (!aliases.has(k) || aliases.get(k).length > p.length) aliases.set(k, p);
            }
          });
        }
      } catch {}
    } else {
      for (const [dir, entries] of this.entries) for (const e of entries) if (!e.dir) files.push(dir ? `${dir}/${e.name}` : e.name);
    }
    this.index = { key: context.key, at: now, files, aliases };
    return this.index;
  }

  openLink(url, cx) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(url) && !/^file:/i.test(url)) {
      const platform = window()?.platform;
      const [cmd, args] = platform === "windows" ? ["cmd", ["/c", "start", "", url]] : platform === "linux" ? ["xdg-open", [url]] : ["open", [url]];
      exec(cmd, args).catch(() => {});
      return;
    }
    let target = url.replace(/^file:\/\//i, "").replace(/[?#].*$/, "");
    try { target = decodeURIComponent(target); } catch {}
    target = slash(target).replace(/^\/([a-z]:\/)/i, "$1"); // file:///C:/x gives /C:/x.
    if (!target) return; // In-page anchor.
    const root = this.root;
    let abs;
    if (isAbsolute(target)) {
      abs = joinAbsolute(target, "");
    } else {
      const base = slash(full(root, this.file));
      abs = joinAbsolute(base.slice(0, base.lastIndexOf("/")), target);
    }
    const path = underRoot(root, abs);
    (this.history ??= []).push(this.file);
    this.show(path, cx);
    this.linkFrom = url;
    cx.notify();
  }

  showImage(path, ext, context, root, on, cx) {
    if (on) { this.fileError = "Image preview works for files on this computer only"; cx.notify(); return; }
    cx.spawn(async cx => {
      try {
        const name = `preview-${++previewSeq}.${ext}`;
        const r = await copyPreview(full(root, path), name);
        if (this.file !== path || !this.current(context)) return;
        if (r.code !== 0) { this.fileError = r.stderr.trim() || "Cannot read this image"; return; }
        this.imageAsset = `${CACHE}/${name}`;
      } catch (e) { if (this.file === path && this.current(context)) this.fileError = "Cannot preview this image"; }
      finally { cx.notify(); }
    });
  }

  rows(prefix, depth, out, t) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path), mark = this.marks[`${this.root}/${path}`];
      out.push(h_flex().id(`file-${path}`).h(28).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(7).cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => entry.dir ? this.toggle(path, cx) : this.show(path, cx))
        .child(entry.dir ? svg(`mods/my-files/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .child(svg(`mods/my-files/${entry.dir ? "folder" : "file"}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().child(entry.name))
        .when(Boolean(mark), el => el.child(div().text_size(11).text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(mark))));
      if (entry.dir && open) this.rows(path, depth + 1, out, t);
    }
    return out;
  }

  render(cx) {
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    const t = theme();
    const font = this.code ? settings() : null;
    return v_flex().id("files").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .when(Boolean(this.file), el => el.child(div().id("files-back").w(20).cursor_pointer().text_color(t.muted).on_click((_e, cx) => { const prev = this.history?.pop(); prev ? this.show(prev, cx) : this.show(null); cx.notify(); }).child("←")))
        .child(div().font_semibold().child("Files"))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(12).text_color(t.dim).child(this.file ?? this.root?.split(/[\\/]/).pop() ?? ""))
        .when(this.markdown !== null && Boolean(this.code), el => el.child(div().id("files-md").flex_none().px(6).py(2).rounded(5).cursor_pointer().text_size(11)
          .border_1().border_color(mdOn() ? t.accent : t.border).text_color(mdOn() ? t.accent : t.muted).hover(s => s.bg(t.hover))
          .on_click((_e, cx) => { setShared(MD_KEY, !mdOn()); cx.notify(); })
          .child("Rendered")))
      .when(Boolean(this.code) && !(this.markdown !== null && mdOn()), el => el.child(div().id("files-wrap").flex_none().px(6).py(2).rounded(5).cursor_pointer().text_size(11)
          .border_1().border_color(wrapOn() ? t.accent : t.border).text_color(wrapOn() ? t.accent : t.muted).hover(s => s.bg(t.hover))
          .on_click((_e, cx) => { const next = !wrapOn(); setShared(WRAP_KEY, next); this.code?.set_soft_wrap(next); cx.notify(); })
          .child("Wrap"))))
      .when(!this.file, el => el.child(v_flex().id("files-tree").flex_1().min_h(0).overflow_y_scrollbar().p(6).children(this.rows("", 0, [], t))
        .when(Boolean(this.error) || !this.entries.get("")?.length, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Loading files…" : this.root ? "No files" : "No folder"))))
        .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total")))))
      .when(Boolean(this.file) && Boolean(this.imageAsset), el => el.child(div().id("files-image").flex_1().min_h(0).min_w(0).p(12).overflow_hidden()
        .child(image(this.imageAsset).size_full())))
      .when(Boolean(this.file) && this.markdown !== null && mdOn(), el => el.child(div().id("files-md-view").flex_1().min_h(0).min_w(0).px(16).py(12).overflow_hidden()
        .child(TextView.markdown(`md-${this.file}`, this.markdown).selectable(true).scrollable(true).size_full()
          .on_link_click((url, cx) => this.openLink(url, cx)))))
      .when(Boolean(this.file) && !this.imageAsset && !(this.markdown !== null && mdOn()), el => el.child(this.code
        ? Editor.new(this.code).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0)
        : div().p(12).text_color(t.dim).child(this.fileError ? this.fileError + (this.linkFrom ? ` (link: ${this.linkFrom})` : "") : "Loading file…")));
  }
}
