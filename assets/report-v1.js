// Profit report and cost entry. Reads orders with the viewer's own Feishu permissions;
// costs live only in 成本表, so a viewer who cannot open that table sees nothing here.
import { text, num, linkIds, fmt, money } from "./core-v3.js";
import { COUNTED, build, costBoard, pct, csv } from "./report-core-v1.js";
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter((k) => k != null)); return n; };
const dayFmt = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" });
const day = (v) => (typeof v === "number" ? dayFmt.format(new Date(v)) : "");
const stamp = (d) => Date.parse(d + "T00:00:00+08:00");
const today = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(stamp(d));
const say = (id, msg = "", kind = "") => { $(id).textContent = msg; $(id).className = "status " + kind; };
class NoAccess extends Error {}

/* ---- Feishu Base ---- */
class Table {
  constructor(id, table, name) { Object.assign(this, { id, table, name }); }
  async load() { this.meta = await this.table.getFieldMetaList(); return this; }
  m(n) { const m = this.meta.find((x) => x.name === n); if (!m) throw Error(this.name + "缺少字段：" + n); return m; }
  has(n) { return this.meta.some((x) => x.name === n); }
  async all() {
    const out = []; let pageToken;
    for (;;) {
      const r = await this.table.getRecordsByPage({ pageSize: 200, ...(pageToken === undefined ? {} : { pageToken }) });
      if (!Array.isArray(r?.records)) throw Error("读取" + this.name + "失败");
      for (const x of r.records) out.push({ id: x.recordId, get: (n) => (this.has(n) ? x.fields[this.m(n).id] : undefined) });
      if (!r.hasMore) return out;
      if (r.pageToken === undefined || r.pageToken === pageToken) throw Error("读取" + this.name + "不完整");
      pageToken = r.pageToken;
    }
  }
}
class Data {
  constructor(sdk) { this.sdk = sdk; }
  async init() {
    const list = await this.sdk.base.getTableMetaList();
    const open = async (n) => { const m = list.find((x) => x.name === n); return m ? new Table(m.id, await this.sdk.base.getTableById(m.id), n).load() : null; };
    try { this.costT = await open("成本表"); } catch { this.costT = null; }
    if (!this.costT) throw new NoAccess();
    for (const [k, n] of Object.entries({ orderT: "订单主表", detailT: "订单明细表", productT: "商品表", customerT: "客户表" })) {
      this[k] = await open(n);
      if (!this[k]) throw Error("当前多维表格缺少「" + n + "」或没有权限");
    }
    for (const n of ["SKU", "成本价VND", "生效日期"]) this.costT.m(n);
    if (this.costT.m("SKU").property?.tableId !== this.productT.id || this.detailT.m("关联产品").property?.tableId !== this.productT.id || this.detailT.m("关联订单").property?.tableId !== this.orderT.id) throw Error("表格关联设置不正确");
    await this.load();
  }
  async loadCosts() {
    let rows; try { rows = await this.costT.all(); } catch { throw new NoAccess(); }
    this.costs = rows.map((x) => ({ id: x.id, product: linkIds(x.get("SKU"))[0] ?? "", price: num(x.get("成本价VND")), date: day(x.get("生效日期")), created: typeof x.get("录入时间") === "number" ? x.get("录入时间") : 0, note: text(x.get("备注")) })).filter((c) => c.product && c.price !== null);
  }
  async load() {
    await this.loadCosts();
    const [o, d, p, c] = await Promise.all([this.orderT.all(), this.detailT.all(), this.productT.all(), this.customerT.all()]);
    this.orders = o.map((x) => ({ id: x.id, code: text(x.get("订单编号")), customer: linkIds(x.get("客户"))[0] ?? "", sales: text(x.get("经办人")) || text(x.get("创建人")), status: text(x.get("订单状态")), date: day(x.get("销售日期")) || day(x.get("创建时间")), discount: num(x.get("折扣")) ?? 0, debt: num(x.get("欠款VND")) ?? 0 }));
    this.lines = d.map((x) => ({ order: linkIds(x.get("关联订单"))[0] ?? "", product: linkIds(x.get("关联产品"))[0] ?? "", qty: num(x.get("数量")) ?? 0, price: num(x.get("单价快照VND")) ?? 0, gift: x.get("是否赠品") === true }));
    this.productList = p.map((x) => { const category = text(x.get("商品类别")); return { id: x.id, sku: text(x.get("SKU")) || text(x.get("型号")), name: text(x.get("商品名称")), on: x.get("是否启用") === true, isController: category === "控制器" }; }).filter((x) => x.sku)
      .sort((a, b) => b.on - a.on || b.isController - a.isController || a.sku.localeCompare(b.sku, "en", { numeric: true }));
    this.products = new Map(this.productList.map((x) => [x.id, x]));
    this.customers = new Map(c.map((x) => [x.id, text(x.get("客户名称")) || text(x.get("客户编号"))]));
  }
  async addCost(product, price, date) {
    const cell = async (n, v) => (await this.costT.table.getFieldByName(n)).createCell(v);
    const id = await this.costT.table.addRecordByCell([
      await cell("SKU", { type: "text", text: product.sku, recordIds: [product.id], tableId: this.productT.id, record_ids: [product.id], table_id: this.productT.id }),
      await cell("成本价VND", price), await cell("生效日期", stamp(date)),
    ]);
    if (typeof id !== "string" || !id.startsWith("rec")) throw Error("飞书未确认写入成本表");
  }
}

