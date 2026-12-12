// A made-up domain registrar's panel for the demo's browser chapter: no API, only pages, in each locale. The person
// adds a DMARC record to one domain while the agent watches; the agent then does the other thirteen, and a week later
// meets the panel's redesign (zone2, form3, saved2). scripts/render-registrar.mjs renders the pages into the frames the
// live view shows (static/frames/<locale>/<page>.jpg) and records where the parts the person points at are (map.json,
// in 0…1 of the picture).

export const PAGES = ["domains", "zone", "form", "form2", "saved", "zone2", "form3", "saved2"];

const RECORD = "v=DMARC1; p=reject; rua=mailto:dmarc@";

const TEXT = {
  en: {
    brand: "RegBox",
    domain: "panel.regbox.example",
    nav: ["Domains", "DNS", "Transfers", "Billing", "Support"],
    account: "Alex Romero",
    domainsTitle: "Domains",
    domainsHead: ["Domain", "Expires", "Auto-renew", "DNS"],
    expires: ["2027-03-14", "2027-03-14", "2026-12-30", "2027-06-02", "2027-06-02", "2027-01-19", "2027-01-19", "2027-08-11", "2027-08-11", "2027-03-14", "2027-03-14", "2027-03-14", "2027-05-07", "2027-05-07"],
    on: "On",
    managed: "RegBox DNS",
    main: "cornerbakery.example",
    domains: [
      "cornerbakery.example",
      "corner-bakery.example",
      "cornerbakery-shop.example",
      "cornerbakery-lisbon.example",
      "cornerbakery-porto.example",
      "cornerbakery-cakes.example",
      "cornerbakery-gifts.example",
      "cornerbakery-news.example",
      "cornerbakery-jobs.example",
      "thecornerbakery.example",
      "mycornerbakery.example",
      "cornerbaker.example",
      "cornerbakrey.example",
      "cornrbakery.example",
    ],
    newDomain: "cornerbakery-catering.example",
    zoneTitle: "DNS records",
    recordsHead: ["Type", "Name", "Value", "TTL"],
    add: "Add record",
    add2: "New record",
    formTitle: "Add a record",
    formTitle2: "New record",
    fields: ["Type", "Name", "Value", "TTL (seconds)"],
    save: "Save",
    cancel: "Cancel",
    published: "Changes published · 1 record added",
    redesign: "New look! The panel got a fresh design.",
    records: (n) => `${n} ${n === 1 ? "record" : "records"}`,
  },
  ru: {
    brand: "RegBox",
    domain: "panel.regbox.example",
    nav: ["Домены", "DNS", "Переносы", "Оплата", "Поддержка"],
    account: "Саша Ким",
    domainsTitle: "Домены",
    domainsHead: ["Домен", "Оплачен до", "Автопродление", "DNS"],
    expires: ["14.03.2027", "14.03.2027", "30.12.2026", "02.06.2027", "02.06.2027", "19.01.2027", "19.01.2027", "11.08.2027", "11.08.2027", "14.03.2027", "14.03.2027", "14.03.2027", "07.05.2027", "07.05.2027"],
    on: "Вкл.",
    managed: "RegBox DNS",
    main: "pekarnya-ugol.example",
    domains: [
      "pekarnya-ugol.example",
      "pekarnyaugol.example",
      "pekarnya-ugol-shop.example",
      "pekarnya-ugol-almaty.example",
      "pekarnya-ugol-astana.example",
      "pekarnya-ugol-torty.example",
      "pekarnya-ugol-podarki.example",
      "pekarnya-ugol-news.example",
      "pekarnya-ugol-jobs.example",
      "ugol-pekarnya.example",
      "moya-pekarnya-ugol.example",
      "pekarnia-ugol.example",
      "pekarnya-ugl.example",
      "pkarnya-ugol.example",
    ],
    newDomain: "pekarnya-ugol-catering.example",
    zoneTitle: "DNS-записи",
    recordsHead: ["Тип", "Имя", "Значение", "TTL"],
    add: "Добавить запись",
    add2: "Новая запись",
    formTitle: "Новая запись",
    formTitle2: "Новая запись",
    fields: ["Тип", "Имя", "Значение", "TTL (секунды)"],
    save: "Сохранить",
    cancel: "Отмена",
    published: "Изменения опубликованы · добавлена 1 запись",
    redesign: "Новый дизайн! Панель обновилась.",
    records: (n) => `${n} ${n % 10 === 1 && n % 100 !== 11 ? "запись" : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? "записи" : "записей"}`,
  },
};

