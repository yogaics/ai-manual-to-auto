// GroceryGist frontend. Upload -> S3 -> auto-parse (Bedrock vision) -> poll -> render.
const $ = (s) => document.querySelector(s);
let cfg = { maxUploadMb: 8 };
let currentMonth = "";

async function api(path, opts = {}) {
  const res = await fetch(path, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}
function money(n, cur) {
  const v = Number(n || 0);
  return (cur ? cur + " " : "") + v.toLocaleString("id-ID");
}
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

async function init() {
  cfg = await (await fetch("/api/config")).json();
  $("#file").onchange = onFile;
  $("#month").onchange = (e) => { currentMonth = e.target.value; load(); };
  $("#summary").onclick = doSummary;
  $("#askform").onsubmit = doAsk;
  const drop = $("#drop");
  ["dragover", "dragenter"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("hot"); }));
  ["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove("hot")));
  drop.addEventListener("drop", (e) => { e.preventDefault(); if (e.dataTransfer.files[0]) upload(e.dataTransfer.files[0]); });
  loadWeekly();
  load();
}

// ---------- upload ----------
function onFile(e) { if (e.target.files[0]) upload(e.target.files[0]); e.target.value = ""; }

async function upload(file) {
  if (!file.type.startsWith("image/")) return setUp("Please pick an image.");
  if (file.size > cfg.maxUploadMb * 1024 * 1024) return setUp(`Max ${cfg.maxUploadMb} MB.`);
  setUp("Uploading…");
  try {
    const { id, url, fields } = await api("/api/upload-url", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ contentType: file.type }),
    });
    const form = new FormData();
    Object.entries(fields).forEach(([k, v]) => form.append(k, v));
    form.append("file", file);
    const up = await fetch(url, { method: "POST", body: form });
    if (!up.ok) throw new Error("Upload to S3 failed");
    setUp("🤖 Reading your receipt…");
    await pollParsed(id);
  } catch (e) { setUp(e.message); }
}

async function pollParsed(id) {
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const { receipts } = await api("/api/receipts");
    const r = receipts.find((x) => x.id === id);
    if (r && r.status !== "pending") {
      setUp(r.status === "error" ? "Couldn't read that one — try a clearer, straight-on photo." :
            r.status === "flagged" ? "Added ✓ (couldn't fully verify the total — worth a glance)" : "Added ✓");
      currentMonth = ""; $("#month").value = "";
      load();
      return;
    }
  }
  setUp("Still processing… refresh in a moment.");
}
function setUp(t) { $("#upstatus").textContent = t; }

// ---------- render ----------
async function load() {
  const data = await api("/api/receipts" + (currentMonth ? `?month=${currentMonth}` : ""));
  // month dropdown
  const sel = $("#month");
  if (sel.options.length <= 1 && data.months.length) {
    data.months.forEach((m) => { const o = document.createElement("option"); o.value = m; o.textContent = m; sel.appendChild(o); });
  }
  $("#scope").textContent = currentMonth ? ` · ${currentMonth}` : " · all time";
  $("#total").textContent = money(data.total, data.currency);

  // category breakdown
  const bd = $("#breakdown"); bd.innerHTML = "";
  const cats = Object.entries(data.byCategory).sort((a, b) => b[1] - a[1]);
  const max = cats.length ? cats[0][1] : 1;
  for (const [cat, amt] of cats) {
    const el = document.createElement("div"); el.className = "bar";
    el.innerHTML = `<span class="cat">${esc(cat)}</span><span class="track"><span class="fill" style="width:${Math.max(4, (amt / max) * 100)}%"></span></span><span class="amt">${money(amt, data.currency)}</span>`;
    bd.appendChild(el);
  }

  // list
  const list = $("#list"); list.innerHTML = "";
  $("#empty").style.display = data.receipts.length ? "none" : "block";
  for (const r of data.receipts) {
    const li = document.createElement("li"); li.className = "item";
    const badge = r.status === "parsed" ? "" : `<span class="badge ${r.status}">${r.status}</span>`;
    const lines = (r.items || []).map((i) => `<li class="tag">${esc(i.name)} · ${esc(i.category)} · ${money(i.price, "")}</li>`).join("");
    li.innerHTML = `
      <div class="top">
        <span class="store">${esc(r.store || (r.status === "pending" ? "Reading…" : "Receipt"))} ${badge}</span>
        <span class="tot">${r.total != null ? money(r.total, r.currency) : ""}</span>
      </div>
      <div class="date">${r.date || ""}</div>
      ${lines ? `<ul class="lines">${lines}</ul>` : ""}`;
    list.appendChild(li);
  }
}

// ---------- AI ----------
async function doSummary() {
  const btn = $("#summary"); btn.disabled = true;
  const out = $("#summaryout"); out.classList.remove("hidden"); out.textContent = "🤖 Thinking…";
  try {
    const { summary } = await api("/api/summary", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ month: currentMonth || undefined }),
    });
    out.textContent = summary;
  } catch (e) { out.textContent = e.message; } finally { btn.disabled = false; }
}

async function doAsk(e) {
  e.preventDefault();
  const q = $("#question").value.trim(); if (!q) return;
  const out = $("#answerout"); out.classList.remove("hidden"); out.textContent = "🤖 Thinking…";
  try {
    const { answer } = await api("/api/ask", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ question: q }),
    });
    out.textContent = answer;
  } catch (err) { out.textContent = err.message; }
}

async function loadWeekly() {
  try {
    const { weekly } = await api("/api/weekly");
    if (weekly) $("#weekly").textContent = "Last auto-summary: " + new Date(weekly.generatedAt).toLocaleDateString("id-ID");
  } catch {}
}

init();