/* ---- shared state ---- */
let data = null, busy = false, view = "month", period = "month", scope = "approved", result = null, span = { from: "", to: "9999-12-31" };
function ask(title, body, yes = "确定", no = "返回修改") {
  return new Promise((done) => {
    const back = document.activeElement;
    $("askTitle").textContent = title; $("askText").textContent = body; $("askYes").textContent = yes; $("askNo").textContent = no; $("ask").hidden = false; $("askNo").focus();
    const end = (v) => { $("ask").hidden = true; removeEventListener("keydown", esc); back?.focus?.(); done(v); };
    const esc = (e) => e.key === "Escape" && end(false);
    addEventListener("keydown", esc); $("askYes").onclick = () => end(true); $("askNo").onclick = () => end(false);
  });
}
function gate() { for (const n of document.querySelectorAll("main input,main select,main button")) n.disabled = !data || busy; }
async function run(where, fn) {
  if (busy) return; busy = true; gate();
  try { await fn(); } catch (e) { if (e instanceof NoAccess) locked(); else say(where, e.message || String(e), "bad"); } finally { busy = false; gate(); }
}
function locked() {
  data = null; $("report").hidden = $("cost").hidden = true; $("mode").hidden = false; $("mode").className = "bad";
  $("mode").textContent = "你没有查看成本和利润的权限。需要的话，请联系管理员把你加入「管理层｜可看成本」角色。";
}

