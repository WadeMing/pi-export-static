import { TIERS, tierOf, tierText, rangeText, fmt, calc, reach, suggest, chosenTier, planProduct } from "./core-v3.js";
import { Store, Unsafe } from "./store-v3.js";
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter((k) => k != null)); return n; };
const today = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const KEY = "pi-order-pending-v1", newNonce = () => "ord-" + crypto.randomUUID();
let store = null, busy = false, locked = false, customer = null, lines = [], result = null, nonce = newNonce(), specs = [];
const keep = (v) => { try { v ? sessionStorage.setItem(KEY, JSON.stringify({ nonce: v, stage: "pending" })) : sessionStorage.removeItem(KEY); } catch {} };
let pending = false;
try { const p = JSON.parse(sessionStorage.getItem(KEY) || "null"); if (p?.stage === "pending" && /^ord-[a-f0-9-]{36}$/.test(p.nonce)) { nonce = p.nonce; pending = locked = true; } } catch {}
const say = (id, msg = "", kind = "") => { $(id).textContent = msg; $(id).className = "status " + kind; };

function ask(title, body, yes = "确定", no = "返回修改") {
  return new Promise((done) => {
    const back = document.activeElement;
    $("askTitle").textContent = title; $("askText").textContent = body; $("askYes").textContent = yes; $("askNo").textContent = no; $("ask").hidden = false; $("askNo").focus();
    const end = (v) => { $("ask").hidden = true; removeEventListener("keydown", esc); back?.focus?.(); done(v); };
    const esc = (e) => e.key === "Escape" && end(false);
    addEventListener("keydown", esc); $("askYes").onclick = () => end(true); $("askNo").onclick = () => end(false);
  });
}
async function run(where, fn) {
  if (busy) return; busy = true; gate();
  try { await fn(); } catch (e) { if (e.refreshed) reprice(); say(where, e.message || String(e), "bad"); } finally { busy = false; gate(); }
}
function gate() {
  const off = !store || busy || locked;
  for (const n of $("order").querySelectorAll("input,select,textarea,button")) n.disabled = off;
  for (const n of $("product").querySelectorAll("input,select,textarea,button")) n.disabled = !store || busy;
  $("draft").disabled = $("submit").disabled = off || !customer || !result;
  $("next").disabled = $("recheck").disabled = !store || busy;
}

