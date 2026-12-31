/* ============================================================
   绿色双碳招投标管理平台 · 核心逻辑
   数据层：Supabase（多人协作） / localStorage（本地演示）双模式
   ============================================================ */
"use strict";

/* ---------------- 配置与常量 ---------------- */
const LS_KEY = "green_tender_projects_v1";
const LS_CLOUD_KEY = "green_tender_supabase_cfg_v1";

/* 云端配置读取优先级：页面内保存的配置 > config.js */
function loadCloudConfig() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(LS_CLOUD_KEY) || "null"); } catch (e) { saved = null; }
  const fileCfg = window.APP_CONFIG || {};
  const url = (saved && saved.url) || fileCfg.SUPABASE_URL || "";
  const key = (saved && saved.key) || fileCfg.SUPABASE_ANON_KEY || "";
  return { url: String(url).trim(), key: String(key).trim() };
}

let CFG = loadCloudConfig();
let HAS_SUPABASE = !!(CFG.url && CFG.key);

const CATEGORIES = [
  "产品碳足迹认证/核算", "组织碳排放核算/核查", "碳足迹管理平台/数字化",
  "绿色工厂评价", "绿色供应链管理", "碳资产管理/碳交易",
  "双碳规划/路径研究", "节能诊断/能效提升", "零碳/近零碳园区",
  "温室气体核查(ISO14064)", "绿色认证/绿色产品", "其他"
];
const REGIONS = [
  "全国/不限", "北京", "上海", "天津", "重庆", "河北", "山西", "辽宁", "吉林", "黑龙江",
  "江苏", "浙江", "安徽", "福建", "江西", "山东", "河南", "湖北", "湖南", "广东",
  "海南", "四川", "贵州", "云南", "陕西", "甘肃", "青海", "台湾", "内蒙古", "广西",
  "西藏", "宁夏", "新疆", "香港", "澳门"
];
const STATUSES = ["待评估", "已报名", "已投标", "已开标", "已定标", "不参与"];
const RESULTS = ["待定", "中标", "未中标", "流标", "废标"];
const LOSE_REASONS = [
  "价格偏高", "资质不符/业绩不足", "技术方案得分低", "商务条件不满足",
  "客户已有合作方", "响应时间不足/准备仓促", "预算不足/未达门槛", "其他"
];
const DECISION_DIMS = [
  { key: "dim_qualification", label: "资质匹配度", weight: 0.25, hint: "我方是否满足招标资质要求" },
  { key: "dim_experience",  label: "业绩与经验", weight: 0.15, hint: "同类项目业绩是否充分" },
  { key: "dim_price",       label: "价格竞争力", weight: 0.20, hint: "报价相对预算的竞争力" },
  { key: "dim_relation",    label: "客户关系",   weight: 0.15, hint: "与招标方既有合作关系" },
  { key: "dim_resource",    label: "资源与工期", weight: 0.10, hint: "人力与交付能力是否足够" },
  { key: "dim_competition", label: "竞争烈度",   weight: 0.15, hint: "预计竞争对手数量与实力（越多分越低）" }
];
const RES_CATEGORIES = ["招投标平台", "CA账号密码", "行业网站", "内部系统", "其他资料"];

/* ---------------- 全局状态 ---------------- */
let sb = null;
let projects = [];          // 内存中的数据
let currentView = "dashboard";
let currentPeriod = "quarter";  // 统计周期：month / quarter / year
let editingId = null;       // 正在编辑的项目 id
let decidingId = null;      // 正在决策的项目 id
let detailId = null;        // 详情弹窗中的项目 id
let resources = [];         // 资料中心数据
let editingResId = null;    // 正在编辑的资料 id
const charts = {};          // echarts 实例缓存

/* ---------------- 数据层 ---------------- */
const DB = {
  async init() {
    if (HAS_SUPABASE) {
      try {
        sb = window.supabase.createClient(CFG.url, CFG.key);
        const { error } = await sb.from("projects").select("id").limit(1);
        if (error) throw error;
        this.subscribe();
        document.getElementById("sync-status").classList.add("online");
        document.getElementById("sync-text").textContent = "云协作已连接";
      } catch (e) {
        console.warn("Supabase 连接失败，回退本地模式：", e);
        sb = null;
        document.getElementById("sync-text").textContent = "云端未连接";
        document.getElementById("sync-status").classList.add("offline");
        // 提示：可能是免费项目因长期无活动被暂停
        const msg = String((e && e.message) || e);
        if (/paused|suspend|inactive|project.*not.*found/i.test(msg)) {
          toast("数据库暂时离线，请联系管理员恢复", true);
        }
      }
    }
    await this.load();
  },

  async load() {
    if (sb) {
      const { data, error } = await sb.from("projects").select("*").order("created_at", { ascending: false });
      if (error) { toast("加载失败：" + error.message, true); return; }
      projects = data || [];
    } else {
      try { projects = JSON.parse(localStorage.getItem(LS_KEY)) || []; }
      catch (e) { projects = []; }
    }
    // 兼容旧数据：历史状态「已放弃」统一显示为「不参与」
    projects.forEach(p => { if (p.status === "已放弃") p.status = "不参与"; });
  },

  persistLocal() {
    localStorage.setItem(LS_KEY, JSON.stringify(projects));
  },

  async insert(payload) {
    if (sb) {
      const { data, error } = await sb.from("projects").insert(payload).select().single();
      if (error) { toast("保存失败：" + error.message, true); return null; }
      return data;
    } else {
      const rec = { id: uid(), created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...payload };
      projects.unshift(rec);
      this.persistLocal();
      return rec;
    }
  },

  async update(id, payload) {
    if (sb) {
      const { data, error } = await sb.from("projects").update(payload).eq("id", id).select().single();
      if (error) { toast("更新失败：" + error.message, true); return null; }
      return data;
    } else {
      const i = projects.findIndex(p => p.id === id);
      if (i >= 0) { projects[i] = { ...projects[i], ...payload, updated_at: new Date().toISOString() }; this.persistLocal(); return projects[i]; }
      return null;
    }
  },

  async remove(id) {
    if (sb) {
      const { error } = await sb.from("projects").delete().eq("id", id);
      if (error) { toast("删除失败：" + error.message, true); return false; }
    } else {
      projects = projects.filter(p => p.id !== id);
      this.persistLocal();
    }
    return true;
  },

  subscribe() {
    if (!sb) return;
    sb.channel("projects-realtime")
      .on("postgres_changes", { event: "*", schema: "public", table: "projects" }, async () => {
        await this.load(); renderAll();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "resources" }, async () => {
        await RES.load(); if (currentView === "resources") renderResources();
      })
      .subscribe();
  }
};

/* 资料中心数据层：云端 resources 表 / 本地 localStorage 双模式 */
const LS_RES_KEY = "green_tender_resources_v1";
const RES = {
  async load() {
    if (sb) {
      const { data, error } = await sb.from("resources").select("*").order("created_at", { ascending: false });
      if (error) { resources = []; this.showTableMissing(error); return; }
      resources = data || [];
    } else {
      try { resources = JSON.parse(localStorage.getItem(LS_RES_KEY)) || []; }
      catch (e) { resources = []; }
    }
  },

  showTableMissing(error) {
    const msg = String((error && error.message) || error || "");
    const el = document.getElementById("res-notice");
    if (!el) return;
    if (/does not exist|schema cache|relation|找不到/i.test(msg)) {
      el.style.display = "block";
      el.innerHTML = `云端还没有 <b>resources</b> 表。请管理员在 Supabase 的 SQL Editor 中运行
        <code>supabase/add_resources.sql</code>，运行后刷新页面即可多人共享资料。`;
    } else {
      el.style.display = "block";
      el.textContent = "资料加载失败：" + msg;
    }
  },

  persistLocal() {
    localStorage.setItem(LS_RES_KEY, JSON.stringify(resources));
  },

  async insert(payload) {
    if (sb) {
      const { data, error } = await sb.from("resources").insert(payload).select().single();
      if (error) { toast("保存失败：" + error.message, true); return null; }
      return data;
    }
    const rec = { id: uid(), created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...payload };
    resources.unshift(rec);
    this.persistLocal();
    return rec;
  },

  async update(id, payload) {
    if (sb) {
      const { data, error } = await sb.from("resources").update(payload).eq("id", id).select().single();
      if (error) { toast("更新失败：" + error.message, true); return null; }
      return data;
    }
    const i = resources.findIndex(r => r.id === id);
    if (i >= 0) {
      resources[i] = { ...resources[i], ...payload, updated_at: new Date().toISOString() };
      this.persistLocal();
      return resources[i];
    }
    return null;
  },

  async remove(id) {
    if (sb) {
      const { error } = await sb.from("resources").delete().eq("id", id);
      if (error) { toast("删除失败：" + error.message, true); return false; }
    } else {
      resources = resources.filter(r => r.id !== id);
      this.persistLocal();
    }
    return true;
  }
};