export function domainOf(locale) {
  return TEXT[locale].domain;
}

const FRESH = ["zone2", "form3", "saved2"];

/** The domain a page is about: the first one while the person shows, the new 15th one after the redesign. */
export function zoneOf(locale, page) {
  const t = TEXT[locale];
  return FRESH.includes(page) ? t.newDomain : t.main;
}

/** The made-up domains, in the order the panel lists them; the first is the one the person shows on. */
export function domainsOf(locale) {
  return TEXT[locale].domains;
}

/** The panel's button for a new record, before the redesign and after. */
export function addLabelsOf(locale) {
  return [TEXT[locale].add, TEXT[locale].add2];
}

export function newDomainOf(locale) {
  return TEXT[locale].newDomain;
}

/** The page's title, as the browser's tab shows it. */
export function titleOf(locale, page) {
  const t = TEXT[locale];
  return page === "domains" ? `${t.domainsTitle} · ${t.brand}` : `${zoneOf(locale, page)} · ${t.zoneTitle} · ${t.brand}`;
}

export function pathOf(locale, page) {
  return page === "domains" ? "/domains" : `/domains/${zoneOf(locale, page)}/dns`;
}

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");

function records(locale, page) {
  const d = zoneOf(locale, page);
  const base = [
    ["A", "@", "203.0.113.24", "3600"],
    ["A", "www", "203.0.113.24", "3600"],
    ["MX", "@", "10 mx1.mailhost.example", "3600"],
    ["MX", "@", "20 mx2.mailhost.example", "3600"],
    ["TXT", "@", "v=spf1 include:mailhost.example ~all", "3600"],
  ];
  // The new domain has only its web records yet.
  const list = FRESH.includes(page) ? base.slice(0, 2) : base;
  const added = ["TXT", "_dmarc", `${RECORD}${d}`, "300"];
  return page === "saved" || page === "saved2" ? [...list, added] : list;
}