/* ---- order ---- */
const charges = () => ({ shipping: $("shipping").value, discount: $("discount").value, tax: $("tax").value });
function reprice() { for (const l of lines) { l.product = store.productList.find((p) => p.id === l.product.id) ?? l.product; l.prices = store.pricesFor(l.product.id, $("saleDate").value); if (l.tier && !(l.prices[l.tier]?.price > 0)) l.tier = ""; } draw(); }
// Price button plus a tap-to-choose list, one row per tier.
let menu = null;
const closeMenu = (focus) => { if (!menu) return; menu.list.hidden = true; menu.btn.setAttribute("aria-expanded", "false"); if (focus) menu.btn.focus(); menu = null; };
addEventListener("pointerdown", (e) => { if (menu && !menu.box.contains(e.target)) closeMenu(); });
function priceMenu(l) {
  const btn = el("button", { className: "price", type: "button", ariaLabel: l.product.sku + " 单价" }), list = el("ul", { role: "listbox", hidden: true }), box = el("div", { className: "combo" }, btn, list);
  btn.setAttribute("aria-haspopup", "listbox"); btn.setAttribute("aria-expanded", "false");
  btn.onclick = () => { if (menu?.btn === btn) return closeMenu(); closeMenu(); menu = { btn, list, box }; list.hidden = false; btn.setAttribute("aria-expanded", "true"); list.scrollIntoView({ block: "center" }); (list.querySelector("[aria-selected=true]") ?? list.firstElementChild)?.focus(); };
  box.onkeydown = (e) => {
    if (!menu) return; const li = [...list.querySelectorAll("li[tabindex]")], k = li.indexOf(document.activeElement);
    if (e.key === "Escape") { e.stopPropagation(); closeMenu(true); }
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); li[(k + (e.key === "ArrowDown" ? 1 : li.length - 1)) % li.length]?.focus(); }
    else if ((e.key === "Enter" || e.key === " ") && k >= 0) { e.preventDefault(); li[k].click(); }
  };
  return { btn, list, box };
}
function fillPrices(ui, l, reached) {
  const now = chosenTier(l, reached), best = suggest(l, reached), cur = now && l.prices[now];
  ui.btn.replaceChildren(el("b", { textContent: cur?.price ? fmt(cur.price) : "没有价格" }), el("span", { textContent: now ? now + "价" : "" }));
  ui.list.replaceChildren(...TIERS.filter((t) => l.prices[t.label]).map((t) => {
    const p = l.prices[t.label], li = el("li", { role: "option", ariaSelected: String(t.label === now), className: p.price ? "" : "none" },
      el("span", {}, t.label + "价", el("small", { textContent: (t.label === best ? "建议 · " : t.min > reached ? "未达数量 · " : "") + rangeText(t) })), el("b", { textContent: p.price ? fmt(p.price) : "价格冲突" }));
    if (p.price) { li.tabIndex = -1; li.onclick = () => { l.tier = t.label === suggest(l, reach(lines)) ? "" : t.label; closeMenu(true); update(); }; }
    return li;
  }));
}
function draw() {
  $("tools").hidden = !lines.length;
  $("lines").replaceChildren(...(lines.length ? lines.map((l) => {
    const qty = el("input", { inputMode: "numeric", value: l.qty, ariaLabel: l.product.sku + " 数量" }), price = priceMenu(l);
    qty.oninput = () => { l.qty = qty.value; update(); };
    const del = el("button", { className: "plain", textContent: "✕", ariaLabel: "移除 " + l.product.sku, onclick: () => { lines = lines.filter((x) => x !== l); draw(); } });
    const stock = el("small", { textContent: l.product.name + " · 可用库存 " + (l.product.stock === null ? "未录" : fmt(l.product.stock)) });
    l.ui = { price, amount: el("div", { className: "amount" }), note: el("p", { className: "note" }) };
    return el("div", { className: "line" }, el("div", { className: "name" }, el("div", {}, el("b", { textContent: l.product.sku }), stock), del), el("label", { textContent: "数量 SL" }, qty), el("div", { className: "field" }, "单价 Đơn giá", price.box), l.ui.amount, l.ui.note);
  }) : [el("div", { className: "empty", textContent: "还没选商品，点「＋ 选商品」" })]));
  update();
}
function update() {
  const r = reach(lines); result = null; let problem = "";
  try { result = calc(lines, charges()); } catch (e) { problem = e.message; }
  for (const l of lines) {
    fillPrices(l.ui.price, l, r);
    const t = chosenTier(l, r), p = t && l.prices[t]?.price, q = Number(l.qty);
    l.ui.amount.textContent = p && Number.isSafeInteger(q) && q > 0 ? fmt(p * q) : "—";
    const notes = [];
    if (t && tierOf(t).min > r) notes.push("未达 " + tierOf(t).min + " 台，保存前会再确认");
    if (l.product.stock !== null && q > l.product.stock) notes.push("超过可用库存");
    l.ui.note.textContent = notes.join("；");
  }
  const common = TIERS.filter((t) => lines.some((l) => l.prices[t.label]?.price > 0)), picked = new Set(lines.map((l) => l.tier));
  $("allTier").replaceChildren(new Option("按数量自动", ""), ...common.map((t) => new Option(t.label + "价", t.label)), ...(picked.size > 1 ? [new Option("各行不同", "*")] : []));
  $("allTier").value = picked.size > 1 ? "*" : [...picked][0] ?? "";
  $("total").textContent = result ? fmt(result.total) + " ₫" : "—";
  if (!locked) say("orderStatus", lines.length ? problem : "", "bad");
  gate();
}
$("allTier").onchange = () => { const v = $("allTier").value; if (v === "*") return; for (const l of lines) l.tier = v && l.prices[v]?.price > 0 ? v : ""; update(); };
for (const id of ["shipping", "discount", "tax"]) $(id).oninput = update;
$("saleDate").onchange = () => { if ($("saleDate").value) reprice(); };
$("reload").onclick = () => run("orderStatus", async () => { await store.refresh(); reprice(); say("orderStatus", "价格和库存已更新", "ok"); });