/* ---------------- 工具函数 ---------------- */
function uid() {
  return "id-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
}
function $(sel, root) { return (root || document).querySelector(sel); }
function $$(sel, root) { return Array.from((root || document).querySelectorAll(sel)); }
function fmtMoney(v) {
  if (v === null || v === undefined || v === "" || isNaN(v)) return "—";
  const n = Number(v);
  if (n >= 10000) return (n / 10000).toFixed(2) + " 亿";
  if (n >= 100) return n.toFixed(0) + " 万";
  return n.toFixed(1) + " 万";
}
function fmtDate(v) {
  if (!v) return "—";
  const d = new Date(v);
  if (isNaN(d)) return "—";
  const p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function fmtDateTime(v) {
  if (!v) return "—";
  const d = new Date(v);
  if (isNaN(d)) return "—";
  const p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function toLocalISO(v) {
  if (!v) return null;
  const d = new Date(v);
  if (isNaN(d)) return null;
  return d.toISOString();
}
function toast(msg, isErr) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.className = "toast show" + (isErr ? " err" : "");
  clearTimeout(t._timer);
  t._timer = setTimeout(() => { t.className = "toast"; }, 2400);
}

/* 复制文本到剪贴板（兼容非 https / 旧浏览器） */
function copyText(text, okMsg) {
  const done = () => toast(okMsg || "已复制");
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
  } else {
    fallbackCopy(text, done);
  }
}
function fallbackCopy(text, done) {
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
    done();
  } catch (e) { toast("复制失败，请手动选择复制", true); }
}

/* 百分比：保留一位小数，避免除零 */
function pct(part, total) {
  if (!total) return "0%";
  return (part / total * 100).toFixed(1).replace(/\.0$/, "") + "%";
}

/* 统一悬停提示样式：标题行 + 数量 + 占比 */
const TIP_STYLE = {
  backgroundColor: "rgba(255,255,255,.97)",
  borderColor: "#c9e8d8",
  borderWidth: 1,
  padding: [9, 13],
  textStyle: { color: "#143327", fontSize: 13 },
  extraCssText: "box-shadow:0 6px 20px rgba(16,100,60,.16);border-radius:9px;"
};
/* 饼图/单值提示：名称 + 数量 + 占比 */
function tipItem(unit, total, pctLabel) {
  return p => `<div style="font-weight:700;margin-bottom:4px">${esc(p.name)}</div>
    <div style="color:#4a6b59">数量：<b style="color:#143327">${p.value}</b> ${unit}</div>
    <div style="color:#4a6b59">${pctLabel}：<b style="color:#0e9f6e">${pct(p.value, total)}</b></div>`;
}
/* 柱状提示：名称 + 数量 + 占比 */
function tipAxis(unit, total, pctLabel) {
  return ps => {
    const it = ps[0];
    return `<div style="font-weight:700;margin-bottom:4px">${esc(it.name)}</div>
      <div style="color:#4a6b59">数量：<b style="color:#143327">${it.value}</b> ${unit}</div>
      <div style="color:#4a6b59">${pctLabel}：<b style="color:#0e9f6e">${pct(it.value, total)}</b></div>`;
  };
}

/* 结果/决策/状态 → 样式标签 */
function tagClass(type, val) {
  if (type === "result") {
    return { "中标": "tag-green", "未中标": "tag-red", "流标": "tag-amber", "废标": "tag-gray", "待定": "tag-gray" }[val] || "tag-gray";
  }
  if (type === "decision") {
    return { "投": "tag-green", "不投": "tag-red", "观望": "tag-amber" }[val] || "tag-gray";
  }
  if (type === "status") {
    return { "待评估": "tag-gray", "已报名": "tag-blue", "已投标": "tag-teal", "已开标": "tag-amber", "已定标": "tag-green", "不参与": "tag-gray", "已放弃": "tag-gray" }[val] || "tag-gray";
  }
  return "tag-gray";
}

/* 决策评分计算 */
function calcDecision(dims) {
  let score = 0;
  DECISION_DIMS.forEach(d => { score += (Number(dims[d.key]) || 0) * d.weight; });
  score = Math.round(score * 10) / 10;
  let advice, cls;
  if (score >= 7.5) { advice = "建议投标"; cls = "green"; }
  else if (score >= 5.0) { advice = "观望 / 慎重投标"; cls = "amber"; }
  else { advice = "不建议投标"; cls = "red"; }
  return { score, advice, cls };
}

/* ---------------- 视图切换 ---------------- */
const VIEW_TITLES = { dashboard: "数据看板", board: "展板大屏", projects: "招投标信息库", decision: "投标决策分析", review: "结果复盘", resources: "资料中心" };
function switchView(name) {
  currentView = name;
  $$(".nav-item").forEach(a => a.classList.toggle("active", a.dataset.view === name));
  $$(".view").forEach(v => v.style.display = (v.id === "view-" + name) ? "block" : "none");
  document.getElementById("topbar-title").textContent = VIEW_TITLES[name] || "";
  document.body.style.background = name === "board" ? "#f0fdf5" : "";
  document.getElementById("content").style.padding = name === "board" ? "0" : "";
  if (name === "board") {
    document.querySelector(".topbar").style.display = "none";
    document.querySelector(".sidebar").style.display = "none";
    document.getElementById("board-time").textContent = new Date().toLocaleString("zh-CN");
    renderBoard();
  } else {
    document.querySelector(".topbar").style.display = "flex";
    document.querySelector(".sidebar").style.display = "flex";
  }
  // 进入展板时把背景交给 body，退出时清理
  document.getElementById("app").classList.toggle("board-mode", name === "board");
  // 资料中心有独立的操作按钮，顶栏「导出 CSV / 新增项目」仅对招投标数据有效
  const topActions = document.querySelector(".topbar-actions");
  if (topActions) topActions.style.display = (name === "resources") ? "none" : "flex";
  if (name === "dashboard") renderDashboard();
  if (name === "projects") renderTable();
  if (name === "decision") renderDecision();
  if (name === "review") renderReview();
  if (name === "resources") { renderResources(); }
  setTimeout(resizeCharts, 50);
}

/* ---------------- 通用渲染 ---------------- */
function renderAll() {
  if (currentView === "dashboard") renderDashboard();
  else if (currentView === "board") renderBoard();
  else if (currentView === "projects") renderTable();
  else if (currentView === "decision") renderDecision();
  else if (currentView === "review") renderReview();
  else if (currentView === "resources") renderResources();
}

function resizeCharts() {
  Object.values(charts).forEach(c => { if (c) c.resize(); });
}
window.addEventListener("resize", () => resizeCharts());

function chart(id) {
  const el = document.getElementById(id);
  if (!el) return null;
  if (charts[id]) { charts[id].dispose(); }
  const c = echarts.init(el);
  charts[id] = c;
  return c;
}

const PALETTE = ["#0e9f6e", "#0d9488", "#2563eb", "#f59e0b", "#8b5cf6", "#ef4444", "#14b8a6", "#64748b", "#22c55e", "#eab308", "#06b6d4", "#a3e635"];

/* ---------------- 数据看板 ---------------- */
function renderDashboard() {
  renderKPI();
  renderTrend();
  renderCategory();
  renderRegion();
  renderResult();
  renderDecisionPie();
}

/* 周期辅助：判断日期是否属于当前选中的周期 */
function periodKey(dateStr) {
  if (!dateStr) return "";
  const d = new Date(dateStr);
  if (isNaN(d)) return "";
  const y = d.getFullYear();
  const m = d.getMonth() + 1;
  if (currentPeriod === "month") return y + "-" + String(m).padStart(2, "0");
  if (currentPeriod === "quarter") return y + "-Q" + Math.ceil(m / 3);
  return String(y);
}
function currentPeriodKey() {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth() + 1;
  return currentPeriod === "month" ? y + "-" + String(m).padStart(2, "0")
    : currentPeriod === "quarter" ? y + "-Q" + Math.ceil(m / 3)
    : String(y);
}
function inCurrentPeriod(p) {
  const key = periodKey(p.publish_date || p.created_at);
  return key === currentPeriodKey();
}
const PERIOD_NAMES = { month: "本月", quarter: "本季度", year: "本年度" };

function stats() {
  const scope = projects.filter(inCurrentPeriod);
  const all = projects;
  const won = scope.filter(p => p.result === "中标");
  const lost = scope.filter(p => p.result === "未中标");
  const total = scope.length;
  const winRate = total ? (won.length / total * 100).toFixed(1) : "0";
  const winAmount = won.reduce((s, p) => s + (Number(p.win_amount) || 0), 0);
  const totalBudget = scope.reduce((s, p) => s + (Number(p.budget) || 0), 0);
  return {
    total, decided: scope.filter(p => p.decision === "投").length,
    won: won.length, lost: lost.length,
    bidding: scope.filter(p => ["已报名", "已投标", "已开标"].includes(p.status)).length,
    winRate, winAmount, totalBudget,
    allTotal: all.length, allWon: all.filter(p => p.result === "中标").length
  };
}

function renderKPI() {
  const s = stats();
  const pname = PERIOD_NAMES[currentPeriod];
  document.getElementById("period-hint").textContent =
    `按${pname}汇总 · 本期 ${s.total} 项（累计 ${s.allTotal} 项）`;
  document.getElementById("trend-title").textContent =
    currentPeriod === "month" ? "月度新增 / 中标趋势（近12个月）"
    : currentPeriod === "quarter" ? "季度新增 / 中标趋势（近3年）"
    : "年度新增 / 中标趋势";
  const items = [
    { label: pname + "项目数", value: s.total, sub: `累计 ${s.allTotal} 项`, cls: "" },
    { label: "在投项目", value: s.bidding, sub: "报名/投标中", cls: "c-teal" },
    { label: "中标项目", value: s.won, sub: `累计中标 ${s.allWon}`, cls: "c-blue" },
    { label: "未中标", value: s.lost, sub: "待复盘", cls: "c-red" },
    { label: "本期中标率", value: s.winRate + "%", sub: "中标/本期总数", cls: "c-amber" },
    { label: "本期中标金额", value: s.winAmount >= 10000 ? (s.winAmount/10000).toFixed(2)+"亿" : s.winAmount.toFixed(0)+"万", sub: pname + "累计", cls: "c-green" },
  ];
  document.getElementById("kpi-grid").innerHTML = items.map(i =>
    `<div class="kpi ${i.cls}"><div class="kpi-label">${i.label}</div><div class="kpi-value">${i.value}</div><div class="kpi-sub">${i.sub}</div></div>`
  ).join("");
}

