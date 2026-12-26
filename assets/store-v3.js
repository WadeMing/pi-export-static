// All Feishu Base reads and writes.
import { text, num, linkIds, pickPrices, calc, same } from "./core-v3.js";
export class Unsafe extends Error {} // a record may already exist: never retry automatically
const dayFmt = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" });
const day = (v) => (typeof v === "number" ? dayFmt.format(new Date(v)) : "");
const stamp = (d) => Date.parse(d + "T00:00:00+08:00");
const isRec = (id) => typeof id === "string" && id.startsWith("rec");

class Table {
  constructor(id, table, name) { Object.assign(this, { id, table, name, f: new Map() }); }
  async load() { this.meta = await this.table.getFieldMetaList(); return this; }
  m(n) { const m = this.meta.find((x) => x.name === n); if (!m) throw Error(this.name + "缺少字段：" + n); return m; }
  has(n) { return this.meta.some((x) => x.name === n); }
  async field(n) { if (!this.f.has(n)) this.f.set(n, await this.table.getFieldByName(n)); return this.f.get(n); }
  opt(n, v) { const o = this.m(n).property?.options?.find((x) => x.name === v); if (!o) throw Error(n + "缺少选项：" + v); return { id: o.id, text: o.name }; }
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
  async cells(o) { return Promise.all(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== "").map(async ([n, v]) => (await this.field(n)).createCell(v))); }
  async add(cells) { const id = await this.table.addRecordByCell(cells); if (!isRec(id)) throw Error("飞书未确认写入" + this.name); return id; }
}
const link = (t, id, label = "") => ({ type: "text", text: label, recordIds: [id], tableId: t.id, record_ids: [id], table_id: t.id });

export class Store {
  constructor(sdk) { this.sdk = sdk; }
  async init() {
    const list = await this.sdk.base.getTableMetaList();
    await Promise.all(Object.entries({ customers: "客户表", products: "商品表", prices: "阶梯价表", orders: "订单主表", details: "订单明细表", stock: "库存流水表" }).map(async ([k, n]) => {
      const m = list.find((x) => x.name === n);
      if (!m) throw Error("当前多维表格缺少「" + n + "」或没有权限");
      this[k] = await new Table(m.id, await this.sdk.base.getTableById(m.id), n).load();
    }));
    if (this.prices.m("SKU").property?.tableId !== this.products.id || this.details.m("关联产品").property?.tableId !== this.products.id || this.details.m("关联订单").property?.tableId !== this.orders.id || this.orders.m("客户").property?.tableId !== this.customers.id) throw Error("表格关联设置不正确");
    await this.refresh();
  }
  async refresh() {
    const [c, p, r] = await Promise.all([this.customers.all(), this.products.all(), this.prices.all()]);
    this.customerList = c.map((x) => ({ id: x.id, name: text(x.get("客户名称")), code: text(x.get("客户编号")), phone: text(x.get("电话")), address: text(x.get("地址")), type: text(x.get("客户类型")) })).filter((x) => x.name || x.code);
    this.allSkus = p.map((x) => text(x.get("SKU"))).filter(Boolean);
    this.productList = p.filter((x) => x.get("是否启用") === true).map((x) => {
      const category = text(x.get("商品类别"));
      return { id: x.id, sku: text(x.get("SKU")), name: text(x.get("商品名称")), unit: text(x.get("单位")), category: category || "其他", isController: category === "控制器", stock: /未录/.test(text(x.get("库存提醒"))) ? null : num(x.get("可用库存")) };
    }).sort((a, b) => b.isController - a.isController || a.category.localeCompare(b.category) || a.sku.localeCompare(b.sku, "en", { numeric: true }));
    this.priceRows = r.map((x) => ({ id: x.id, products: linkIds(x.get("SKU")), tier: text(x.get("档位")), status: text(x.get("审核状态")), price: num(x.get("单价VND")), date: day(x.get("生效日期")) }));
  }
  pricesFor(id, date) { return pickPrices(this.priceRows.filter((r) => r.products.includes(id)), date); }