/* customer search */
let hits = [], at = 0;
function listCustomers() {
  const q = $("customer").value.trim().toLowerCase(), all = customer && q === customer.name.toLowerCase() ? "" : q;
  hits = store.customerList.filter((c) => !all || [c.name, c.code, c.phone].some((x) => x.toLowerCase().includes(all))).slice(0, 30); at = 0;
  $("customerList").replaceChildren(...(hits.length ? hits.map((c, i) => el("li", { role: "option", ariaSelected: String(i === at), onmousedown: (e) => { e.preventDefault(); choose(c); } }, c.name || c.code, el("small", { textContent: [c.code, c.type, c.phone].filter(Boolean).join(" · ") }))) : [el("li", { className: "none", textContent: "没有这个客户，请先到「客户」页登记" })]));
  open(true);
}
const open = (v) => { $("customerList").hidden = !v; $("customer").setAttribute("aria-expanded", v); };
function choose(c) { customer = c; $("customer").value = c.name || c.code; $("phone").value = c.phone; $("address").value = c.address; open(false); gate(); }
$("customer").onfocus = () => { $("customer").select(); listCustomers(); };
$("customer").oninput = () => { customer = null; listCustomers(); gate(); };
$("customer").onblur = () => { open(false); if (!customer) $("customer").value = ""; };
$("customer").onkeydown = (e) => {
  if (e.key === "Escape") return open(false);
  if (e.key === "Enter" && hits[at] && !e.isComposing) { e.preventDefault(); return choose(hits[at]); }
  if (!["ArrowDown", "ArrowUp"].includes(e.key) || !hits.length) return;
  e.preventDefault(); at = (at + (e.key === "ArrowDown" ? 1 : hits.length - 1)) % hits.length;
  [...$("customerList").children].forEach((n, i) => { n.ariaSelected = String(i === at); if (i === at) n.scrollIntoView({ block: "nearest" }); });
};

/* spec picker */
let cart = new Map(), cat = "";
function drawOptions() {
  const q = $("find").value.trim().toLowerCase(), cats = [...new Set(store.productList.map((p) => p.category))];
  $("chips").replaceChildren(...["", ...cats].map((c) => el("button", { textContent: c || "全部", ariaPressed: String(c === cat), onclick: () => { cat = c; drawOptions(); } })));
  const show = store.productList.filter((p) => (!cat || p.category === cat) && (!q || (p.sku + " " + p.name).toLowerCase().includes(q)));
  $("options").replaceChildren(...(show.length ? show.map((p) => {
    const box = el("input", { type: "checkbox", checked: cart.has(p.id) }), qty = el("input", { className: "q", inputMode: "numeric", placeholder: "数量", value: cart.get(p.id) ?? "", ariaLabel: p.sku + " 数量" });
    const row = el("label", { className: "opt" + (box.checked ? " on" : "") }, box, el("span", { className: "t" }, el("b", { textContent: p.sku }), el("small", { textContent: p.name + " · 库存 " + (p.stock === null ? "未录" : fmt(p.stock)) })), qty);
    const sync = () => { row.classList.toggle("on", box.checked); $("picked").textContent = "已选 " + cart.size; };
    box.onchange = () => { if (box.checked) { qty.value ||= "1"; cart.set(p.id, qty.value); } else { cart.delete(p.id); qty.value = ""; } sync(); };
    qty.oninput = () => { if (qty.value.trim()) { cart.set(p.id, qty.value.trim()); box.checked = true; } else { cart.delete(p.id); box.checked = false; } sync(); };
    return row;
  }) : [el("div", { className: "empty", textContent: "没有符合的商品" })]));
  $("picked").textContent = "已选 " + cart.size;
}
const closeSheet = () => { $("sheet").hidden = true; $("pick").focus(); };
$("pick").onclick = () => { cart = new Map(lines.map((l) => [l.product.id, String(l.qty)])); cat = ""; $("find").value = ""; $("sheet").hidden = false; drawOptions(); $("find").focus(); };
$("find").oninput = drawOptions; $("sheetClose").onclick = closeSheet;
$("sheet").onkeydown = (e) => { if (e.key === "Escape") closeSheet(); };
$("sheetOk").onclick = () => {
  const old = new Map(lines.map((l) => [l.product.id, l]));
  lines = [...cart].map(([id, qty]) => { const l = old.get(id); if (l) { l.qty = qty; return l; } return { product: store.productList.find((p) => p.id === id), qty, tier: "", prices: store.pricesFor(id, $("saleDate").value) }; });
  closeSheet(); draw();
};