function renderTrend() {
  const c = chart("chart-trend");
  if (!c) return;
  const now = new Date();
  const keys = [];
  const labelOf = k => k;
  if (currentPeriod === "month") {
    for (let i = 11; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      keys.push(d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0"));
    }
  } else if (currentPeriod === "quarter") {
    for (let i = 11; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i * 3, 1);
      keys.push(d.getFullYear() + "-Q" + Math.ceil((d.getMonth() + 1) / 3));
    }
  } else {
    for (let i = 9; i >= 0; i--) keys.push(String(now.getFullYear() - i));
  }
  const seriesKey = p => {
    const d = new Date(p.publish_date || p.created_at);
    if (isNaN(d)) return "";
    const y = d.getFullYear(), m = d.getMonth() + 1;
    return currentPeriod === "month" ? y + "-" + String(m).padStart(2, "0")
      : currentPeriod === "quarter" ? y + "-Q" + Math.ceil(m / 3)
      : String(y);
  };
  const winKey = p => {
    if (p.result !== "中标") return "";
    const d = new Date(p.updated_at || p.publish_date || p.created_at);
    if (isNaN(d)) return "";
    const y = d.getFullYear(), m = d.getMonth() + 1;
    return currentPeriod === "month" ? y + "-" + String(m).padStart(2, "0")
      : currentPeriod === "quarter" ? y + "-Q" + Math.ceil(m / 3)
      : String(y);
  };
  const label = keys.map(labelOf);
  const add = keys.map(k => projects.filter(p => seriesKey(p) === k).length);
  const win = keys.map(k => projects.filter(p => winKey(p) === k).length);
  c.setOption({
    color: ["#12b981", "#2563eb"],
    tooltip: Object.assign({}, TIP_STYLE, { trigger: "axis" }),
    legend: { data: ["新增项目", "中标项目"], top: 0, right: 0 },
    grid: { left: 40, right: 16, top: 40, bottom: 28 },
    xAxis: { type: "category", data: label, axisLine: { lineStyle: { color: "#ccc" } } },
    yAxis: { type: "value", minInterval: 1, splitLine: { lineStyle: { color: "#eee" } } },
    series: [
      { name: "新增项目", type: "bar", data: add, barWidth: "45%", itemStyle: { borderRadius: [4, 4, 0, 0], color: "#12b981" } },
      { name: "中标项目", type: "line", data: win, smooth: true, symbolSize: 6, lineStyle: { color: "#2563eb" }, itemStyle: { color: "#2563eb" } }
    ]
  });
}

function renderCategory() {
  const c = chart("chart-category");
  if (!c) return;
  const map = {};
  projects.forEach(p => { const k = p.category || "未分类"; map[k] = (map[k] || 0) + 1; });
  const data = Object.entries(map).sort((a, b) => b[1] - a[1]);
  const total = projects.length;
  c.setOption({
    color: PALETTE,
    tooltip: Object.assign({}, TIP_STYLE, { trigger: "item", formatter: tipItem("项", total, "占总项目") }),
    legend: { type: "scroll", orient: "vertical", right: 0, top: "middle", textStyle: { fontSize: 12 } },
    series: [{ type: "pie", radius: ["42%", "68%"], center: ["36%", "50%"], avoidLabelOverlap: true,
      itemStyle: { borderColor: "#fff", borderWidth: 2 },
      label: { show: false }, data: data.map(([name, value]) => ({ name, value })) }]
  });
  const tEl = document.getElementById("cat-total");
  if (tEl) tEl.textContent = total;
}

function renderRegion() {
  const c = chart("chart-region");
  if (!c) return;
  const map = {};
  projects.forEach(p => { const k = p.region || "未标注"; map[k] = (map[k] || 0) + 1; });
  const data = Object.entries(map).sort((a, b) => b[1] - a[1]).slice(0, 10);
  const total = projects.length;
  c.setOption({
    tooltip: Object.assign({}, TIP_STYLE, { trigger: "axis", axisPointer: { type: "shadow" },
      formatter: tipAxis("项", total, "占总项目") }),
    grid: { left: 60, right: 46, top: 16, bottom: 28 },
    xAxis: { type: "value", minInterval: 1, splitLine: { lineStyle: { color: "#eee" } } },
    yAxis: { type: "category", data: data.map(d => d[0]).reverse(), axisLine: { lineStyle: { color: "#ccc" } } },
    series: [{ type: "bar", data: data.map(d => d[1]).reverse(), barWidth: "55%",
      itemStyle: { color: "#0d9488", borderRadius: [0, 4, 4, 0] },
      label: { show: true, position: "right", formatter: p => `${p.value} 项`, fontSize: 11, color: "#4a6b59" } }]
  });
}

function renderResult() {
  const c = chart("chart-result");
  if (!c) return;
  const map = {};
  projects.forEach(p => { const k = p.result || "待定"; map[k] = (map[k] || 0) + 1; });
  const order = ["中标", "未中标", "流标", "废标", "待定"];
  const data = order.filter(k => map[k]).map(k => ({ name: k, value: map[k] }));
  const colors = { "中标": "#0e9f6e", "未中标": "#ef4444", "流标": "#f59e0b", "废标": "#64748b", "待定": "#94a3b8" };
  const total = projects.length;
  c.setOption({
    tooltip: Object.assign({}, TIP_STYLE, { trigger: "item", formatter: tipItem("项", total, "占总项目") }),
    legend: { bottom: 0, textStyle: { fontSize: 12 } },
    series: [{ type: "pie", radius: ["40%", "66%"], center: ["50%", "44%"],
      itemStyle: { borderColor: "#fff", borderWidth: 2 },
      label: { show: true, formatter: p => pct(p.value, total), fontSize: 11, color: "#4a6b59" },
      labelLine: { length: 6, length2: 8 },
      data: data.map(d => ({ ...d, itemStyle: { color: colors[d.name] } })) }]
  });
  const tEl = document.getElementById("result-total");
  if (tEl) tEl.textContent = total;
}

function renderDecisionPie() {
  const c = chart("chart-decision");
  if (!c) return;
  const map = {};
  projects.forEach(p => { const k = p.decision || "未决策"; map[k] = (map[k] || 0) + 1; });
  const colors = { "投": "#0e9f6e", "不投": "#ef4444", "观望": "#f59e0b", "未决策": "#94a3b8" };
  const total = projects.length;
  const entries = ["投", "不投", "观望", "未决策"].filter(k => map[k]).map(k => [k, map[k]]);
  c.setOption({
    tooltip: Object.assign({}, TIP_STYLE, { trigger: "item", formatter: tipItem("项", total, "占总项目") }),
    legend: { bottom: 0, textStyle: { fontSize: 12 } },
    series: [{ type: "pie", radius: ["40%", "66%"], center: ["50%", "44%"],
      itemStyle: { borderColor: "#fff", borderWidth: 2 },
      label: { show: true, formatter: p => pct(p.value, total), fontSize: 11, color: "#4a6b59" },
      labelLine: { length: 6, length2: 8 },
      data: entries.map(([name, value]) => ({ name, value, itemStyle: { color: colors[name] || "#94a3b8" } })) }]
  });
  const tEl = document.getElementById("decision-total");
  if (tEl) tEl.textContent = total;
}