export function render(locale, page) {
  const t = TEXT[locale];
  const fresh = FRESH.includes(page);
  const zone = zoneOf(locale, page);
  const saved = page === "saved" || page === "saved2";
  const side = `<aside class="side">
    <div class="logo"><span class="mark">R</span>${t.brand}</div>
    ${t.nav.map((n, i) => `<a class="${i === (page === "domains" ? 0 : 1) ? "on" : ""}">${n}</a>`).join("")}
    <div class="who">${t.account}</div>
  </aside>`;
  const top = `<header class="top"><div class="logo"><span class="mark">R</span>${t.brand}</div>
    <nav>${t.nav.map((n, i) => `<a class="${i === 1 ? "on" : ""}">${n}</a>`).join("")}</nav><div class="who">${t.account}</div></header>`;
  let main = "";
  if (page === "domains")
    main = `<h1>${t.domainsTitle} <span class="count">${t.domains.length}</span></h1>
      <table class="tbl dom"><tr>${t.domainsHead.map((h) => `<th>${h}</th>`).join("")}</tr>
      ${t.domains
        .map((d, i) => `<tr ${i === 0 ? 'data-demo="domain-0"' : ""}><td class="name">${d}</td><td>${t.expires[i]}</td><td><span class="pill">${t.on}</span></td><td class="muted">${t.managed}</td></tr>`)
        .join("")}</table>`;
  else {
    const rows = records(locale, page);
    const form = page === "form" || page === "form2" || page === "form3";
    const filled = page !== "form";
    const field = (label, value, demo, wide = false, focus = false) =>
      `<label class="fl${wide ? " wide" : ""}">${label}<span class="in${focus ? " focus" : ""}" data-demo="${demo}">${value ? esc(value) : "&nbsp;"}</span></label>`;
    main = `<div class="crumbs">${t.domainsTitle} / <b>${zone}</b></div>
      <div class="head"><h1>${t.zoneTitle}</h1><span class="count">${t.records(rows.length)}</span>
        <a class="btn" data-demo="${fresh ? "add2" : "add"}">${fresh ? `+ ${t.add2}` : t.add}</a></div>
      ${saved ? `<div class="toast">✓ ${t.published}</div>` : ""}
      ${page === "zone2" ? `<div class="news">${t.redesign}</div>` : ""}
      <table class="tbl"><tr>${t.recordsHead.map((h) => `<th>${h}</th>`).join("")}</tr>
      ${rows
        .map((r, i) => {
          const isNew = saved && i === rows.length - 1;
          return `<tr class="${isNew ? "new" : ""}" ${isNew ? 'data-demo="newrow"' : ""}><td><span class="type t-${r[0]}">${r[0]}</span></td><td class="mono">${r[1]}</td><td class="mono">${esc(r[2])}</td><td class="mono">${r[3]}</td></tr>`;
        })
        .join("")}</table>
      ${
        form
          ? `<div class="veil"></div><section class="dialog"><h2>${fresh ? t.formTitle2 : t.formTitle}</h2>
          <div class="grid">${field(t.fields[0], filled ? "TXT" : "A ▾", "type")}${field(t.fields[1], filled ? "_dmarc" : "", "name")}
          ${field(t.fields[2], filled ? `${RECORD}${zone}` : "", "value", true, page === "form")}${field(t.fields[3], filled ? "300" : "3600", "ttl", false, page === "form2")}</div>
          <div class="acts"><a class="ghost">${t.cancel}</a><a class="btn" data-demo="save">${t.save}</a></div></section>`
          : ""
      }`;
  }
  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><style>
    * { box-sizing: border-box; margin: 0; }
    body { width: 1280px; height: 800px; overflow: hidden; font-family: -apple-system, "Helvetica Neue", Arial, sans-serif; color: #1f2430; background: ${fresh ? "#f6f5fb" : "#f2f4f7"}; display: flex; ${fresh ? "flex-direction: column;" : ""} }
    a { color: inherit; text-decoration: none; }
    .side { width: 230px; flex: none; background: #1d2433; color: #c9d1e0; padding: 26px 18px; display: flex; flex-direction: column; gap: 4px; font-size: 16px; }
    .side .logo { color: #fff; margin-bottom: 26px; }
    .side a { padding: 10px 12px; border-radius: 8px; }
    .side a.on { background: #2f3a52; color: #fff; font-weight: 600; }
    .side .who { margin-top: auto; font-size: 14px; color: #8b96ad; }
    .logo { display: flex; align-items: center; gap: 10px; font-weight: 800; font-size: 22px; letter-spacing: -0.01em; }
    .mark { width: 30px; height: 30px; border-radius: 8px; display: grid; place-items: center; background: ${fresh ? "#6d28d9" : "#e2622b"}; color: #fff; font-size: 17px; }
    .top { display: flex; align-items: center; gap: 34px; padding: 16px 40px; background: #fff; border-bottom: 1px solid #e6e3f0; }
    .top nav { display: flex; gap: 6px; font-size: 15px; color: #57536b; }
    .top nav a { padding: 8px 14px; border-radius: 999px; }
    .top nav a.on { background: #efe9fd; color: #5b21b6; font-weight: 600; }
    .top .who { margin-left: auto; font-size: 14px; color: #77738a; }
    main { flex: 1; padding: ${fresh ? "30px 48px" : "34px 44px"}; position: relative; }
    h1 { font-size: 28px; letter-spacing: -0.02em; display: flex; align-items: center; gap: 12px; }
    .count { font-size: 15px; font-weight: 600; color: #6b7385; background: #e4e8ef; padding: 3px 10px; border-radius: 999px; }
    .crumbs { font-size: 14px; color: #6b7385; margin-bottom: 10px; }
    .crumbs b { color: #1f2430; }
    .head { display: flex; align-items: center; gap: 14px; margin-bottom: 18px; }
    .btn { display: inline-block; padding: 11px 20px; border-radius: ${fresh ? "999px" : "8px"}; background: ${fresh ? "#6d28d9" : "#e2622b"}; color: #fff; font-weight: 700; font-size: 15px; }
    .head .btn { margin-left: ${fresh ? "18px" : "auto"}; }
    .ghost { padding: 11px 18px; color: #6b7385; font-weight: 600; font-size: 15px; }
    .tbl { width: 100%; border-collapse: collapse; background: #fff; border-radius: ${fresh ? "16px" : "10px"}; overflow: hidden; box-shadow: 0 1px 2px #0000000f, 0 0 0 1px #e3e7ee; font-size: 15px; }
    .tbl th { text-align: left; font-size: 12px; text-transform: uppercase; letter-spacing: .06em; color: #7b8396; padding: 12px 18px; background: ${fresh ? "#faf9fe" : "#f8f9fb"}; }
    .tbl td { padding: 14px 18px; border-top: 1px solid #eef0f4; }
    .dom { margin-top: 16px; }
    .dom td { padding: 9px 18px; }
    .name { font-weight: 600; }
    .muted { color: #7b8396; }
    .mono { font-family: "SF Mono", Menlo, monospace; font-size: 14px; }
    .pill { font-size: 13px; font-weight: 600; color: #15803d; background: #dcfce7; padding: 3px 9px; border-radius: 999px; }
    .type { font-family: "SF Mono", Menlo, monospace; font-size: 13px; font-weight: 700; padding: 3px 8px; border-radius: 6px; background: #eef1f6; }
    .t-MX { background: #fef3c7; color: #92400e; }
    .t-A { background: #e0ecff; color: #1d4ed8; }
    .t-TXT { background: #ede9fe; color: #6d28d9; }
    tr.new td { background: #ecfdf3; }
    .toast { margin-bottom: 14px; padding: 12px 16px; border-radius: 10px; background: #dcfce7; color: #166534; font-weight: 600; font-size: 15px; }
    .news { margin-bottom: 14px; padding: 12px 16px; border-radius: 12px; background: #efe9fd; color: #5b21b6; font-weight: 600; font-size: 15px; }
    .veil { position: absolute; inset: 0; background: #0f172a55; }
    .dialog { position: absolute; left: 50%; top: 120px; transform: translateX(-50%); width: 760px; background: #fff; border-radius: ${fresh ? "22px" : "14px"}; padding: 28px 32px; box-shadow: 0 30px 80px -20px #0f172a88; }
    .dialog h2 { font-size: 22px; margin-bottom: 20px; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px 20px; }
    .fl { display: flex; flex-direction: column; gap: 6px; font-size: 13px; font-weight: 600; color: #5b6476; }
    .fl.wide { grid-column: 1 / -1; }
    .in { padding: 11px 13px; border-radius: 8px; box-shadow: 0 0 0 1px #d4d9e2; font-family: "SF Mono", Menlo, monospace; font-size: 15px; font-weight: 500; color: #1f2430; }
    .in.focus { box-shadow: 0 0 0 2px ${fresh ? "#7c3aed" : "#e2622b"}; }
    .acts { display: flex; justify-content: flex-end; gap: 10px; margin-top: 24px; }
  </style></head><body>${fresh ? top : side}<main>${main}</main></body></html>`;
}