async function save(status) {
  if (!customer || !result) return;
  const shown = result;
  if (shown.warnings.length && !(await ask("价格未达数量门槛", shown.warnings.join("\n") + "\n\n仍要用这个价格保存吗？订单会显示「核对价格」提醒。", "仍要保存"))) return;
  await run("orderStatus", async () => {
    locked = true; keep(nonce); gate(); say("orderStatus", "正在保存，请不要关闭…");
    try {
      const r = await store.saveOrder({ customer, lines, date: $("saleDate").value, address: $("address").value.trim(), phone: $("phone").value.trim(), note: $("note").value.trim(), payDate: $("payDate").value, shipDate: $("shipDate").value, charges: charges() }, nonce, shown, status, (a, b) => say("orderStatus", `正在保存 ${a}/${b}…`));
      keep(null); say("orderStatus", `已保存 ${r.code || "订单"}（${status}），${r.lines} 行商品，应收 ${fmt(r.total)} ₫`, "ok"); finish(true);
    } catch (e) { if (e instanceof Unsafe) { pending = true; finish(false); } else { locked = false; keep(null); } throw e; }
  });
}
function finish(ok) { $("draft").hidden = $("submit").hidden = true; $("next").hidden = false; $("recheck").hidden = ok; }
$("draft").onclick = () => save("草稿"); $("submit").onclick = () => save("待审核");
$("next").onclick = async () => {
  if (pending && !(await ask("开新单前请先核对", "上一张单可能已经存进订单主表。确认核对过，再开新单，避免重复下单。", "已核对，开新单", "返回"))) return;
  keep(null); pending = locked = false; nonce = newNonce(); customer = null; lines = [];
  for (const id of ["customer", "phone", "address", "shipping", "discount", "tax", "note", "payDate", "shipDate"]) $(id).value = "";
  $("saleDate").value = today(); $("draft").hidden = $("submit").hidden = false; $("next").hidden = $("recheck").hidden = true; draw(); $("customer").focus();
};
$("recheck").onclick = () => run("orderStatus", async () => { const id = await store.created(nonce); say("orderStatus", id ? "上次的订单已建立，请到订单主表核对商品是否完整。" : "没有找到上次的订单，可以开新单重做。", id ? "bad" : "ok"); });

