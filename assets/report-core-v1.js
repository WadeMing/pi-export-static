// Pure rules for the profit report: cost lookup and totals. No Feishu calls here.
export const COUNTED = Object.freeze({
  approved: ["待收款", "待发货", "已发货", "完成"],
  pending: ["待审核", "待收款", "待发货", "已发货", "完成"],
  done: ["完成"],
});
export const pct = (profit, revenue) => (revenue > 0 ? Math.round((profit / revenue) * 1000) / 10 + "%" : "—");

// Latest cost on or before the day. A cost row without a date counts from the very beginning.
// Two rows on the same day: the one entered later wins, so a wrong entry can be corrected by adding again.
export function costAt(costs, productId, day) {
  let best = null;
  for (const c of costs) {
    if (c.product !== productId || !(c.price >= 0) || c.date > day) continue;
    if (!best || c.date > best.date || (c.date === best.date && c.created > best.created)) best = c;
  }
  return best ? best.price : null;
}

const blank = (key, name) => ({ key, name, orders: new Set(), qty: 0, revenue: 0, costed: 0, cost: 0, missing: 0, debt: 0 });
const finish = (g) => ({ ...g, orders: g.orders.size, revenue: Math.round(g.revenue), costed: Math.round(g.costed), cost: Math.round(g.cost), profit: Math.round(g.costed - g.cost), debt: Math.round(g.debt) });

// orders: [{id, code, customer, sales, status, date, discount, debt}]  lines: [{order, product, qty, price, gift}]
// Revenue = goods amount minus the order discount (shared across lines by amount). Shipping and tax are left out.
export function build({ orders, lines, costs, products, customers }, { from = "", to = "9999-12-31", statuses }) {
  const keep = new Map(orders.filter((o) => statuses.includes(o.status) && o.date >= from && o.date <= to).map((o) => [o.id, o]));
  const byOrder = new Map();
  for (const l of lines) if (keep.has(l.order) && l.product && l.qty > 0) (byOrder.get(l.order) ?? byOrder.set(l.order, []).get(l.order)).push(l);
  const total = blank("", "合计"), month = new Map(), product = new Map(), customer = new Map(), sales = new Map(), noCost = new Map();
  const grp = (map, key, name) => map.get(key) ?? map.set(key, blank(key, name)).get(key);
  for (const [id, ls] of byOrder) {
    const o = keep.get(id), amount = (l) => (l.gift ? 0 : l.qty * (l.price || 0)), goods = ls.reduce((n, l) => n + amount(l), 0);
    const groups = [total, grp(month, o.date.slice(0, 7) || "无日期", o.date.slice(0, 7) || "无日期"), grp(customer, o.customer || "", customers.get(o.customer) || "未填客户"), grp(sales, o.sales || "", o.sales || "未填")];
    for (const g of groups) { g.orders.add(id); g.debt += o.debt || 0; }
    for (const l of ls) {
      const a = amount(l), rev = a - (goods > 0 ? ((o.discount || 0) * a) / goods : 0), unit = costAt(costs, l.product, o.date), p = products.get(l.product) || { sku: "已删除的商品" };
      for (const g of [...groups, grp(product, l.product, p.sku)]) {
        g.orders.add(id); g.qty += l.qty; g.revenue += rev;
        if (unit === null) g.missing++; else { g.costed += rev; g.cost += unit * l.qty; }
      }
      if (unit === null) { const m = noCost.get(l.product) ?? noCost.set(l.product, { sku: p.sku, revenue: 0 }).get(l.product); m.revenue += rev; }
    }
  }
  const list = (map, sort) => [...map.values()].map(finish).sort(sort), big = (a, b) => b.revenue - a.revenue || a.name.localeCompare(b.name);
  return {
    total: finish(total), noCost: [...noCost.values()].map((m) => ({ ...m, revenue: Math.round(m.revenue) })).sort((a, b) => b.revenue - a.revenue),
    month: list(month, (a, b) => b.key.localeCompare(a.key)), product: list(product, big), customer: list(customer, big), sales: list(sales, big),
  };
}

// Current cost per product, plus the next change and the history, for the cost page.
export function costBoard(costs, products, today) {
  return products.map((p) => {
    const mine = costs.filter((c) => c.product === p.id && c.price >= 0).sort((a, b) => b.date.localeCompare(a.date) || b.created - a.created);
    const now = mine.find((c) => c.date <= today) ?? null;
    return { ...p, now, next: mine.filter((c) => c.date > today).pop() ?? null, history: mine };
  });
}

export function csv(rows) {
  return "\ufeff" + rows.map((r) => r.map((v) => { const s = String(v ?? ""), t = /^[=+\-@\t\r]/.test(s) && typeof v !== "number" ? "'" + s : s; return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; }).join(",")).join("\r\n");
}