/* ---------------- 展板大屏 ---------------- */
function renderBoard() {
  const s = stats();
  const items = [
    { v: s.total, l: "项目总数" }, { v: s.bidding, l: "在投项目" },
    { v: s.won, l: "中标项目" }, { v: s.lost, l: "未中标" },
    { v: s.winRate + "%", l: "中标率" },
    { v: s.winAmount >= 10000 ? (s.winAmount/10000).toFixed(2)+"亿" : s.winAmount.toFixed(0)+"万", l: "中标金额" }
  ];
  document.getElementById("board-kpi").innerHTML = items.map(i =>
    `<div class="bkpi"><div class="bkpi-val">${i.v}</div><div class="bkpi-label">${i.l}</div></div>`).join("");

  // 趋势
  let c = chart("board-chart-trend");
  const now = new Date(); const months = [];
  for (let i = 11; i >= 0; i--) { const d = new Date(now.getFullYear(), now.getMonth() - i, 1); months.push(d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0")); }
  const label = months.map(m => m.slice(5) + "月");
  c.setOption({
    color: ["#10b981", "#0ea5a4"], textStyle: { color: "#143327" },
    tooltip: Object.assign({}, TIP_STYLE, { trigger: "axis" }), legend: { data: ["新增", "中标"], top: 0, right: 0, textStyle: { color: "#143327" } },
    grid: { left: 40, right: 16, top: 40, bottom: 28 },
    xAxis: { type: "category", data: label, axisLine: { lineStyle: { color: "#a8ddc2" } }, axisLabel: { color: "#5b7d6c" } },
    yAxis: { type: "value", minInterval: 1, splitLine: { lineStyle: { color: "#d9f0e3" } }, axisLabel: { color: "#5b7d6c" } },
    series: [
      { name: "新增", type: "bar", data: months.map(m => projects.filter(p => (p.created_at||"").slice(0,7)===m).length), barWidth: "45%", itemStyle: { borderRadius: [4,4,0,0] } },
      { name: "中标", type: "line", data: months.map(m => projects.filter(p => p.result==="中标" && (p.updated_at||"").slice(0,7)===m).length), smooth: true, symbolSize: 6 }
    ]
  });

  // 类型
  c = chart("board-chart-category");
  const cmap = {}; projects.forEach(p => { const k = p.category || "未分类"; cmap[k] = (cmap[k]||0)+1; });
  const bTotal = projects.length;
  c.setOption({
    color: PALETTE, textStyle: { color: "#143327" },
    tooltip: Object.assign({}, TIP_STYLE, { trigger: "item",
      formatter: tipItem("项", bTotal, "占总项目") }),
    series: [{ type: "pie", radius: ["45%", "70%"], center: ["50%", "50%"],
      itemStyle: { borderColor: "#ffffff", borderWidth: 2 },
      label: { show: true, formatter: p => `${pct(p.value, bTotal)}`, fontSize: 11, color: "#3f6b58" },
      labelLine: { length: 5, length2: 5 },
      data: Object.entries(cmap).map(([name,value])=>({name,value})) }]
  });

  // 地区
  c = chart("board-chart-region");
  const rmap = {}; projects.forEach(p => { const k = p.region || "未标注"; rmap[k] = (rmap[k]||0)+1; });
  const rdata = Object.entries(rmap).sort((a,b)=>b[1]-a[1]).slice(0, 8);
  c.setOption({
    textStyle: { color: "#143327" },
    tooltip: Object.assign({}, TIP_STYLE, { trigger: "axis", axisPointer: { type: "shadow" },
      formatter: tipAxis("项", bTotal, "占总项目") }),
    grid: { left: 60, right: 46, top: 16, bottom: 28 },
    xAxis: { type: "value", minInterval: 1, splitLine: { lineStyle: { color: "#d9f0e3" } }, axisLabel: { color: "#5b7d6c" } },
    yAxis: { type: "category", data: rdata.map(d=>d[0]).reverse(), axisLine: { lineStyle: { color: "#a8ddc2" } }, axisLabel: { color: "#5b7d6c" } },
    series: [{ type: "bar", data: rdata.map(d=>d[1]).reverse(), barWidth: "55%",
      itemStyle: { color: "#0ea5a4", borderRadius: [0,4,4,0] },
      label: { show: true, position: "right", formatter: p => `${p.value} 项`, fontSize: 11, color: "#3f6b58" } }]
  });

  // 未中标原因
  c = chart("board-chart-lose");
  const lmap = {}; projects.filter(p=>p.result==="未中标").forEach(p => { const k = p.lose_reason || "未填写"; lmap[k] = (lmap[k]||0)+1; });
  const ldata = Object.entries(lmap).sort((a,b)=>b[1]-a[1]).slice(0, 6);
  const lTotal = projects.filter(p=>p.result==="未中标").length;
  c.setOption({
    textStyle: { color: "#143327" },
    tooltip: Object.assign({}, TIP_STYLE, { trigger: "axis", axisPointer: { type: "shadow" },
      formatter: tipAxis("项", lTotal, "占未中标") }),
    grid: { left: 90, right: 46, top: 16, bottom: 28 },
    xAxis: { type: "value", minInterval: 1, splitLine: { lineStyle: { color: "#d9f0e3" } }, axisLabel: { color: "#5b7d6c" } },
    yAxis: { type: "category", data: ldata.map(d=>d[0]).reverse(), axisLine: { lineStyle: { color: "#a8ddc2" } }, axisLabel: { color: "#5b7d6c" } },
    series: [{ type: "bar", data: ldata.map(d=>d[1]).reverse(), barWidth: "50%",
      itemStyle: { color: "#ef4444", borderRadius: [0,4,4,0] },
      label: { show: true, position: "right", formatter: p => `${p.value} 项 · ${pct(p.value, lTotal)}`, fontSize: 11, color: "#8a3d3d" } }]
  });

  // 近期项目列表
  const list = projects.filter(p => p.deadline || p.open_time).sort((a,b) => new Date(a.deadline||a.open_time) - new Date(b.deadline||b.open_time)).slice(0, 8);
  document.getElementById("board-list").innerHTML = list.length
    ? list.map(p => `<div class="board-list-item"><span class="tag ${tagClass("result", p.result||"待定")}">${p.result||"待定"}</span><span class="bl-name">${esc(p.project_name)}</span><span>${fmtDate(p.deadline||p.open_time)}</span></div>`).join("")
    : `<div style="color:#5b7d6c;padding:20px;text-align:center">暂无近期项目</div>`;
}

/* ---------------- 信息库 ---------------- */
function renderTable() {
  const fs = currentFilters();
  const rows = projects.filter(p => {
    if (fs.keyword) { const k = fs.keyword.toLowerCase(); const hay = (p.project_name||"")+(p.tender_no||"")+(p.tenderer||"")+(p.agency||""); if (!hay.toLowerCase().includes(k)) return false; }
    if (fs.category && p.category !== fs.category) return false;
    if (fs.region && p.region !== fs.region) return false;
    if (fs.status && p.status !== fs.status) return false;
    if (fs.result && p.result !== fs.result) return false;
    return true;
  });

  const thead = ["项目名称", "原文链接", "类型", "地区", "招标单位", "预算(万)", "截止时间", "决策", "状态", "结果", "登记人", "录入时间", "操作"];
  document.getElementById("projects-thead").innerHTML = "<tr>" + thead.map(h => `<th>${h}</th>`).join("") + "</tr>";

  const tbody = document.getElementById("projects-tbody");
  if (!rows.length) {
    tbody.innerHTML = ""; document.getElementById("projects-empty").style.display = "block";
    document.getElementById("filter-count").textContent = "";
    return;
  }
  document.getElementById("projects-empty").style.display = "none";
  document.getElementById("filter-count").textContent = `共 ${rows.length} 条`;
  tbody.innerHTML = rows.map(p => {
    const deadline = p.deadline ? fmtDateTime(p.deadline) : "—";
    const overdue = p.deadline && new Date(p.deadline) < new Date() && !["中标","未中标","流标","废标"].includes(p.result);
    const src = (p.source_url || "").trim();
    let srcCell = "—";
    if (src) {
      const safe = esc(src);
      const href = /^https?:\/\//i.test(src) ? safe : ("https://" + safe);
      srcCell = `<a class="link-btn" href="${href}" target="_blank" rel="noopener noreferrer" title="打开公告原文">打开原文 ↗</a>`;
    }
    return `<tr>
      <td class="td-name" title="${esc(p.project_name)}"><a class="btn-link" data-act="view" data-id="${p.id}">${esc(p.project_name)}</a></td>
      <td>${srcCell}</td>
      <td>${esc(p.category||"—")}</td>
      <td>${esc(p.region||"—")}</td>
      <td title="${esc(p.tenderer||"")}">${esc(p.tenderer||"—")}</td>
      <td>${p.budget ? Number(p.budget).toFixed(1) : "—"}</td>
      <td style="${overdue?'color:#dc2626;font-weight:600':''}">${deadline}</td>
      <td>${p.decision ? `<span class="tag ${tagClass("decision", p.decision)}">${p.decision}</span>` : "—"}</td>
      <td>${p.status ? `<span class="tag ${tagClass("status", p.status)}">${p.status}</span>` : "—"}</td>
      <td>${p.result ? `<span class="tag ${tagClass("result", p.result)}">${p.result}</span>` : "—"}</td>
      <td>${esc(p.owner||"—")}</td>
      <td class="td-created">${p.created_at ? fmtDateTime(p.created_at) : "—"}</td>
      <td class="td-actions">
        <button class="btn-link" data-act="view" data-id="${p.id}">详情</button>
        <button class="btn-link" data-act="edit" data-id="${p.id}">编辑</button>
        <button class="btn-link danger" data-act="del" data-id="${p.id}">删除</button>
      </td>
    </tr>`;
  }).join("");
}

function currentFilters() {
  return {
    keyword: ($("#f-keyword").value || "").trim(),
    category: $("#f-category").value,
    region: $("#f-region").value,
    status: $("#f-status").value,
    result: $("#f-result").value
  };
}

/* ---------------- 表单 ---------------- */
function fillSelectOptions() {
  const setOpts = (sel, list, emptyText) => {
    const el = $(sel); if (!el) return;
    el.innerHTML = `<option value="">${emptyText}</option>` + list.map(o => `<option>${o}</option>`).join("");
  };
  setOpts('select[name="category"]', CATEGORIES, "请选择");
  setOpts('select[name="region"]', REGIONS, "请选择");
  setOpts('select[name="status"]', STATUSES, "请选择");
  setOpts('select[name="lose_reason"]', LOSE_REASONS, "—");

  // 筛选栏
  const fcat = $("#f-category"); fcat.innerHTML = `<option value="">全部类型</option>` + CATEGORIES.map(o => `<option>${o}</option>`).join("");
  const freg = $("#f-region"); freg.innerHTML = `<option value="">全部地区</option>` + REGIONS.map(o => `<option>${o}</option>`).join("");
  const fst = $("#f-status"); fst.innerHTML = `<option value="">全部状态</option>` + STATUSES.map(o => `<option>${o}</option>`).join("");
  const fres = $("#f-result"); fres.innerHTML = `<option value="">全部结果</option>` + RESULTS.map(o => `<option>${o}</option>`).join("");

  // 资料中心：分类下拉
  const resCatForm = $("#resource-form select[name=category]");
  if (resCatForm) resCatForm.innerHTML = RES_CATEGORIES.map(o => `<option>${o}</option>`).join("");
  const frescat = $("#f-res-category");
  if (frescat) frescat.innerHTML = `<option value="">全部分类</option>` + RES_CATEGORIES.map(o => `<option>${o}</option>`).join("");
}

function openForm(project) {
  editingId = project ? project.id : null;
  document.getElementById("form-title").textContent = project ? "编辑项目" : "新增项目";
  const form = document.getElementById("project-form");
  form.reset();
  const data = project || {};
  Object.keys(data).forEach(k => {
    const el = form.elements[k];
    if (!el) return;
    if (el.type === "checkbox") el.checked = !!data[k];
    else if (el.type === "datetime-local" && data[k]) el.value = fmtDateTime(data[k]).replace(" ", "T");
    else if (el.type === "date" && data[k]) el.value = fmtDate(data[k]);
    else el.value = data[k] === null || data[k] === undefined ? "" : data[k];
  });
  openModal("modal-form");
}

async function submitForm() {
  const form = document.getElementById("project-form");
  if (!form.reportValidity()) return;
  const fd = new FormData(form);
  const payload = {};
  for (const [k, v] of fd.entries()) payload[k] = v;
  payload.green_qualification = form.elements["green_qualification"].checked;
  payload.deadline = toLocalISO(payload.deadline);
  payload.open_time = toLocalISO(payload.open_time);
  // 公告日期为 date 类型：空值必须传 null，否则数据库报 invalid input syntax for type date
  if (!payload.publish_date || payload.publish_date === "") payload.publish_date = null;
  if (payload.budget === "") payload.budget = null; else payload.budget = Number(payload.budget);
  if (payload.deposit === "") payload.deposit = null; else payload.deposit = Number(payload.deposit);
  if (payload.our_price === "") payload.our_price = null; else payload.our_price = Number(payload.our_price);
  if (payload.win_amount === "") payload.win_amount = null; else payload.win_amount = Number(payload.win_amount);
  if (payload.our_match === "") payload.our_match = null; else payload.our_match = Number(payload.our_match);
  if (payload.result === "") payload.result = null;
  if (payload.decision === "") payload.decision = null;
  if (payload.category === "") payload.category = null;
  if (payload.region === "") payload.region = null;
  if (payload.status === "") payload.status = null;
  if (payload.lose_reason === "") payload.lose_reason = null;

  const ok = editingId ? await DB.update(editingId, payload) : await DB.insert(payload);
  if (ok) {
    closeModal("modal-form");
    toast(editingId ? "已更新" : "已新增");
    if (!sb) await DB.load();
    renderAll();
  }
}

/* ---------------- 详情 ---------------- */
function openDetail(id) {
  const p = projects.find(x => x.id === id);
  if (!p) return;
  detailId = id;
  const rows = [
    ["项目名称", p.project_name, true],
    ["原文链接", p.source_url ? "__LINK__" + p.source_url : "—", false, false, "link"],
    ["招标编号", p.tender_no], ["招标单位/采购人", p.tenderer],
    ["招标代理机构", p.agency], ["项目类型", p.category], ["所属地区", p.region],
    ["招标内容", p.tender_content || "—", false, true],
    ["公告日期", fmtDate(p.publish_date)], ["预算金额", p.budget ? p.budget + " 万元" : "—"],
    ["投标保证金", p.deposit ? p.deposit + " 万元" : "—"], ["投标截止时间", fmtDateTime(p.deadline)],
    ["开标时间", fmtDateTime(p.open_time)], ["评标方式", p.evaluation_method || "—"],
    ["资质要求", p.qualification || "—", false, true], ["业绩要求", p.performance_req || "—", false, true],
    ["技术要求要点", p.tech_req || "—", false, true], ["要求双碳资质", p.green_qualification ? "是" : "否"],
    ["我方资质匹配度", p.our_match != null ? p.our_match + "/100" : "—"],
    ["投标决策", p.decision || "未决策"], ["决策理由", p.decision_reason || "—", false, true],
    ["登记人", p.owner || "—"], ["跟进状态", p.status || "—"],
    ["投标结果", p.result || "待定"], ["我方报价", p.our_price ? p.our_price + " 万元" : "—"],
    ["中标金额", p.win_amount ? p.win_amount + " 万元" : "—"], ["中标方", p.winner || "—"],
    ["主要竞争对手", p.competitor || "—"], ["未中标主要原因", p.lose_reason || "—"],
    ["未中标详细说明", p.lose_detail || "—", false, true],
    ["复盘总结/改进建议", p.review_note || "—", false, true],
    ["备注", p.remarks || "—", false, true],
    ["录入时间", p.created_at ? fmtDateTime(p.created_at) : "—"],
    ["最后更新", p.updated_at ? fmtDateTime(p.updated_at) : "—"]
  ];
  document.getElementById("detail-body").innerHTML =
    `<div class="detail-grid">` + rows.map(r => {
      let val = esc(r[1] || "—");
      if (r[4] === "link" && r[1] && String(r[1]).indexOf("__LINK__") === 0) {
        const raw = String(r[1]).slice(8);
        const href = /^https?:\/\//i.test(raw) ? raw : ("https://" + raw);
        val = `<a class="link-btn" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(raw)} ↗</a>`;
      }
      return `<div class="d-item ${r[3] ? "d-full" : ""}"><div class="d-label">${r[0]}</div><div class="d-val">${val}</div></div>`;
    }).join("") + `</div>`;
  openModal("modal-detail");
}

/* ---------------- 投标决策 ---------------- */
function renderDecision() {
  const s = stats();
  const pending = projects.filter(p => !p.decision);
  const invest = projects.filter(p => p.decision === "投").length;
  const wait = projects.filter(p => p.decision === "观望").length;
  const no = projects.filter(p => p.decision === "不投").length;
  document.getElementById("decision-summary").innerHTML = [
    { v: pending.length, l: "待决策", cls: "c-amber" },
    { v: invest, l: "决定投标", cls: "" },
    { v: wait, l: "观望", cls: "c-blue" },
    { v: no, l: "不投标", cls: "c-red" },
  ].map(i => `<div class="kpi ${i.cls}" style="min-width:150px"><div class="kpi-label">${i.l}</div><div class="kpi-value">${i.v}</div></div>`).join("");

  const list = document.getElementById("decision-list");
  const cand = projects.filter(p => !p.decision || p.decision === "观望").slice(0, 50);
  if (!cand.length) {
    list.innerHTML = `<div class="empty">暂无待决策项目，可在信息库录入后到此决策</div>`;
    return;
  }
  list.innerHTML = cand.map(p => `
    <div class="decision-item">
      <div class="di-main">
        <div class="di-name">${esc(p.project_name)}</div>
        <div class="di-meta">${esc(p.category||"—")} · ${esc(p.region||"—")} · 预算 ${fmtMoney(p.budget)} · 截止 ${fmtDateTime(p.deadline)}</div>
      </div>
      ${p.decision ? `<span class="tag ${tagClass("decision", p.decision)}">${p.decision}</span>` : `<span class="tag tag-gray">未决策</span>`}
      ${p.status ? `<span class="tag ${tagClass("status", p.status)}">${p.status}</span>` : `<span class="tag tag-gray">状态未定</span>`}
      <button class="btn btn-primary btn-sm" data-act="decide" data-id="${p.id}">决策</button>
    </div>`).join("");
}

function openDecision(id) {
  const p = projects.find(x => x.id === id);
  if (!p) return;
  decidingId = id;
  document.getElementById("decision-proj-name").textContent = p.project_name;
  const grid = document.getElementById("score-grid");
  grid.innerHTML = DECISION_DIMS.map((d, i) => `
    <div class="score-item">
      <div class="score-label"><span>${d.label} <span class="score-weight">（权重 ${Math.round(d.weight*100)}%）</span></span><span class="score-val" id="sv-${d.key}">${p[d.key] ?? 5}</span></div>
      <input type="range" min="0" max="10" step="1" value="${p[d.key] ?? 5}" data-dim="${d.key}" />
      <div class="hint">${d.hint}</div>
    </div>`).join("");
  $$("#score-grid input[type=range]").forEach(el => el.addEventListener("input", () => {
    document.getElementById("sv-" + el.dataset.dim).textContent = el.value;
    updateDecisionPreview();
  }));
  updateDecisionPreview();
  // 决策结论下拉：回显已有决策，未决策时按评分建议预选
  const sel = document.getElementById("decision-choice");
  if (sel) {
    const adviceMap = { green: "投", amber: "观望", red: "不投" };
    const dims0 = {};
    DECISION_DIMS.forEach(d => { dims0[d.key] = Number(p[d.key] ?? 5); });
    sel.value = p.decision || adviceMap[calcDecision(dims0).cls] || "投";
  }
  openModal("modal-decision");
}

function updateDecisionPreview() {
  const dims = {};
  DECISION_DIMS.forEach(d => {
    const el = document.querySelector(`input[data-dim="${d.key}"]`);
    dims[d.key] = Number(el ? el.value : 5);
    const sv = document.getElementById("sv-" + d.key);
    if (sv) sv.textContent = dims[d.key];
  });
  const r = calcDecision(dims);
  const box = document.getElementById("decision-result-box");
  const color = { green: "#0e9f6e", amber: "#d97706", red: "#dc2626" }[r.cls];
  box.style.background = { green: "#e6f6ef", amber: "#fef3e2", red: "#fdecec" }[r.cls];
  box.innerHTML = `<div class="big-score" style="color:${color}">${r.score.toFixed(1)} / 10</div><div class="advice" style="color:${color}">${r.advice}</div>`;
}

/* 决策结论 → 跟进状态 的联动规则 */
const DECISION_STATUS_MAP = {
  "投": "已报名",
  "观望": "待评估",
  "不投": "不参与"
};

async function saveDecision() {
  const p = projects.find(x => x.id === decidingId);
  if (!p) return;
  const dims = {};
  DECISION_DIMS.forEach(d => {
    const el = $(`input[data-dim="${d.key}"]`);
    dims[d.key] = Number(el.value);
    document.getElementById("sv-" + d.key).textContent = el.value;
  });
  const r = calcDecision(dims);
  const sel = document.getElementById("decision-choice");
  const adviceMap = { green: "投", amber: "观望", red: "不投" };
  // 以用户在弹窗中选择的结论为准，未选择时用评分建议
  const chosen = (sel && sel.value) || adviceMap[r.cls];
  const payload = { ...dims, decision_score: r.score, decision: chosen };

  // 状态联动：决策为「投」时，若还停留在待评估，则推进为已报名；
  // 决策为「观望」回到待评估；「不投」标记为不参与。
  // 已有更靠后的进展（已投标/已开标/已定标）不倒退。
  const targetStatus = DECISION_STATUS_MAP[chosen];
  const advanced = ["已投标", "已开标", "已定标"];
  if (targetStatus && !advanced.includes(p.status)) {
    payload.status = targetStatus;
  }

  const ok = await DB.update(decidingId, payload);
  if (ok) {
    closeModal("modal-decision");
    const st = payload.status ? `，状态更新为「${payload.status}」` : "";
    toast(`决策已保存：${chosen}${st}`);
    if (!sb) await DB.load();
    renderAll();
  }
}

/* ---------------- 结果复盘 ---------------- */
function renderReview() {
  const c = chart("review-chart-lose");
  const lmap = {};
  projects.filter(p => p.result === "未中标").forEach(p => { const k = p.lose_reason || "未填写"; lmap[k] = (lmap[k]||0)+1; });
  const ldata = Object.entries(lmap).sort((a,b)=>b[1]-a[1]);
  const lostTotal = ldata.reduce((s, d) => s + d[1], 0);
  if (c) c.setOption({
    tooltip: Object.assign({}, TIP_STYLE, { trigger: "item",
      formatter: tipItem("项", lostTotal, "占未中标") }),
    legend: { type: "scroll", orient: "vertical", right: 0, top: "middle", textStyle: { fontSize: 11 } },
    series: [{ type: "pie", radius: ["40%", "66%"], center: ["38%", "50%"],
      itemStyle: { borderColor: "#fff", borderWidth: 2 },
      label: { show: true, formatter: p => `${pct(p.value, lostTotal)}`, fontSize: 11, color: "#4a6b59" },
      labelLine: { length: 6, length2: 6 },
      data: ldata.map(([name,value])=>({name,value})) }]
  });

  const c2 = chart("review-chart-amount");
  const wonAmt = projects.filter(p=>p.result==="中标").reduce((s,p)=>s+(Number(p.win_amount)||0),0);
  const lostAmt = projects.filter(p=>p.result==="未中标").reduce((s,p)=>s+(Number(p.budget)||0),0);
  if (c2) c2.setOption({
    tooltip: Object.assign({}, TIP_STYLE, { trigger: "axis", axisPointer: { type: "shadow" },
      formatter: ps => {
        const it = ps[0];
        const amtSum = wonAmt + lostAmt;
        const share = amtSum ? (it.value / amtSum * 100).toFixed(1).replace(/\.0$/, "") + "%" : "0%";
        return `<div style="font-weight:700;margin-bottom:4px">${esc(it.name)}</div>
          <div style="color:#4a6b59">金额：<b style="color:#143327">${fmtMoney(it.value)}</b></div>
          <div style="color:#4a6b59">占合计：<b style="color:#0e9f6e">${share}</b></div>`;
      } }),
    grid: { left: 60, right: 20, top: 20, bottom: 28 },
    xAxis: { type: "category", data: ["中标金额", "未中标项目预算"] },
    yAxis: { type: "value", axisLabel: { formatter: v => v >= 10000 ? (v/10000)+"亿" : v+"万" }, splitLine: { lineStyle: { color: "#eee" } } },
    series: [{ type: "bar", barWidth: "45%", data: [
      { value: wonAmt, itemStyle: { color: "#0e9f6e" } },
      { value: lostAmt, itemStyle: { color: "#ef4444" } }
    ], label: { show: true, position: "top", formatter: p => fmtMoney(p.value) } }]
  });

  const notes = projects.filter(p => p.review_note && p.review_note.trim()).slice(0, 20);
  document.getElementById("review-notes").innerHTML = notes.length
    ? notes.map(p => `<div class="review-note-item"><div class="rn-proj">${esc(p.project_name)}</div>${esc(p.review_note)}</div>`).join("")
    : `<div class="empty">暂无复盘记录，可在项目详情或编辑中填写「复盘总结」</div>`;

  const list = document.getElementById("review-list");
  const done = projects.filter(p => p.result && p.result !== "待定");
  if (!done.length) { list.innerHTML = `<div class="empty">暂无已出结果的项目</div>`; return; }
  list.innerHTML = done.map(p => `
    <div class="review-item">
      <div class="ri-main">
        <div class="ri-name">${esc(p.project_name)}</div>
        <div class="ri-meta">${esc(p.category||"—")} · 预算 ${fmtMoney(p.budget)}${p.win_amount ? " · 中标 " + fmtMoney(p.win_amount) : ""}</div>
        ${p.result === "未中标" && p.lose_reason ? `<div class="ri-reason">未中标原因：<span class="tag tag-red">${esc(p.lose_reason)}</span></div>` : ""}
      </div>
      <span class="tag ${tagClass("result", p.result)}">${p.result}</span>
      <button class="btn btn-ghost btn-sm" data-act="review" data-id="${p.id}">复盘</button>
    </div>`).join("");
}

function openReview(id) {
  const p = projects.find(x => x.id === id);
  if (!p) return;
  // 直接打开编辑表单并聚焦复盘字段
  openForm(p);
  setTimeout(() => { const el = document.querySelector('textarea[name="review_note"]'); if (el) el.focus(); }, 200);
}

/* ---------------- 资料中心 ---------------- */
const revealedRes = new Set();   // 当前展开明文密码的资料 id

function resFilters() {
  const kw = (($("#f-res-keyword") || {}).value || "").trim().toLowerCase();
  const cat = ($("#f-res-category") || {}).value || "";
  return { kw, cat };
}

function renderResources() {
  const { kw, cat } = resFilters();
  const rows = resources.filter(r => {
    if (cat && (r.category || "") !== cat) return false;
    if (kw) {
      const hay = [r.title, r.url, r.account, r.note, r.owner, r.category].join(" ").toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  });

  const tbody = document.getElementById("res-tbody");
  const empty = document.getElementById("res-empty");
  const countEl = document.getElementById("res-count");
  if (!rows.length) {
    tbody.innerHTML = "";
    empty.style.display = "block";
    empty.textContent = resources.length ? "没有符合条件的资料" : "暂无资料，点击右上角「＋ 新增资料」开始录入";
    if (countEl) countEl.textContent = resources.length ? `共 ${resources.length} 条` : "";
    return;
  }
  empty.style.display = "none";
  if (countEl) countEl.textContent = `共 ${rows.length} 条`;

  tbody.innerHTML = rows.map(r => {
    const url = (r.url || "").trim();
    let urlCell = "—";
    if (url) {
      const safe = esc(url);
      const href = /^https?:\/\//i.test(url) ? safe : ("https://" + safe);
      const label = url.replace(/^https?:\/\//i, "").replace(/\/$/, "");
      urlCell = `<a class="res-url" href="${href}" target="_blank" rel="noopener noreferrer" title="打开网址">${esc(label)} ↗</a>`;
    }
    const revealed = revealedRes.has(r.id);
    const pwd = r.password ? esc(r.password) : "";
    const pwdCell = pwd
      ? `<span class="pwd-wrap">
           <span class="pwd-text" data-pwd-id="${r.id}">${revealed ? pwd : "••••••••"}</span>
           <button class="btn-link res-mini" data-act="res-pwd" data-id="${r.id}">${revealed ? "隐藏" : "显示"}</button>
           <button class="btn-link res-mini" data-act="res-copy" data-id="${r.id}" data-field="password">复制</button>
         </span>`
      : "—";
    const accCell = r.account
      ? `<span class="pwd-wrap">
           <span class="res-acc">${esc(r.account)}</span>
           <button class="btn-link res-mini" data-act="res-copy" data-id="${r.id}" data-field="account">复制</button>
         </span>`
      : "—";
    return `<tr>
      <td class="td-name" title="${esc(r.title)}"><b class="res-title">${esc(r.title || "—")}</b></td>
      <td>${r.category ? `<span class="tag tag-blue">${esc(r.category)}</span>` : "—"}</td>
      <td>${urlCell}</td>
      <td>${accCell}</td>
      <td>${pwdCell}</td>
      <td class="res-note" title="${esc(r.note || "")}">${r.note ? esc(r.note) : "—"}</td>
      <td>${esc(r.owner || "—")}</td>
      <td class="td-created">${r.created_at ? fmtDateTime(r.created_at) : "—"}</td>
      <td class="td-actions">
        <button class="btn-link" data-act="res-edit" data-id="${r.id}">编辑</button>
        <button class="btn-link danger" data-act="res-del" data-id="${r.id}">删除</button>
      </td>
    </tr>`;
  }).join("");
}

function openResourceForm(item) {
  editingResId = item ? item.id : null;
  document.getElementById("res-form-title").textContent = item ? "编辑资料" : "新增资料";
  const form = document.getElementById("resource-form");
  form.reset();
  const data = item || {};
  Object.keys(data).forEach(k => {
    const el = form.elements[k];
    if (!el) return;
    el.value = data[k] === null || data[k] === undefined ? "" : data[k];
  });
  openModal("modal-resource");
}

async function submitResourceForm() {
  const form = document.getElementById("resource-form");
  if (!form.reportValidity()) return;
  const fd = new FormData(form);
  const payload = {};
  for (const [k, v] of fd.entries()) payload[k] = (v || "").trim();
  if (!payload.title) { toast("请填写资料名称", true); return; }
  if (!payload.category) payload.category = "其他资料";
  const ok = editingResId ? await RES.update(editingResId, payload) : await RES.insert(payload);
  if (ok) {
    closeModal("modal-resource");
    toast(editingResId ? "已更新" : "已新增");
    await RES.load();
    if (currentView !== "resources") switchView("resources"); else renderResources();
  }
}

async function deleteResource(id) {
  if (!confirm("确定删除这条资料？此操作不可恢复。")) return;
  const ok = await RES.remove(id);
  if (ok) {
    toast("已删除");
    revealedRes.delete(id);
    await RES.load();
    renderResources();
  }
}

/* ---------------- 弹窗控制 ---------------- */
function openModal(id) { document.getElementById(id).style.display = "flex"; }
function closeModal(id) { document.getElementById(id).style.display = "none"; }

/* ---------------- 导出 CSV ---------------- */
function exportCSV() {
  if (!projects.length) { toast("暂无数据可导出", true); return; }
  const headers = ["项目名称","原文链接","招标编号","招标单位","代理机构","项目类型","地区","公告日期","预算(万)","保证金(万)","投标截止","开标时间","评标方式","招标内容","资质要求","业绩要求","要求双碳资质","技术要求","我方匹配度","投标决策","决策理由","决策评分","登记人","跟进状态","投标结果","我方报价(万)","中标金额(万)","中标方","竞争对手","未中标原因","未中标说明","复盘总结","备注","创建时间"];
  const keys = ["project_name","source_url","tender_no","tenderer","agency","category","region","publish_date","budget","deposit","deadline","open_time","evaluation_method","tender_content","qualification","performance_req","green_qualification","tech_req","our_match","decision","decision_reason","decision_score","owner","status","result","our_price","win_amount","winner","competitor","lose_reason","lose_detail","review_note","remarks","created_at"];
  const escCSV = v => { if (v === null || v === undefined) return ""; const s = String(v).replace(/"/g, '""'); return `"${s}"`; };
  const lines = [headers.map(escCSV).join(",")];
  projects.forEach(p => {
    const row = keys.map(k => {
      let v = p[k];
      if (["deadline","open_time","created_at"].includes(k)) v = v ? fmtDateTime(v) : "";
      if (k === "green_qualification") v = v ? "是" : "否";
      if (k === "publish_date") v = v ? fmtDate(v) : "";
      return escCSV(v);
    });
    lines.push(row.join(","));
  });
  const blob = new Blob(["\ufeff" + lines.join("\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "Tilva绿色双碳招投标数据_" + new Date().toISOString().slice(0, 10) + ".csv";
  a.click();
  URL.revokeObjectURL(a.href);
  toast("已导出 CSV");
}

/* ---------------- 事件绑定 ---------------- */
function esc(s) {
  if (s === null || s === undefined) return "";
  return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function bindEvents() {
  // 导航
  $$(".nav-item").forEach(a => a.addEventListener("click", e => { e.preventDefault(); switchView(a.dataset.view); }));
  // 顶栏
  document.getElementById("btn-add").addEventListener("click", () => openForm(null));
  document.getElementById("btn-export").addEventListener("click", exportCSV);
  // 弹窗关闭
  $$("[data-close]").forEach(b => b.addEventListener("click", () => closeModal(b.dataset.close)));
  $$(".modal-mask").forEach(m => m.addEventListener("click", e => { if (e.target === m) closeModal(m.id); }));
  // 表单保存
  document.getElementById("btn-save").addEventListener("click", submitForm);
  document.getElementById("project-form").addEventListener("submit", e => { e.preventDefault(); submitForm(); });
  // 筛选
  ["f-keyword", "f-category", "f-region", "f-status", "f-result"].forEach(id => {
    const el = document.getElementById(id);
    el.addEventListener("input", renderTable);
    el.addEventListener("change", renderTable);
  });
  document.getElementById("btn-reset-filter").addEventListener("click", () => {
    ["f-keyword", "f-category", "f-region", "f-status", "f-result"].forEach(id => document.getElementById(id).value = "");
    renderTable();
  });
  // 表格与列表操作（事件委托）
  document.addEventListener("click", e => {
    const btn = e.target.closest("[data-act]");
    if (!btn) return;
    const { act, id } = btn.dataset;
    if (act === "view") openDetail(id);
    else if (act === "edit") openForm(projects.find(p => p.id === id));
    else if (act === "del") deleteProject(id);
    else if (act === "decide") openDecision(id);
    else if (act === "review") openReview(id);
    else if (act === "res-edit") openResourceForm(resources.find(r => r.id === id));
    else if (act === "res-del") deleteResource(id);
    else if (act === "res-pwd") {
      if (revealedRes.has(id)) revealedRes.delete(id); else revealedRes.add(id);
      renderResources();
    }
    else if (act === "res-copy") {
      const r = resources.find(x => x.id === id);
      if (!r) return;
      const field = btn.dataset.field || "password";
      const val = field === "password" ? r.password : r.account;
      if (!val) return;
      copyText(val, field === "password" ? "密码已复制" : "账号已复制");
    }
  });
  // 资料中心
  const resKw = document.getElementById("f-res-keyword");
  const resCat = document.getElementById("f-res-category");
  if (resKw) resKw.addEventListener("input", renderResources);
  if (resCat) resCat.addEventListener("change", renderResources);
  const btnResReset = document.getElementById("btn-res-reset");
  if (btnResReset) btnResReset.addEventListener("click", () => {
    if (resKw) resKw.value = "";
    if (resCat) resCat.value = "";
    renderResources();
  });
  const btnAddRes = document.getElementById("btn-add-res");
  if (btnAddRes) btnAddRes.addEventListener("click", () => openResourceForm(null));
  const btnResSave = document.getElementById("btn-res-save");
  if (btnResSave) btnResSave.addEventListener("click", submitResourceForm);
  const resForm = document.getElementById("resource-form");
  if (resForm) resForm.addEventListener("submit", e => { e.preventDefault(); submitResourceForm(); });
  // 详情操作
  document.getElementById("btn-detail-edit").addEventListener("click", () => { closeModal("modal-detail"); openForm(projects.find(p => p.id === detailId)); });
  document.getElementById("btn-detail-delete").addEventListener("click", () => { closeModal("modal-detail"); deleteProject(detailId); });
  // 决策保存
  document.getElementById("btn-decision-save").addEventListener("click", saveDecision);
  // 云端配置
  document.getElementById("sync-status").addEventListener("click", openConfigModal);
  document.getElementById("btn-cfg-save").addEventListener("click", saveCloudConfig);
  document.getElementById("btn-cfg-clear").addEventListener("click", clearCloudConfig);
  // 展板退出
  document.getElementById("btn-board-exit").addEventListener("click", () => switchView("dashboard"));
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && currentView === "board") switchView("dashboard");
  });
  // 统计周期切换
  $$("#period-switch .period-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      currentPeriod = btn.dataset.period;
      $$("#period-switch .period-btn").forEach(b => b.classList.toggle("active", b === btn));
      renderDashboard();
    });
  });
}

async function deleteProject(id) {
  if (!confirm("确定删除该项目？此操作不可恢复。")) return;
  const ok = await DB.remove(id);
  if (ok) { toast("已删除"); if (!sb) await DB.load(); renderAll(); if (detailId === id) closeModal("modal-detail"); }
}

/* ---------------- 云端配置 ---------------- */
function openConfigModal() {
  const cfg = loadCloudConfig();
  document.getElementById("cfg-url").value = cfg.url || "";
  document.getElementById("cfg-key").value = cfg.key || "";
  document.getElementById("cfg-msg").style.display = "none";
  openModal("modal-config");
}

async function saveCloudConfig() {
  const url = document.getElementById("cfg-url").value.trim().replace(/\/+$/, "");
  const key = document.getElementById("cfg-key").value.trim();
  const msg = document.getElementById("cfg-msg");
  msg.style.display = "block";

  if (!url || !key) {
    msg.className = "config-msg err";
    msg.textContent = "请同时填写 Project URL 和 anon key。";
    return;
  }
  if (!/^https?:\/\/.+/.test(url)) {
    msg.className = "config-msg err";
    msg.textContent = "Project URL 格式不正确，应以 https:// 开头。";
    return;
  }

  msg.className = "config-msg";
  msg.textContent = "正在连接 Supabase…";

  // 立即用输入值测试连接
  let client = null;
  try {
    client = window.supabase.createClient(url, key);
    const { error } = await client.from("projects").select("id").limit(1);
    if (error) throw error;
  } catch (e) {
    msg.className = "config-msg err";
    const m = String(e && e.message || e);
    if (m.includes("does not exist") || m.includes("schema cache") || m.includes("relation")) {
      msg.textContent = "连接成功，但未找到 projects 表。请先在 Supabase 的 SQL Editor 中运行 supabase/schema.sql 建表。";
    } else {
      msg.textContent = "连接失败：" + m + "。请检查 URL 与 anon key 是否正确。";
    }
    return;
  }

  // 连接成功：保存到本机并切换为云端模式
  localStorage.setItem(LS_CLOUD_KEY, JSON.stringify({ url, key }));
  CFG = { url, key };
  HAS_SUPABASE = true;
  sb = client;
  msg.className = "config-msg ok";
  msg.textContent = "连接成功，正在切换为云协作模式…";

  // 若本地有数据而云端为空，提示是否导入
  const localData = projects.slice();
  await DB.load();
  if (projects.length === 0 && localData.length > 0) {
    if (confirm(`云端暂无数据，是否把本地已有的 ${localData.length} 条项目导入云端？`)) {
      for (const p of localData) {
        const payload = { ...p };
        delete payload.id; delete payload.created_at; delete payload.updated_at;
        await DB.insert(payload);
      }
      await DB.load();
    }
  }

  DB.subscribe();
  document.getElementById("sync-status").classList.add("online");
  document.getElementById("sync-text").textContent = "云协作已连接";
  closeModal("modal-config");
  toast("云协作已启用，数据已同步");
  renderAll();
}

function clearCloudConfig() {
  if (!confirm("确定清除云端配置？将回到本地模式（云端数据不会被删除）。")) return;
  localStorage.removeItem(LS_CLOUD_KEY);
  CFG = loadCloudConfig();
  HAS_SUPABASE = !!(CFG.url && CFG.key);
  sb = null;
  document.getElementById("sync-status").classList.remove("online");
  document.getElementById("sync-text").textContent = "本地模式";
  closeModal("modal-config");
  DB.load().then(() => { renderAll(); toast("已切换到本地模式"); });
}

/* ---------------- 初始化 ---------------- */
async function init() {
  fillSelectOptions();
  bindEvents();
  await DB.init();
  await RES.load();
  // 演示数据（仅本地模式且无数据时，方便首次打开即有内容可看）
  if (!sb && projects.length === 0) seedDemo();
  if (!sb && resources.length === 0) seedDemoResources();
  switchView("dashboard");
  hideBoot();
  // 处理 URL hash
  window.addEventListener("hashchange", () => {
    const h = location.hash.replace("#", "");
    if (VIEW_TITLES[h]) switchView(h);
  });
  const h = location.hash.replace("#", "");
  if (VIEW_TITLES[h]) switchView(h);
}

/* 隐藏首屏加载提示 */
function hideBoot() {
  const b = document.getElementById("boot");
  if (!b) return;
  b.classList.add("hide");
  setTimeout(() => { if (b && b.parentNode) b.parentNode.removeChild(b); }, 350);
}

function seedDemo() {
  const base = Date.now();
  const mk = (i, o) => ({ id: "demo-" + i, created_at: new Date(base - i * 40 * 86400000).toISOString(), updated_at: new Date(base - i*3600000).toISOString(), ...o });
  projects = [
    mk(1, { project_name: "某省电网2026年度产品碳足迹认证服务采购", tender_no: "ZB-2026-0118", tenderer: "国家电网XX省电力公司", agency: "XX招标代理有限公司", category: "产品碳足迹认证/核算", region: "江苏", budget: 380, deadline: new Date(base+5*86400000).toISOString(), open_time: new Date(base+6*86400000).toISOString(), evaluation_method: "综合评分法", green_qualification: true, qualification: "需具备CNAS/CMA相关资质及碳足迹认证业绩", our_match: 85, decision: "投", decision_reason: "资质与业绩均满足，客户关系良好", decision_score: 8.2, dim_qualification: 9, dim_experience: 8, dim_price: 8, dim_relation: 9, dim_resource: 8, dim_competition: 7, owner: "张三", status: "已报名", result: null }),
    mk(2, { project_name: "某园区零碳工厂评价与碳管理咨询项目", tender_no: "CG-2026-0092", tenderer: "XX工业园区管委会", agency: "XX咨询招标公司", category: "零碳/近零碳园区", region: "浙江", budget: 520, deadline: new Date(base-10*86400000).toISOString(), open_time: new Date(base-9*86400000).toISOString(), evaluation_method: "综合评分法", green_qualification: true, our_match: 70, decision: "投", decision_reason: "市场潜力大，进入该园区市场", decision_score: 7.6, dim_qualification: 7, dim_experience: 8, dim_price: 7, dim_relation: 8, dim_resource: 8, dim_competition: 6, owner: "李四", status: "已定标", result: "中标", win_amount: 498, our_price: 495, winner: "我方公司", competitor: "XX环保、XX认证", review_note: "技术方案差异化明显，报价略低成功中标" }),
    mk(3, { project_name: "某制造企业组织级碳排放核算与核查服务", tender_no: "XJ-2026-0033", tenderer: "XX钢铁集团", agency: "XX采购中心", category: "组织碳排放核算/核查", region: "河北", budget: 260, deadline: new Date(base-20*86400000).toISOString(), open_time: new Date(base-19*86400000).toISOString(), evaluation_method: "最低价中标", green_qualification: true, our_match: 60, decision: "投", decision_reason: "尝试进入钢铁行业", decision_score: 6.4, dim_qualification: 7, dim_experience: 5, dim_price: 6, dim_relation: 6, dim_resource: 7, dim_competition: 5, owner: "张三", status: "已定标", result: "未中标", our_price: 288, winner: "XX低碳研究院", competitor: "XX低碳研究院、XX环保", lose_reason: "价格偏高", lose_detail: "最低价中标，我方报价高于中标方约12%", review_note: "最低价项目需严格控制成本，后续同类项目报价下调10%以上" }),
    mk(4, { project_name: "双碳数字化管理平台开发项目", tender_no: "XX-2026-0156", tenderer: "XX市发改委", agency: "XX政府采购中心", category: "碳足迹管理平台/数字化", region: "广东", budget: 1500, deadline: new Date(base+15*86400000).toISOString(), open_time: new Date(base+16*86400000).toISOString(), evaluation_method: "综合评分法", green_qualification: false, our_match: 40, decision: "观望", decision_reason: "平台开发非我司强项，需评估分包", owner: "王五", status: "待评估", result: null }),
    mk(5, { project_name: "绿色供应链管理体系建设咨询", tender_no: "GY-2026-0088", tenderer: "XX汽车集团", agency: "XX招标公司", category: "绿色供应链管理", region: "上海", budget: 450, deadline: new Date(base-30*86400000).toISOString(), open_time: new Date(base-29*86400000).toISOString(), evaluation_method: "综合评分法", green_qualification: true, our_match: 75, decision: "投", decision_reason: "业务契合度高", decision_score: 7.8, dim_qualification: 8, dim_experience: 7, dim_price: 8, dim_relation: 8, dim_resource: 8, dim_competition: 7, owner: "李四", status: "已定标", result: "未中标", our_price: 460, winner: "XX咨询集团", competitor: "XX咨询集团", lose_reason: "技术方案得分低", lose_detail: "技术方案对供应链数字化部分覆盖不足", review_note: "加强供应链数字化案例积累，补齐IT能力短板" }),
    mk(6, { project_name: "碳资产管理及碳交易咨询服务", tender_no: "TZ-2026-0041", tenderer: "XX能源集团", agency: "XX国际招标", category: "碳资产管理/碳交易", region: "北京", budget: 800, deadline: new Date(base+25*86400000).toISOString(), open_time: new Date(base+26*86400000).toISOString(), evaluation_method: "综合评分法", green_qualification: true, our_match: 50, decision: null, owner: "王五", status: "待评估", result: null }),
  ];
  localStorage.setItem(LS_KEY, JSON.stringify(projects));
}

function seedDemoResources() {
  const base = Date.now();
  const mk = (i, o) => ({ id: "res-demo-" + i, created_at: new Date(base - i * 6 * 3600000).toISOString(), updated_at: new Date(base - i * 6 * 3600000).toISOString(), ...o });
  resources = [
    mk(1, { title: "中国政府采购网", category: "招投标平台", url: "https://www.ccgp.gov.cn/", account: "", password: "", note: "财政部指定政府采购信息发布平台，可检索全国政府采购公告（示例资料）", owner: "张三" }),
    mk(2, { title: "全国公共资源交易平台", category: "招投标平台", url: "https://www.ggzy.gov.cn/", account: "", password: "", note: "汇聚各省市公共资源交易信息，按地区筛选招标公告（示例资料）", owner: "张三" }),
    mk(3, { title: "某省公共资源交易中心（示例账号）", category: "招投标平台", url: "https://www.example.gov.cn/", account: "tilva_bid01", password: "Tilva@2026", note: "用于某省平台投标报名，密码每 90 天更换一次（示例，请替换为真实信息）", owner: "李四" }),
  ];
  localStorage.setItem(LS_RES_KEY, JSON.stringify(resources));
}

init().catch(e => {
  console.error("初始化失败", e);
  const m = document.getElementById("boot-msg");
  if (m) m.textContent = "加载出错，请刷新页面重试";
  setTimeout(hideBoot, 1500);
});
// 兜底：无论初始化是否成功，8 秒后都移除加载层，避免一直卡住
setTimeout(hideBoot, 8000);