/* ---- new product ---- */
const blank = () => ({ sku: "", stock: "", safe: "", prices: {} });
function drawSpecs() {
  $("specs").replaceChildren(...specs.map((s, i) => {
    const bind = (label, get, set, ph = "") => { const n = el("input", { value: get(), placeholder: ph, autocomplete: "off" }); if (label !== "型号") n.inputMode = "numeric"; n.oninput = () => set(n.value); return el("label", { textContent: label }, n); };
    return el("div", { className: "spec" },
      el("div", { className: "row" }, el("b", { textContent: "规格 " + (i + 1) }), el("span", {}, el("button", { className: "plain", textContent: "复制", onclick: () => { specs.splice(i + 1, 0, { ...s, sku: "", stock: "", prices: { ...s.prices } }); drawSpecs(); } }), specs.length > 1 ? el("button", { className: "plain", textContent: "删除", onclick: () => { specs.splice(i, 1); drawSpecs(); } }) : null)),
      el("div", { className: "grid" }, bind("型号", () => s.sku, (v) => (s.sku = v), "例：M310"), bind("期初库存", () => s.stock, (v) => (s.stock = v), "可不填"), bind("安全库存", () => s.safe, (v) => (s.safe = v), "可不填")),
      el("div", { className: "prices" }, ...TIERS.map((t) => bind(tierText(t), () => s.prices[t.label] ?? "", (v) => (s.prices[t.label] = v), "VND"))));
  }));
  gate();
}
$("addSpec").onclick = () => { specs.push(blank()); drawSpecs(); $("specs").lastChild.querySelector("input").focus(); };
let category = "";
const setCategory = (v) => { category = v; for (const b of $("pCategory").children) b.ariaPressed = String(b.dataset.v === v); };
for (const b of $("pCategory").children) b.onclick = () => setCategory(b.dataset.v);
const resetProduct = () => { specs = [blank()]; $("pName").value = ""; setCategory(""); $("pUnit").value = "台"; $("pDate").value = today(); drawSpecs(); };
$("clearProduct").onclick = async () => { if (await ask("清空新商品？", "已填的内容会清掉。", "清空", "返回")) { resetProduct(); say("productStatus"); } };
$("saveProduct").onclick = () => run("productStatus", async () => {
  await store.refresh();
  const date = $("pDate").value, plan = planProduct({ name: $("pName").value, category, unit: $("pUnit").value, date, specs }, store.allSkus);
  say("productStatus", "正在保存，请不要关闭…");
  const r = await store.saveProducts(plan, date, (a, b) => say("productStatus", `正在保存 ${a}/${b}…`));
  resetProduct(); await store.refresh(); if (lines.length && !locked) reprice();
  say("productStatus", `已新建 ${r.made.join("、")}。价格审核后就能在开单里选。`, "ok");
});

/* ---- tabs and start ---- */
const tab = (p) => { $("order").hidden = p; $("product").hidden = !p; $("tabOrder").ariaSelected = String(!p); $("tabProduct").ariaSelected = String(p); scrollTo(0, 0); };
$("tabOrder").onclick = () => tab(false); $("tabProduct").onclick = () => tab(true);
const inFeishu = () => window.parent !== window && [document.referrer, ...Array.from(location.ancestorOrigins || [])].some((t) => { try { const u = new URL(t); return u.protocol === "https:" && /(^|\.)(feishu\.cn|larksuite\.com|larkoffice\.com)$/.test(u.hostname); } catch { return false; } });
async function start() {
  if (!inFeishu()) { $("mode").textContent = "请在飞书多维表格的侧边栏打开。独立页面不会读取或保存任何订单。"; $("mode").className = "bad"; return; }
  try {
    const { i } = await import("./sdk-8aVNvV_4.js"), s = new Store(i.bitable);
    await s.init(); store = s; $("mode").hidden = true;
    if (pending) { finish(false); say("orderStatus", "上一张单没有确认存好，请先点「核对上次」。", "bad"); }
  } catch (e) { $("mode").textContent = "连接失败：" + (e.message || e); $("mode").className = "bad"; }
  draw(); drawSpecs();
}
$("saleDate").value = $("pDate").value = today(); specs = [blank()]; gate(); start();