  async created(nonce) {
    const m = this.orders.m("提交标识");
    const r = await this.orders.table.getRecordIdListByPage({ pageSize: 2, filter: { conjunction: "and", conditions: [{ fieldId: m.id, fieldType: m.type, operator: "is", value: nonce }] } });
    if (!Array.isArray(r?.recordIds)) throw Error("无法核对提交标识");
    return r.recordIds[0] ?? null;
  }
  async saveOrder(order, nonce, shown, status, progress = () => {}) {
    if (!order.customer?.id) throw Error("请选择客户");
    if (!/^ord-[a-f0-9-]{36}$/.test(nonce)) throw Error("提交标识无效");
    if (await this.created(nonce)) throw new Unsafe("这张单已经保存过，为防重复不会再存一次。");
    await this.refresh();
    const lines = order.lines.map((l) => {
      const product = this.productList.find((p) => p.id === l.product.id);
      if (!product) throw Error(l.product.sku + " 已停用");
      return { ...l, product, prices: this.pricesFor(product.id, order.date) };
    });
    const now = calc(lines, order.charges);
    if (!same(now, shown)) { const e = Error("价格刚刚有更新，已重新计算，请核对后再保存。"); e.refreshed = true; throw e; }
    const head = await this.orders.cells({ 提交标识: nonce, 客户: link(this.customers, order.customer.id, order.customer.name), 订单状态: this.orders.opt("订单状态", status), 配送地址: order.address, 联系人电话: order.phone, 销售日期: stamp(order.date), 预计收款日期: order.payDate ? stamp(order.payDate) : null, 预计发货日期: order.shipDate ? stamp(order.shipDate) : null, 运费: now.shipping, 折扣: now.discount, 税额VND: now.tax, 备注: order.note });
    const body = await Promise.all(now.lines.map((l) => this.details.cells({ 关联产品: link(this.products, l.product.id, l.product.sku), 数量: l.quantity, 单价快照VND: l.price, 价格档位: this.details.opt("价格档位", l.tier), 是否赠品: false })));
    const linkField = await this.details.field("关联订单");
    let id, done = 0;
    try {
      id = await this.orders.add(head);
      for (const cells of body) { await this.details.add([...cells, await linkField.createCell(link(this.orders, id))]); progress(++done, body.length); }
    } catch (e) {
      if (!id) try { id = await this.created(nonce); } catch {}
      throw new Unsafe(`保存中断：${id ? "订单已建立" : "不确定订单是否已建立"}，已写入 ${done}/${body.length} 行商品。请不要重存，先到订单主表核对。原因：${e.message || e}`);
    }
    let code = ""; try { code = text(await (await this.orders.field("订单编号")).getValue(id)); } catch {}
    return { id, code, total: now.total, lines: done };
  }
  async saveProducts(plan, date, progress = () => {}) {
    let done = 0; const total = plan.reduce((n, s) => n + 1 + s.prices.length + (s.stock > 0 ? 1 : 0), 0), made = [];
    const tick = () => progress(++done, total);
    // Build every cell first so a bad value fails before anything is written.
    const jobs = await Promise.all(plan.map(async (s) => ({
      s,
      product: await this.products.cells({ SKU: s.sku, 型号: s.sku, 商品名称: s.name, 单位: s.unit, 商品类别: this.products.opt("商品类别", s.category), 是否启用: true, 安全库存: s.safe }),
      prices: await Promise.all(s.prices.map((p) => this.prices.cells({ 档位: this.prices.opt("档位", p.tier.label), 单价VND: p.price, 最低数量: p.tier.min, 最高数量: p.tier.max, 生效日期: stamp(date), 审核状态: this.prices.opt("审核状态", "待审核"), 来源及注意事项: "开单插件新建" }))),
      stock: s.stock > 0 ? await this.stock.cells({ 流水类型: this.stock.opt("流水类型", "入库"), 数量: s.stock, 审核状态: this.stock.opt("审核状态", "待审核"), 关联单号: "期初库存", 时间: Date.now() }) : null,
    })));
    const pf = await this.prices.field("SKU"), sf = await this.stock.field("SKU");
    try {
      for (const j of jobs) {
        const id = await this.products.add(j.product); made.push(j.s.sku); tick();
        for (const c of j.prices) { await this.prices.add([...c, await pf.createCell(link(this.products, id, j.s.sku))]); tick(); }
        if (j.stock) { await this.stock.add([...j.stock, await sf.createCell(link(this.products, id, j.s.sku))]); tick(); }
      }
    } catch (e) { throw new Unsafe(`保存中断：完成 ${done}/${total} 笔${made.length ? "，已建立 " + made.join("、") : ""}。请到商品表和阶梯价表核对后再继续。原因：${e.message || e}`); }
    return { made, done };
  }
}
