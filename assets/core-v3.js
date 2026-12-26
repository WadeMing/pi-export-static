// Pure rules: tiers, price lookup, totals. No Feishu calls here.
export const TIERS = Object.freeze([
  { label: "零售", vi: "Lẻ", min: 1, max: 4 },
  { label: "5台", vi: "5 cái", min: 5, max: 49 },
  { label: "50台", vi: "50 cái", min: 50, max: 99 },
  { label: "100台", vi: "100 cái", min: 100, max: 199 },
  { label: "200台", vi: "200 cái", min: 200, max: 200 },
  { label: "201–299台", vi: "201–299 cái", min: 201, max: 299 },
  { label: "300台", vi: "300+ cái", min: 300, max: null },
]);
export const tierOf = (l) => TIERS.find((t) => t.label === l);
export const rangeText = (t) => (t.max === null ? t.min + "+" : t.min === t.max ? String(t.min) : t.min + "–" + t.max);
export const tierText = (t) => (t.max === null || t.label.startsWith(rangeText(t)) ? t.label.replace("300台", "300台以上") : `${t.label}（${rangeText(t)}）`);
export const fmt = (n) => new Intl.NumberFormat("en-US").format(n);

export function text(v) {
  if (v == null) return "";
  if (Array.isArray(v)) return v.map(text).join("");
  if (typeof v === "object") return v.text ?? v.name ?? (v.value !== undefined ? text(v.value) : "");
  return String(v);
}
export function num(v) {
  const x = Array.isArray(v) || (v && typeof v === "object") ? text(v) : v;
  if (x === null || x === undefined || x === "") return null;
  const n = Number(String(x).replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}
export const linkIds = (v) => v?.recordIds ?? v?.record_ids ?? (Array.isArray(v) ? v.flatMap(linkIds) : []);

export function money(v, name, allowZero = true) {
  const s = String(v ?? "").replace(/[,\s]/g, "");
  if (s === "") throw Error(name + "不能为空");
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n < 0 || (!allowZero && n === 0)) throw Error(name + "必须为" + (allowZero ? "非负" : "正") + "整数");
  return n;
}

// Newest approved, effective price per tier. Two different prices on one date = conflict, unusable.
export function pickPrices(rows, date) {
  const out = {};
  for (const r of rows) {
    if (!tierOf(r.tier) || r.status !== "已审核" || !r.date || r.date > date) continue;
    if (!Number.isSafeInteger(r.price) || r.price <= 0) continue;
    const cur = out[r.tier];
    if (!cur || r.date > cur.date) out[r.tier] = { price: r.price, date: r.date, id: r.id };
    else if (r.date === cur.date && r.price !== cur.price) out[r.tier] = { price: null, date: r.date, conflict: true };
  }
  return out;
}

const qtyOf = (l) => { const n = num(l.qty); return Number.isSafeInteger(n) && n > 0 ? n : 0; };
// Largest quantity of a single controller model. Accessories never count.
export const reach = (lines) => Math.max(1, ...lines.filter((l) => l.product.isController).map(qtyOf));

// Tier the quantity qualifies for, stepping down when that tier has no price.
export function suggest(line, reached) {
  const ok = TIERS.filter((t) => t.min <= reached && line.prices?.[t.label]?.price > 0);
  return ok.at(-1)?.label ?? null;
}
export const chosenTier = (line, reached) => line.tier || suggest(line, reached);

export function calc(lines, charges) {
  if (!lines.length) throw Error("请先选商品 / Chưa chọn hàng");
  const reached = reach(lines), seen = new Set(), warnings = [];
  const out = lines.map((l) => {
    const who = l.product.sku;
    if (seen.has(l.product.id)) throw Error(who + " 重复，请合并在一行");
    seen.add(l.product.id);
    const quantity = money(l.qty, who + " 数量", false);
    const tier = chosenTier(l, reached), p = tier && l.prices?.[tier];
    if (!p || !(p.price > 0)) throw Error(who + (p?.conflict ? " 同日有两个不同价格，请先核对价目" : " 没有可用的已审核价格"));
    const amount = quantity * p.price;
    if (!Number.isSafeInteger(amount)) throw Error(who + " 金额超出范围");
    const t = tierOf(tier);
    if (t.min > reached) warnings.push(`${who}：选了「${tier}」价，但单一控制器型号只有 ${reached} 台`);
    return { product: l.product, quantity, tier, price: p.price, amount, priceRecord: p.id };
  });
  const subtotal = out.reduce((a, b) => a + b.amount, 0);
  const shipping = money(charges.shipping || 0, "运费"), discount = money(charges.discount || 0, "折扣"), tax = money(charges.tax || 0, "税额");
  const total = subtotal + shipping + tax - discount;
  if (!Number.isSafeInteger(total) || total < 0) throw Error("应收金额不能小于 0，请核对折扣");
  return { reached, lines: out, subtotal, shipping, discount, tax, total, warnings };
}

export const same = (a, b) =>
  a.total === b.total && a.lines.length === b.lines.length &&
  a.lines.every((x, i) => { const y = b.lines[i]; return x.product.id === y.product.id && x.quantity === y.quantity && x.price === y.price && x.tier === y.tier; });

// New product form -> records to add. Throws on the first problem.
export function planProduct(form, existingSkus) {
  const name = form.name.trim(), unit = form.unit.trim();
  if (!name) throw Error("请填商品名称 / Nhập tên hàng");
  if (!form.category) throw Error("请选类别");
  if (!unit) throw Error("请填单位");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date)) throw Error("请选价格生效日期");
  const taken = new Set(existingSkus.map((s) => s.trim().toUpperCase())), specs = form.specs.filter((s) => s.sku.trim() || Object.values(s.prices).some(Boolean) || s.stock || s.safe);
  if (!specs.length) throw Error("至少填一个规格");
  return specs.map((s) => {
    const sku = s.sku.trim();
    if (!sku) throw Error("有规格没填型号");
    if (taken.has(sku.toUpperCase())) throw Error("型号 " + sku + " 已存在");
    taken.add(sku.toUpperCase());
    const prices = TIERS.filter((t) => String(s.prices[t.label] ?? "").trim() !== "").map((t) => ({ tier: t, price: money(s.prices[t.label], sku + "「" + t.label + "」价格", false) }));
    if (!prices.length) throw Error(sku + " 至少填一个价格");
    return { sku, name: specs.length > 1 && !name.toUpperCase().includes(sku.toUpperCase()) ? name + " " + sku : name, unit, category: form.category, stock: s.stock ? money(s.stock, sku + " 期初库存") : 0, safe: s.safe ? money(s.safe, sku + " 安全库存") : null, prices };
  });
}