/* ---- report ---- */
const shift = (d, months) => { const [y, m] = d.split("-").map(Number), t = y * 12 + (m - 1) + months; return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`; };
const monthEnd = (ym) => { const [y, m] = ym.split("-").map(Number); return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`; };
function range() {
  const t = today(), ym = t.slice(0, 7), p = period;
  $("customBox").hidden = p !== "custom";
  if (p === "month") return { from: ym + "-01", to: monthEnd(ym) };
  if (p === "last") return { from: shift(t, -1) + "-01", to: monthEnd(shift(t, -1)) };
  if (p === "three") return { from: shift(t, -2) + "-01", to: monthEnd(ym) };
  if (p === "year") return { from: t.slice(0, 4) + "-01-01", to: t.slice(0, 4) + "-12-31" };
  if (p === "all") return { from: "", to: "9999-12-31" };
  const from = $("from").value, to = $("to").value;
  if (!isDay(from) || !isDay(to)) throw Error("请选好开始和结束日期");
  if (from > to) throw Error("开始日期不能晚于结束日期");
  return { from, to };
}
const signed = (id, n) => { $(id).textContent = fmt(n); $(id).className = n < 0 ? "neg" : ""; };
const VIEW = {
  month: { title: "按月", name: (g) => (/^\d{4}-\d{2}$/.test(g.key) ? `${g.key.slice(0, 4)} 年 ${Number(g.key.slice(5))} 月` : g.name), meta: (g) => `订单 ${g.orders} 张 · ${fmt(g.qty)} 件` },
  product: { title: "按商品", name: (g) => g.name, small: (g) => data.products.get(g.key)?.name ?? "", meta: (g) => `卖出 ${fmt(g.qty)} 件 · ${g.orders} 张订单` },
  customer: { title: "按客户", name: (g) => g.name, meta: (g) => `订单 ${g.orders} 张` + (g.debt > 0 ? ` · 欠款 ${fmt(g.debt)}` : "") },
  sales: { title: "按业务员", name: (g) => g.name, meta: (g) => `订单 ${g.orders} 张` },
};
function row(g, v, top, sum = false) {
  const rate = pct(g.profit, g.costed), part = g.missing > 0 && g.costed > 0, none = g.missing > 0 && g.costed === 0;
  const profit = el("span", { className: g.profit < 0 ? "neg" : "" }, none ? "毛利 —" : `毛利 ${fmt(g.profit)} · ${rate}`);
  const meta = el("span", {}, sum ? `订单 ${g.orders} 张` : v.meta(g), g.missing > 0 ? el("span", { className: "tag", textContent: none ? " · 缺成本" : " · 部分缺成本" }) : null);
  const name = el("b", { textContent: sum ? "合计" : v.name(g) });
  if (!sum && v.small?.(g)) name.append(" ", el("span", { className: "off", textContent: v.small(g) }));
  const r = el("div", { className: "r" + (sum ? " tot" : "") }, el("div", { className: "top" }, name, el("span", { className: "n", textContent: fmt(g.revenue) })), el("div", { className: "sub" }, meta, profit));
  if (!sum) {
    const bar = el("i"), in_ = el("u"); bar.style.width = (top > 0 ? Math.max(0, Math.min(100, (g.revenue / top) * 100)) : 0) + "%";
    in_.style.width = (g.revenue > 0 && !part && !none ? Math.max(0, Math.min(100, (g.profit / g.revenue) * 100)) : 0) + "%"; bar.append(in_); r.append(el("div", { className: "track" }, bar));
  }
  return r;
}
const SCOPE = { approved: "只算已审核通过的订单（待收款、待发货、已发货、完成）", pending: "已审核通过的，加上待审核的订单", done: "只算已完成的订单" };
function press() {
  for (const b of $("views").children) b.setAttribute("aria-pressed", String(b.dataset.v === view));
  for (const b of $("period").children) b.setAttribute("aria-pressed", String(b.dataset.p === period));
  for (const b of $("scope").children) b.setAttribute("aria-pressed", String(b.dataset.s === scope));
}
function draw() {
  if (!data) return;
  say("reportStatus"); press();
  try { span = range(); } catch (e) { say("reportStatus", e.message, "bad"); return; }
  result = build(data, { ...span, statuses: COUNTED[scope] });
  const t = result.total;
  $("range").textContent = (span.from ? `${span.from} 至 ${span.to}` : "所有日期") + " · " + SCOPE[scope] + " · 按销售日期算，销售额已扣折扣，不含运费和税";
  signed("sRevenue", t.revenue); signed("sCost", t.cost); signed("sProfit", t.profit); $("sRate").textContent = pct(t.profit, t.costed);
  $("count").textContent = `共 ${t.orders} 张订单 · 商品 ${fmt(t.qty)} 件` + (t.debt > 0 ? ` · 欠款 ${fmt(t.debt)}` : "");
  $("warn").hidden = !result.noCost.length;
  if (result.noCost.length) $("warnText").textContent = `有 ${result.noCost.length} 个商品在卖出当天还没有成本：${result.noCost.map((m) => m.sku).join("、")}。它们的销售额 ${fmt(result.noCost.reduce((n, m) => n + m.revenue, 0))} 没有算进成本和毛利。`;
  press();
  const list = result[view], v = VIEW[view], top = Math.max(0, ...list.map((g) => g.revenue));
  $("rows").replaceChildren(...(list.length ? [...list.map((g) => row(g, v, top)), row(t, v, top, true)] : [el("p", { className: "empty", textContent: "这段期间没有符合的订单。" })]));
  $("export").disabled = !list.length || busy;
}
function exportCsv() {
  const list = result?.[view] ?? []; if (!list.length) return;
  const v = VIEW[view], debt = view === "customer", head = ["名称", "订单数", "商品件数", "销售额", "成本", "毛利", "毛利率", "未设成本的行数", ...(debt ? ["欠款"] : [])];
  const line = (g, name) => [name, g.orders, g.qty, g.revenue, g.cost, g.profit, pct(g.profit, g.costed), g.missing, ...(debt ? [g.debt] : [])];
  const blob = new Blob([csv([head, ...list.map((g) => line(g, v.name(g))), line(result.total, "合计")])], { type: "text/csv;charset=utf-8" });
  const a = el("a", { href: URL.createObjectURL(blob), download: `利润报表-${v.title}-${span.from ? span.from + "_" + span.to : "全部"}.csv` });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  say("reportStatus", "已导出「" + v.title + "」，可以用 Excel 打开。", "ok");
}

/* ---- cost ---- */
function drawCost() {
  if (!data) return;
  const q = $("costFind").value.trim().toLowerCase(), t = today();
  const board = costBoard(data.costs, data.productList, t).filter((p) => !q || (p.sku + " " + p.name).toLowerCase().includes(q));
  $("costList").replaceChildren(...(board.length ? board.map((p) => {
    const price = el("input", { inputMode: "numeric", placeholder: "新成本价", autocomplete: "off", ariaLabel: p.sku + " 新成本价" }), date = el("input", { type: "date", value: t, ariaLabel: p.sku + " 生效日期" });
    const save = el("button", { className: "blue", textContent: "保存" });
    save.onclick = () => run("costStatus", () => saveCost(p, price.value, date.value));
    price.onkeydown = (e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); save.click(); } };
    return el("div", { className: "c" },
      el("div", { className: "top" }, el("b", {}, p.sku, p.on ? null : el("span", { className: "off", textContent: " 已停用" })), el("span", { className: "n" + (p.now ? "" : " none"), textContent: p.now ? fmt(p.now.price) : "未设置成本" })),
      el("div", { className: "sub" }, el("span", { textContent: p.name }), el("span", { textContent: p.now ? (p.now.date ? `自 ${p.now.date} 起` : "一直适用") : "" })),
      p.next ? el("p", { className: "next", textContent: `${p.next.date} 起改为 ${fmt(p.next.price)}` }) : null,
      el("div", { className: "edit" }, price, date, save),
      p.history.length ? el("details", {}, el("summary", { textContent: `历史记录（${p.history.length}）` }), ...p.history.map((h) => el("p", {}, el("span", { textContent: h.date ? h.date + " 起" : "未填日期" }), el("span", { textContent: fmt(h.price) })))) : null);
  }) : [el("p", { className: "empty", textContent: "没有找到商品。" })]));
  gate();
}
async function saveCost(p, value, date) {
  say("costStatus");
  const price = money(value, p.sku + " 的成本价", false);
  if (!isDay(date)) throw Error("请选生效日期");
  const t = today(), same = data.costs.find((c) => c.product === p.id && c.date === date);
  const body = `${p.sku} 的成本价设为 ${fmt(price)} ₫，从 ${date} 起生效。` + (date < t ? "\n\n注意：生效日期早于今天，这一天之后已有订单的利润会跟着重算。" : "") + (same ? `\n\n这一天已经有一笔成本 ${fmt(same.price)}，保存后以新的这笔为准。` : "");
  if (!(await ask("确认保存成本", body, "保存"))) return;
  try { await data.addCost(p, price, date); } catch (e) { throw Error("保存没有确认成功。请先点「利润报表」页的「刷新数据」，看这笔成本有没有出现，再决定要不要重存。原因：" + (e.message || e)); }
  await data.loadCosts(); drawCost(); draw();
  say("costStatus", `已保存：${p.sku} 成本价 ${fmt(price)}，${date} 起生效。`, "ok");
}

/* ---- tabs and start ---- */
const tab = (c) => { if (!data) return; $("report").hidden = c; $("cost").hidden = !c; $("tabReport").ariaSelected = String(!c); $("tabCost").ariaSelected = String(c); scrollTo(0, 0); };
$("tabReport").onclick = () => tab(false); $("tabCost").onclick = () => tab(true); $("toCost").onclick = () => tab(true);
$("from").onchange = $("to").onchange = draw;
$("period").onclick = (e) => { const b = e.target.closest("button[data-p]"); if (b) { period = b.dataset.p; draw(); } };
$("scope").onclick = (e) => { const b = e.target.closest("button[data-s]"); if (b) { scope = b.dataset.s; draw(); } };
$("views").onclick = (e) => { const b = e.target.closest("button[data-v]"); if (b) { view = b.dataset.v; draw(); } };
$("export").onclick = exportCsv; $("costFind").oninput = drawCost;
$("reload").onclick = () => run("reportStatus", async () => { await data.load(); draw(); drawCost(); say("reportStatus", "已更新到最新数据。", "ok"); });
const inFeishu = () => window.parent !== window && [document.referrer, ...Array.from(location.ancestorOrigins || [])].some((t) => { try { const u = new URL(t); return u.protocol === "https:" && /(^|\.)(feishu\.cn|larksuite\.com|larkoffice\.com)$/.test(u.hostname); } catch { return false; } });
async function start() {
  if (!inFeishu()) { $("mode").textContent = "请在飞书多维表格的侧边栏打开。独立页面不会读取任何订单或成本。"; $("mode").className = "bad"; return; }
  try {
    const { i } = await import("./sdk-8aVNvV_4.js"), d = new Data(i.bitable);
    await d.init(); data = d; $("mode").hidden = true; $("report").hidden = false;
    $("from").value = today().slice(0, 8) + "01"; $("to").value = today();
    draw(); drawCost();
  } catch (e) { if (e instanceof NoAccess) locked(); else { $("mode").textContent = "连接失败：" + (e.message || e); $("mode").className = "bad"; } }
  gate();
}
gate(); start();
