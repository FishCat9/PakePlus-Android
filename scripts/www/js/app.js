/* CineBook 纯前端应用：本地 IndexedDB + PWA，不依赖后端或构建工具。 */
(function () {
  "use strict";

  const CATEGORIES = [
    { id: "movie", name: "电影", hint: "光影与故事", index: "01" },
    { id: "series", name: "电视剧", hint: "一集一集慢慢看", index: "02" },
    { id: "anime", name: "动漫", hint: "想象与线条", index: "03" },
    { id: "comic", name: "漫画", hint: "格子与分镜", index: "04" },
    { id: "novel", name: "书籍", hint: "纸页与想象", index: "05" }
  ];
  const CATEGORY_MAP = Object.fromEntries(CATEGORIES.map((item) => [item.id, item]));
  const CATEGORY_IDS = CATEGORIES.map((item) => item.id);

  const SUBCATEGORY_GROUPS = [
    {
      id: "screen",
      name: "影视组",
      hint: "电影与电视剧共用",
      categories: ["movie", "series"],
      defaultCategory: "movie"
    },
    {
      id: "text-anime",
      name: "文字动漫组",
      hint: "书籍、漫画与动漫共用",
      categories: ["novel", "comic", "anime"],
      defaultCategory: "novel"
    }
  ];
  const SUBCATEGORY_GROUP_MAP = Object.fromEntries(SUBCATEGORY_GROUPS.map((item) => [item.id, item]));
  const STATUS_OPTIONS = ["想看", "在看", "看完", "弃番"];
  const LEGACY_CATEGORY_ALIASES = new Map([["\u5c0f\u8bf4", "novel"], ["书籍", "novel"]]);
  const HIGHLIGHT_COLORS = ["", "#e7eee9", "#f3e8b6", "#f0d7d7", "#d9e7f1"];
  /* 详细评价的结构化段落：8 段，其中 6 段进入六角图。angle 为图上的角度（0=右，顺时针向下）。 */
  const REVIEW_SECTIONS = [
    { id: "summary", emoji: "📝", name: "梗概", axis: false },
    { id: "plot", emoji: "🎬", name: "剧情", axis: true, angle: -60 },
    { id: "pacing", emoji: "🪄", name: "节奏", axis: true, angle: 0 },
    { id: "character", emoji: "💡", name: "人物", axis: true, angle: 60 },
    { id: "visual", emoji: "🖼️", name: "画面", axis: true, angle: 120 },
    { id: "emotion", emoji: "📈", name: "情绪", axis: true, angle: 180 },
    { id: "complete", emoji: "🧩", name: "完整", axis: true, angle: -120 },
    { id: "flaw", emoji: "🤧", name: "缺陷", axis: false }
  ];
  const REVIEW_SECTION_MAP = Object.fromEntries(REVIEW_SECTIONS.map((item) => [item.id, item]));
  const AXIS_SECTIONS = REVIEW_SECTIONS.filter((item) => item.axis);
  const SKIM_TYPE_OPTIONS = [
    { id: "book", name: "书籍", category: "novel" },
    { id: "movie", name: "电影", category: "movie" },
    { id: "tv", name: "电视剧", category: "series" },
    { id: "anime", name: "动漫", category: "anime" }
  ];

  const state = {
    entries: [],
    subcategories: [],
    excerpts: [],
    skim: [],
    unassignedExcerpts: [],
    assetsById: new Map(),
    assetUrls: new Map(),
    formAssets: new Map(),
    searchQuery: "",
    searchTimer: null,
    categoryFilter: "all",
    sortBy: "watch-desc",
    storagePersisted: false,
    storageEstimate: null,
    lastBackupAt: null,
    backupRecords: [],
    pendingDeleteSubcategory: null,
    nameModalCallback: null,
    datePickerTarget: "",
    datePickerValue: "",
    newEntryCategory: "",
    newEntryDraft: null,
    tmdbBaseUrl: "",
    bgmBaseUrl: "",
    neoBaseUrl: "",
    nameFormat: "zh",
    neoBase: "",
    searchSource: "bangumi",
    searchResults: [],
    subOrderGroup: "",
    excerptAdding: false,
    excerptEditingId: null,
    excerptImageId: null,
    pendingDeleteExcerptId: null,
    scrollTarget: "",
    skimAdding: false,
    skimEditingId: null,
    skimExpandedId: null,
    skimMenuId: null,
    pendingDeleteSkimId: null,
    busy: false,
    cleanupRunning: false,
    route: parseRoute()
  };

  function parseRoute() {
    const raw = (location.hash || "#/").replace(/^#/, "");
    const parts = raw.split("/").filter(Boolean);
    if (!parts.length) return { name: "home" };
    if (parts[0] === "category" && parts[1]) return { name: "category", category: parts[1] };
    if (parts[0] === "entry" && parts[1]) return { name: "entry", id: parts[1] };
    if (parts[0] === "edit" && parts[1]) return { name: "edit", id: parts[1] };
    if (parts[0] === "new") return { name: "new" };
    if (parts[0] === "settings") return { name: "settings" };
    if (parts[0] === "skim") return { name: "skim" };
    if (["author", "series"].includes(parts[0]) && parts[1]) {
      const rawValue = parts.slice(1).join("/");
      let value = rawValue;
      try { value = decodeURIComponent(rawValue); } catch (error) { console.warn("聚合页参数解码失败", error); }
      return { name: "collection", collection: parts[0], value };
    }
    return { name: "home" };
  }

  function go(path, replace = false) {
    const next = path === "home" ? "#/" : `#${path.startsWith("/") ? path : `/${path}`}`;
    if (location.hash === next) {
      renderRoute();
      return;
    }
    if (replace) {
      history.replaceState(null, "", next);
      renderRoute();
      return;
    }
    location.hash = next;
  }

  function uid(prefix = "id") {
    if (window.crypto && typeof crypto.randomUUID === "function") return `${prefix}-${crypto.randomUUID()}`;
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[char]));
  }

  function escapeAttr(value) {
    return escapeHtml(value).replace(/`/g, "&#96;");
  }

  function formatDate(value, withTime = false) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "—";
    const options = withTime
      ? { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }
      : { year: "numeric", month: "short", day: "numeric" };
    return new Intl.DateTimeFormat("zh-CN", options).format(date);
  }

  function detailValue(value) {
    const clean = String(value ?? "").trim();
    return clean ? escapeHtml(clean) : `<span class="detail-empty">/</span>`;
  }

  function detailDateValue(value) {
    const text = formatDatePrecision(value);
    return text ? escapeHtml(text) : `<span class="detail-empty">/</span>`;
  }

  function splitDatePrecision(value) {
    const raw = String(value ?? "").trim();
    if (!raw) return { year: "", month: "", day: "" };
    const normalized = raw.replace(/年|月/g, "-").replace(/日/g, "").replace(/[./]/g, "-");
    const parts = normalized.split("-").map((part) => part.trim()).filter(Boolean);
    const year = parts[0] && /^\d{4}$/.test(parts[0]) ? parts[0] : "";
    const month = year && parts[1] && /^\d{1,2}$/.test(parts[1])
      ? String(clamp(parts[1], 1, 12)).padStart(2, "0")
      : "";
    const day = month && parts[2] && /^\d{1,2}$/.test(parts[2])
      ? String(clamp(parts[2], 1, 31)).padStart(2, "0")
      : "";
    return { year, month, day };
  }

  function buildDatePrecision(year, month, day) {
    if (!year) return "";
    if (!month) return year;
    if (!day) return `${year}-${month}`;
    return `${year}-${month}-${day}`;
  }

  function formatDatePrecision(value) {
    const parts = splitDatePrecision(value);
    if (!parts.year) return String(value ?? "").trim();
    if (!parts.month) return `${parts.year}年`;
    if (!parts.day) return `${parts.year}年${Number(parts.month)}月`;
    return `${parts.year}年${Number(parts.month)}月${Number(parts.day)}日`;
  }

  function daysInMonth(year, month) {
    return new Date(Number(year), Number(month), 0).getDate();
  }

  /* 日期字段：不再有“精确到年/月/日”下拉，精度由点选到哪一级决定。 */
  function dateFieldMarkup(prefix, value, hint) {
    const clean = String(value || "").trim();
    return `
      <div class="date-field" data-date-field="${escapeAttr(prefix)}">
        <input type="hidden" id="${prefix}-value" value="${escapeAttr(clean)}">
        <div class="date-row">
          <button class="button date-trigger" type="button" data-action="open-date-picker" data-target="${escapeAttr(prefix)}">
            <span class="date-trigger-text">${clean ? escapeHtml(formatDatePrecision(clean)) : "选择日期"}</span>
          </button>
          ${clean ? `<button class="date-clear" type="button" data-action="clear-date" data-target="${escapeAttr(prefix)}">清除</button>` : ""}
        </div>
        <p class="field-note">${escapeHtml(hint || "点年份即精确到年，点月份精确到月，点日期精确到日")}</p>
      </div>
    `;
  }

  function readDateValue(prefix) {
    return document.querySelector(`#${prefix}-value`)?.value || "";
  }

  function refreshDateField(prefix) {
    const field = document.querySelector(`[data-date-field="${prefix}"]`);
    const input = document.querySelector(`#${prefix}-value`);
    if (!field || !input) return;
    const clean = input.value || "";
    const text = field.querySelector(".date-trigger-text");
    if (text) text.textContent = clean ? formatDatePrecision(clean) : "选择日期";
    const row = field.querySelector(".date-row");
    let clearButton = row?.querySelector("[data-action='clear-date']");
    if (clean && row && !clearButton) {
      clearButton = document.createElement("button");
      clearButton.type = "button";
      clearButton.className = "date-clear";
      clearButton.dataset.action = "clear-date";
      clearButton.dataset.target = prefix;
      clearButton.textContent = "清除";
      row.appendChild(clearButton);
    } else if (!clean && clearButton) {
      clearButton.remove();
    }
  }

  function datePickerPrecisionText(parts) {
    if (parts.day) return "精确到日";
    if (parts.month) return "精确到月";
    if (parts.year) return "精确到年";
    return "尚未选择";
  }

  function datePickerMarkup() {
    const value = state.datePickerValue || "";
    const parts = splitDatePrecision(value);
    const currentYear = new Date().getFullYear();
    const years = [];
    for (let year = currentYear + 5; year >= 1900; year -= 1) years.push(String(year));
    const months = Array.from({ length: 12 }, (_, index) => String(index + 1).padStart(2, "0"));
    const days = parts.year && parts.month
      ? Array.from({ length: daysInMonth(parts.year, parts.month) }, (_, index) => String(index + 1).padStart(2, "0"))
      : [];
    return `
      <h2>选择日期</h2>
      <p class="dp-summary">
        <span>${value ? escapeHtml(formatDatePrecision(value)) : "尚未选择"}</span>
        <span class="dp-precision">${datePickerPrecisionText(parts)}</span>
      </p>
      <div class="dp-body">
        <div class="dp-section">
          <span class="dp-label">年份</span>
          <div class="dp-grid dp-years">
            ${years.map((year) => `<button class="dp-cell ${parts.year === year ? "active" : ""}" type="button" data-action="dp-year" data-value="${year}">${year}</button>`).join("")}
          </div>
        </div>
        <div class="dp-section">
          <span class="dp-label">月份</span>
          ${parts.year
            ? `<div class="dp-grid dp-months">${months.map((month) => `<button class="dp-cell ${parts.month === month ? "active" : ""}" type="button" data-action="dp-month" data-value="${month}">${Number(month)} 月</button>`).join("")}</div>`
            : `<p class="dp-hint">先选年份</p>`}
        </div>
        <div class="dp-section">
          <span class="dp-label">日期</span>
          ${days.length
            ? `<div class="dp-grid dp-days">${days.map((day) => `<button class="dp-cell ${parts.day === day ? "active" : ""}" type="button" data-action="dp-day" data-value="${day}">${Number(day)}</button>`).join("")}</div>`
            : `<p class="dp-hint">先选月份（只到年或只到月也可以直接点完成）</p>`}
        </div>
      </div>
      <div class="modal-actions">
        <button class="button subtle" type="button" data-action="dp-clear">清除</button>
        <button class="button primary" type="button" data-action="dp-confirm">完成</button>
      </div>
    `;
  }

  function renderDatePickerModal() {
    const body = document.querySelector(".dp-body");
    const scrollTop = body ? body.scrollTop : 0;
    openModal(datePickerMarkup());
    const nextBody = document.querySelector(".dp-body");
    if (nextBody) nextBody.scrollTop = scrollTop;
  }

  function openDatePicker(target) {
    state.datePickerTarget = target;
    state.datePickerValue = readDateValue(target);
    renderDatePickerModal();
  }

  function commitDatePicker() {
    const target = state.datePickerTarget;
    if (!target) return closeModal();
    const input = document.querySelector(`#${target}-value`);
    if (input) input.value = state.datePickerValue || "";
    refreshDateField(target);
    closeModal();
  }


  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, Number(value) || 0));
  }

  function categoryLabel(id) {
    return CATEGORY_MAP[id]?.name || "未分类";
  }

  function categoryGroupId(categoryId) {
    return SUBCATEGORY_GROUPS.find((group) => group.categories.includes(categoryId))?.id || "screen";
  }

  function getSubcategoryGroup(idOrCategory) {
    return SUBCATEGORY_GROUP_MAP[idOrCategory] || SUBCATEGORY_GROUP_MAP[categoryGroupId(idOrCategory)] || SUBCATEGORY_GROUPS[0];
  }

  function subcategoryOrderValue(item) {
    const value = Number(item.sortOrder);
    return Number.isFinite(value) ? value : Number.MAX_SAFE_INTEGER;
  }

  function subcategoriesForGroup(groupId) {
    const group = getSubcategoryGroup(groupId).id;
    return state.subcategories
      .filter((item) => getSubcategoryGroup(item.group || item.category).id === group)
      .sort((a, b) => (subcategoryOrderValue(a) - subcategoryOrderValue(b)) || a.createdAt.localeCompare(b.createdAt));
  }

  function subcategoriesForCategory(categoryId) {
    return subcategoriesForGroup(categoryGroupId(categoryId));
  }

  function getSubcategory(id) {
    return state.subcategories.find((item) => item.id === id) || null;
  }


  function categoryKey(value, fallback = "movie") {
    const clean = String(value ?? "").trim();
    if (CATEGORY_MAP[clean]) return clean;
    return LEGACY_CATEGORY_ALIASES.get(clean) || fallback;
  }

  function todayDateValue() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  }

  function normalizeExcerpt(item) {
    const source = item || {};
    return {
      id: String(source.id || uid("excerpt")),
      entryId: source.entryId ? String(source.entryId) : null,
      text: String(source.text || ""),
      imageId: source.imageId ? String(source.imageId) : null,
      highlight: String(source.highlight || ""),
      thought: String(source.thought || ""),
      chapter: String(source.chapter || ""),
      location: String(source.location || ""),
      date: /^\d{4}-\d{2}-\d{2}$/.test(String(source.date || "")) ? String(source.date) : "",
      createdAt: source.createdAt || new Date().toISOString(),
      updatedAt: source.updatedAt || source.createdAt || new Date().toISOString()
    };
  }

  function normalizeSkim(item) {
    const source = item || {};
    return {
      id: String(source.id || uid("skim")),
      title: String(source.title || ""),
      type: SKIM_TYPE_OPTIONS.some((option) => option.id === source.type) ? source.type : "book",
      author: String(source.author || ""),
      thought: String(source.thought || ""),
      date: /^\d{4}-\d{2}-\d{2}$/.test(String(source.date || "")) ? String(source.date) : todayDateValue(),
      createdAt: source.createdAt || new Date().toISOString()
    };
  }

  function normalizeSubcategory(item) {
    const source = item || {};
    const group = SUBCATEGORY_GROUP_MAP[source.group]
      ? source.group
      : categoryGroupId(source.category);
    const groupConfig = getSubcategoryGroup(group);
    return {
      id: String(source.id || uid("sub")),
      group,
      category: categoryKey(source.category, groupConfig.defaultCategory),
      name: String(source.name || "未命名子分类"),
      sortOrder: Number.isFinite(Number(source.sortOrder)) ? Number(source.sortOrder) : null,
      createdAt: source.createdAt || new Date().toISOString()
    };
  }

  function normalizeDimScores(source) {
    const raw = source && typeof source === "object" ? source : {};
    const scores = {};
    AXIS_SECTIONS.forEach((axis) => {
      const value = Number(raw[axis.id]);
      scores[axis.id] = Number.isFinite(value) ? Math.round(clamp(value, 0, 5) * 10) / 10 : 0;
    });
    return scores;
  }

  function normalizeEntry(item) {
    const source = item || {};
    const legacyIds = source.subcategory ? [String(source.subcategory)] : [];
    const rawIds = Array.isArray(source.subcategoryIds) ? source.subcategoryIds : legacyIds;
    const subcategoryIds = Array.from(new Set(rawIds.filter(Boolean).map(String)));
    const linkedSubcategory = subcategoryIds.length ? getSubcategory(subcategoryIds[0]) : null;
    return {
      ...source,
      id: String(source.id || uid("entry")),
      category: categoryKey(source.category, linkedSubcategory?.category || "movie"),
      subcategoryIds,
      title: String(source.title || "未命名作品"),
      alias: String(source.alias || ""),
      author: String(source.author || ""),
      country: String(source.country || ""),
      releaseDate: String(source.releaseDate || ""),
      watchDate: String(source.watchDate || ""),
      progress: String(source.progress || ""),
      status: STATUS_OPTIONS.includes(source.status) ? source.status : "",
      isCasual: source.isCasual === true,
      series: String(source.series || ""),
      coverImageId: source.coverImageId || null,
      rating: Math.round(clamp(source.rating, 0, 5) * 10) / 10,
      summary: String(source.summary || ""),
      leadRole: String(source.leadRole || ""),
      supportRole: String(source.supportRole || ""),
      dimScores: normalizeDimScores(source.dimScores),
      detailHtml: String(source.detailHtml || ""),
      reviewImageIds: Array.isArray(source.reviewImageIds) ? source.reviewImageIds.filter(Boolean) : [],
      createdAt: source.createdAt || new Date().toISOString(),
      updatedAt: source.updatedAt || source.createdAt || new Date().toISOString()
    };
  }

  function icon(name) {
    const common = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"';
    const paths = {
      home: `<svg ${common}><path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z"/><path d="M9 21v-7h6v7"/></svg>`,
      plus: `<svg ${common}><path d="M12 5v14M5 12h14"/></svg>`,
      settings: `<svg ${common}><path d="M12 15.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4Z"/><path d="m19.4 15 .1.1a1.8 1.8 0 0 1-2.5 2.5l-.1-.1a1.8 1.8 0 0 0-3 .8v.2a1.8 1.8 0 0 1-3.6 0v-.2a1.8 1.8 0 0 0-3-.8l-.1.1a1.8 1.8 0 1 1-2.5-2.5l.1-.1a1.8 1.8 0 0 0-.8-3h-.2a1.8 1.8 0 0 1 0-3.6H4a1.8 1.8 0 0 0 .8-3l-.1-.1a1.8 1.8 0 1 1 2.5-2.5l.1.1a1.8 1.8 0 0 0 3-.8V4a1.8 1.8 0 0 1 3.6 0v.2a1.8 1.8 0 0 0 3 .8l.1-.1a1.8 1.8 0 1 1 2.5 2.5l-.1.1a1.8 1.8 0 0 0 .8 3h.2a1.8 1.8 0 0 1 0 3.6h-.2a1.8 1.8 0 0 0-.8 3Z"/></svg>`,
      search: `<svg ${common}><circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 5 5"/></svg>`,
      more: `<svg ${common}><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></svg>`,
      edit: `<svg ${common}><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z"/></svg>`,
      trash: `<svg ${common}><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>`,
      download: `<svg ${common}><path d="M12 3v12M7 10l5 5 5-5M5 21h14"/></svg>`,
      upload: `<svg ${common}><path d="M12 16V4M7 9l5-5 5 5M5 20h14"/></svg>`,
      folder: `<svg ${common}><path d="M3 6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>`,
      shield: `<svg ${common}><path d="M12 3 20 6v5c0 5-3.4 8.6-8 10-4.6-1.4-8-5-8-10V6Z"/><path d="m8.5 12 2.2 2.2 4.8-5"/></svg>`,
      arrowLeft: `<svg ${common}><path d="M19 12H5M12 19l-7-7 7-7"/></svg>`,
      save: `<svg ${common}><path d="M5 4h12l2 2v14H5Z"/><path d="M8 4v5h8V4M8 20v-6h8v6"/></svg>`,
      image: `<svg ${common}><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9" r="1.5"/><path d="m21 15-4-4L6 20"/></svg>`,
      close: `<svg ${common}><path d="m6 6 12 12M18 6 6 18"/></svg>`,
      check: `<svg ${common}><path d="m5 12 4 4L19 6"/></svg>`
    };
    return paths[name] || "";
  }

  function hydrateIcons(root = document) {
    root.querySelectorAll("[data-icon]").forEach((element) => {
      element.innerHTML = icon(element.dataset.icon);
    });
    document.querySelectorAll(".top-actions .icon-button").forEach((button, index) => {
      if (!button.innerHTML.trim()) button.innerHTML = icon(["home", "plus", "settings"][index] || "home");
    });
  }

  function renderStars(rating, compact = false) {
    const value = clamp(rating, 0, 5);
    const stars = Array.from({ length: 5 }, (_, index) => {
      const fill = clamp((value - index) * 100, 0, 100);
      return `<span class="star" aria-hidden="true"><span>★</span><span class="fill" style="width:${fill}%">★</span></span>`;
    }).join("");
    return `<span class="stars${compact ? " compact" : ""}" aria-label="评分 ${value} / 5">${stars}</span>`;
  }

  function coverMarkup(entry, detail = false) {
    const assetId = entry.coverImageId;
    const asset = state.assetsById.get(assetId);
    if (asset) return `<img src="${escapeAttr(assetUrl(assetId))}" alt="${escapeAttr(entry.title || "封面图")}" loading="lazy">`;
    const remote = String(entry.coverUrl || "").trim();
    if (remote) {
      return `<img class="cover-remote" src="${escapeAttr(remote)}" alt="${escapeAttr(entry.title || "封面图")}" loading="lazy" referrerpolicy="no-referrer" onerror="this.parentNode.classList.add('cover-remote-failed');this.remove()">`;
    }
    return `<div class="cover-placeholder"><span>${detail ? "NO COVER" : "无封面"}</span></div>`;
  }

  function assetUrl(assetId) {
    if (!assetId) return "";
    if (state.assetUrls.has(assetId)) return state.assetUrls.get(assetId);
    const asset = state.assetsById.get(assetId);
    if (!asset || !asset.blob) return "";
    const url = URL.createObjectURL(asset.blob);
    state.assetUrls.set(assetId, url);
    return url;
  }

  function sanitizeRichHtml(html) {
    const doc = new DOMParser().parseFromString(`<body>${html || ""}</body>`, "text/html");
    doc.querySelectorAll("script,style,iframe,object,embed,link,meta,form,input,button,textarea,select").forEach((node) => node.remove());
    doc.querySelectorAll("*").forEach((node) => {
      Array.from(node.attributes).forEach((attribute) => {
        const name = attribute.name.toLowerCase();
        const value = attribute.value.trim().toLowerCase();
        if (name.startsWith("on") || name === "srcset" || name === "formaction" || value.startsWith("javascript:")) node.removeAttribute(attribute.name);
      });
    });
    return doc.body.innerHTML;
  }

  function reviewHtmlForView(html) {
    const doc = new DOMParser().parseFromString(`<body>${html || ""}</body>`, "text/html");
    doc.querySelectorAll("img[data-cinebook-image]").forEach((image) => {
      const id = image.getAttribute("data-cinebook-image");
      const url = assetUrl(id);
      if (url) image.setAttribute("src", url);
      else image.removeAttribute("src");
      image.removeAttribute("contenteditable");
    });
    return doc.body.innerHTML;
  }

  function collectAssetIds(entry) {
    const ids = [];
    if (entry?.coverImageId) ids.push(entry.coverImageId);
    const doc = new DOMParser().parseFromString(`<body>${entry?.detailHtml || ""}</body>`, "text/html");
    doc.querySelectorAll("img[data-cinebook-image]").forEach((image) => ids.push(image.dataset.cinebookImage));
    return Array.from(new Set(ids.filter(Boolean)));
  }

  function assetPath(asset) {
    return `images/${asset.filename || `${asset.id}.bin`}`;
  }

  function exportDetailHtml(entry, assetPathById) {
    const doc = new DOMParser().parseFromString(`<body>${entry.detailHtml || ""}</body>`, "text/html");
    doc.querySelectorAll("img[data-cinebook-image]").forEach((image) => {
      const path = assetPathById.get(image.dataset.cinebookImage);
      if (!path) {
        image.remove();
        return;
      }
      image.setAttribute("src", path);
      image.removeAttribute("data-cinebook-image");
      image.removeAttribute("contenteditable");
    });
    return doc.body.innerHTML;
  }

  function importedDetailHtml(html, assetIdByPath) {
    const doc = new DOMParser().parseFromString(`<body>${html || ""}</body>`, "text/html");
    const usedIds = [];
    doc.querySelectorAll("img").forEach((image) => {
      const src = (image.getAttribute("src") || "").replace(/^\.\//, "");
      const assetId = assetIdByPath.get(src);
      if (!assetId) {
        image.remove();
        return;
      }
      image.setAttribute("data-cinebook-image", assetId);
      image.removeAttribute("src");
      usedIds.push(assetId);
    });
    return { html: sanitizeRichHtml(doc.body.innerHTML), usedIds: Array.from(new Set(usedIds)) };
  }

  async function loadData() {
    state.subcategories = (await DB.getAll(DB.STORES.subcategories)).map(normalizeSubcategory);
    state.entries = (await DB.getAll(DB.STORES.entries)).map(normalizeEntry);
    state.excerpts = (await DB.getAll(DB.STORES.excerpts)).map(normalizeExcerpt);
    state.unassignedExcerpts = state.excerpts.filter((item) => !item.entryId);
    state.skim = (await DB.getAll(DB.STORES.skim)).map(normalizeSkim);
    const assets = await DB.getAll(DB.STORES.assets);
    state.assetsById = new Map(assets.map((asset) => [asset.id, asset]));
    state.assetUrls.forEach((url) => URL.revokeObjectURL(url));
    state.assetUrls.clear();
  }

  async function loadMeta() {
    state.lastBackupAt = await DB.getMeta("lastBackupAt", null);
    state.backupRecords = await DB.getMeta("backupRecords", []);
    state.tmdbBaseUrl = await DB.getMeta("tmdbBaseUrl", "");
    state.bgmBaseUrl = await DB.getMeta("bgmBaseUrl", "");
    state.neoBaseUrl = await DB.getMeta("neoBaseUrl", "");
    state.nameFormat = (await DB.getMeta("nameFormat", "zh")) === "zh-en" ? "zh-en" : "zh";
    state.searchSource = await DB.getMeta("searchSource", "neodb");
    /* 旧版本把 Key 存在本机，这里清掉，之后 Key 只放在代理后端 */
    if (await DB.getMeta("tmdbApiKey", "")) await DB.remove(DB.STORES.meta, "tmdbApiKey");
  }

  function logCategoryCounts() {
    const counts = Object.fromEntries(CATEGORIES.map((category) => [
      category.id,
      state.entries.filter((entry) => entry.category === category.id).length
    ]));
    console.log("[CineBook] 分类条目数", counts);
  }

  async function refreshStorageStatus() {
    try {
      if (navigator.storage && typeof navigator.storage.persist === "function") {
        const granted = await navigator.storage.persist();
        state.storagePersisted = granted || (typeof navigator.storage.persisted === "function" ? await navigator.storage.persisted() : false);
      } else state.storagePersisted = false;
      if (navigator.storage && typeof navigator.storage.estimate === "function") state.storageEstimate = await navigator.storage.estimate();
    } catch (error) {
      console.warn("无法读取持久化存储状态", error);
      state.storagePersisted = false;
    }
  }

  function formatMegabytes(bytes) {
    const number = Math.max(0, Number(bytes) || 0);
    return `${(number / 1024 / 1024).toFixed(1)} MB`;
  }

  function cleanupNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : 0;
  }

  function readCleanupStats() {
    try {
      return {
        lastCleanupAt: localStorage.getItem("lastCleanupAt") || "",
        lastCleanupCount: cleanupNumber(localStorage.getItem("lastCleanupCount")),
        lastCleanupBytes: cleanupNumber(localStorage.getItem("lastCleanupBytes")),
        lastAutoCleanupAt: localStorage.getItem("lastAutoCleanupAt") || "",
        lastAutoCleanupCount: cleanupNumber(localStorage.getItem("lastAutoCleanupCount")),
        lastAutoCleanupBytes: cleanupNumber(localStorage.getItem("lastAutoCleanupBytes")),
        totalReclaimedBytes: cleanupNumber(localStorage.getItem("totalReclaimedBytes"))
      };
    } catch (error) {
      console.warn("无法读取清理统计", error);
      return {
        lastCleanupAt: "",
        lastCleanupCount: 0,
        lastCleanupBytes: 0,
        lastAutoCleanupAt: "",
        lastAutoCleanupCount: 0,
        lastAutoCleanupBytes: 0,
        totalReclaimedBytes: 0
      };
    }
  }

  function persistCleanupResult(result, automatic) {
    const stats = readCleanupStats();
    const totalReclaimedBytes = stats.totalReclaimedBytes + result.bytes;
    try {
      localStorage.setItem("lastCleanupAt", result.at);
      localStorage.setItem("lastCleanupCount", String(result.count));
      localStorage.setItem("lastCleanupBytes", String(result.bytes));
      localStorage.setItem("totalReclaimedBytes", String(totalReclaimedBytes));
      if (automatic) {
        localStorage.setItem("lastAutoCleanupAt", result.at);
        localStorage.setItem("lastAutoCleanupCount", String(result.count));
        localStorage.setItem("lastAutoCleanupBytes", String(result.bytes));
      }
    } catch (error) {
      console.warn("无法写入清理统计", error);
    }
  }

  function assetReferenceCounts() {
    const counts = new Map();
    state.entries.forEach((entry) => {
      collectAssetIds(entry).forEach((id) => counts.set(id, (counts.get(id) || 0) + 1));
    });
    state.excerpts.forEach((excerpt) => {
      if (excerpt.imageId) counts.set(excerpt.imageId, (counts.get(excerpt.imageId) || 0) + 1);
    });
    return counts;
  }

  async function syncAssetReferenceCounts() {
    const counts = assetReferenceCounts();
    const assets = await DB.getAll(DB.STORES.assets);
    const updates = assets.map((asset) => ({ ...asset, refCount: counts.get(asset.id) || 0 }));
    await DB.putMany(DB.STORES.assets, updates);
    updates.forEach((asset) => state.assetsById.set(asset.id, asset));
    return counts;
  }

  async function deleteUnreferencedAssets(ids) {
    const uniqueIds = Array.from(new Set((ids || []).filter(Boolean)));
    if (!uniqueIds.length) return;
    await syncAssetReferenceCounts();
    for (const id of uniqueIds) {
      const asset = await DB.get(DB.STORES.assets, id);
      if (!asset || Number(asset.refCount || 0) === 0) await DB.deleteAssets([id]);
    }
  }

  function assetBytes(record) {
    return Math.max(0, Number(record?.blob?.size || record?.size || record?.bytes || 0));
  }

  function thumbIdsFromAsset(asset) {
    const values = asset?.thumbs || asset?.thumbIds || asset?.thumbnailIds || [];
    return (Array.isArray(values) ? values : [values])
      .map((value) => typeof value === "string" ? value : value?.id)
      .filter(Boolean);
  }

  async function runOrphanImageCleanup({ automatic = false } = {}) {
    if (state.cleanupRunning || state.busy) {
      console.debug("[CineBook] 孤儿图片清理跳过：当前有任务正在运行");
      return { skipped: true, count: 0, bytes: 0 };
    }

    state.cleanupRunning = true;
    let count = 0;
    let bytes = 0;
    try {
      const assets = await DB.getAll(DB.STORES.images);
      const referenceCounts = assetReferenceCounts();
      for (const asset of assets) {
        const imageId = String(asset?.id || "");
        if (!imageId) continue;
        const storedRefCount = Number(asset?.refCount);
        const computedRefCount = referenceCounts.get(imageId) || 0;
        const refCount = Number.isFinite(storedRefCount) ? storedRefCount : computedRefCount;
        if (refCount !== 0 || computedRefCount !== 0) continue;

        const createdAt = Date.parse(asset?.createdAt || "");
        if (!Number.isFinite(createdAt) || Date.now() - createdAt <= 24 * 60 * 60 * 1000) continue;

        try {
          const assetThumbIds = thumbIdsFromAsset(asset);
          const thumbs = await DB.getThumbsForImage(imageId, assetThumbIds);
          const itemBytes = assetBytes(asset) + thumbs.reduce((sum, thumb) => sum + assetBytes(thumb), 0);
          await DB.deleteImageBundle(imageId, thumbs.map((thumb) => thumb.id).filter(Boolean).concat(assetThumbIds));
          count += 1;
          bytes += itemBytes;

          const objectUrl = state.assetUrls.get(imageId);
          if (objectUrl) URL.revokeObjectURL(objectUrl);
          state.assetUrls.delete(imageId);
          state.assetsById.delete(imageId);
        } catch (error) {
          console.warn("[CineBook] 清理孤儿图片失败", imageId, error);
        }
      }

      const result = { at: new Date().toISOString(), count, bytes };
      persistCleanupResult(result, automatic);
      return result;
    } catch (error) {
      console.warn("[CineBook] 孤儿图片清理扫描失败", error);
      return { count: 0, bytes: 0, error };
    } finally {
      state.cleanupRunning = false;
    }
  }

  async function clearTemporaryCache() {
    try {
      state.assetUrls.forEach((url) => URL.revokeObjectURL(url));
      state.assetUrls.clear();
      if (window.caches && typeof window.caches.keys === "function") {
        const cacheKeys = await window.caches.keys();
        await Promise.all(cacheKeys
          .filter((key) => key.startsWith("cinebook-temp-"))
          .map((key) => window.caches.delete(key)));
      }
      await refreshStorageStatus();
      if (state.route.name === "settings") renderRoute();
      showToast("临时缓存已清理", "success");
    } catch (error) {
      console.warn("[CineBook] 清理临时缓存失败", error);
      showToast("临时缓存清理失败", "error");
    }
  }

  function normalizedSearchText(value) {
    return String(value || "").trim().toLowerCase();
  }

  function entryMatchesSearch(entry, query) {
    const keyword = normalizedSearchText(query);
    if (!keyword) return false;
    return normalizedSearchText(entry.title).includes(keyword)
      || normalizedSearchText(entry.alias).includes(keyword);
  }

  /* 排序键归一化：只到年 → 当年 01-01；只到月 → 当月 01；到日原样。
     仅用于排序比较，显示仍按原精度，绝不补全后展示。 */
  function watchSortKey(entry) {
    const parts = splitDatePrecision(entry?.watchDate || "");
    if (!parts.year) return null;
    return `${parts.year}-${parts.month || "01"}-${parts.day || "01"}`;
  }

  function createdAtDesc(a, b) {
    return String(b.createdAt || "").localeCompare(String(a.createdAt || ""));
  }

  function sortEntries(entries) {
    const sorted = [...entries];
    const ratingSort = state.sortBy.startsWith("rating");
    const ascending = state.sortBy.endsWith("-asc");
    sorted.sort((a, b) => {
      if (ratingSort) {
        const diff = clamp(a.rating, 0, 5) - clamp(b.rating, 0, 5);
        if (diff !== 0) return ascending ? diff : -diff;
        return createdAtDesc(a, b);
      }
      const keyA = watchSortKey(a);
      const keyB = watchSortKey(b);
      if (keyA !== null && keyB !== null) {
        const compared = keyA.localeCompare(keyB);
        if (compared !== 0) return -compared;
        return createdAtDesc(a, b);
      }
      if (keyA === null && keyB === null) return createdAtDesc(a, b);
      return keyA === null ? 1 : -1;
    });
    return sorted;
  }

  function entryDisplayTitle(entry) {
    const title = String(entry?.title || "未命名作品").trim();
    const alias = String(entry?.alias || "").trim();
    return alias ? `${title} / ${alias}` : title;
  }

  function subcategoryNames(entry) {
    return (entry.subcategoryIds || []).map((id) => getSubcategory(id)?.name).filter(Boolean);
  }

  function cardTagMarkup(entry, max = 2) {
    const names = subcategoryNames(entry);
    if (!names.length) return "";
    const shown = names.slice(0, max);
    const extra = names.length - shown.length;
    return `<div class="card-tags">${shown.map((name) => `<span class="tag-chip">${escapeHtml(name)}</span>`).join("")}${extra > 0 ? `<span class="tag-chip tag-more">+${extra}</span>` : ""}</div>`;
  }

  function entryCard(entry, showCategory = false, shelf = false) {
    const names = subcategoryNames(entry);
    const label = escapeHtml(showCategory ? categoryLabel(entry.category) : (names[0] || "未分类"));
    const metaMarkup = `${showCategory ? `<span class="badge">${label}</span>` : ""}${cardTagMarkup(entry)}`;
    const extra = !showCategory && names.length > 1 ? ` +${names.length - 1}` : "";
    const title = escapeHtml(entryDisplayTitle(entry));
    const rating = `${renderStars(entry.rating, true)}<span class="rating-number">${Number(entry.rating || 0).toFixed(1)} / 5</span>`;

    if (shelf) {
      return `
        <article class="entry-card entry-card-shelf">
          <button class="card-click" type="button" data-action="open-entry" data-id="${escapeAttr(entry.id)}" aria-label="查看 ${escapeAttr(entry.title)}">
            <div class="cover shelf-cover">
              ${coverMarkup(entry)}
              ${entry.isCasual ? `<span class="casual-dot" aria-label="消遣读物"></span>` : ""}
              <span class="badge shelf-badge">${label}${extra}</span>
            </div>
            <div class="card-body shelf-card-body">
              <h3 class="card-title shelf-card-title">${title}</h3>
              <div class="rating-row shelf-rating-row">${renderStars(entry.rating, true)}</div>
              <p class="card-summary shelf-card-summary">${escapeHtml(entry.summary || "还没有写一段话总结。")}</p>
            </div>
          </button>
          <button class="more-button" type="button" data-action="open-entry-menu" data-id="${escapeAttr(entry.id)}" aria-label="更多操作">${icon("more")}</button>
        </article>
      `;
    }

    return `
      <article class="entry-card">
        <button class="card-click" type="button" data-action="open-entry" data-id="${escapeAttr(entry.id)}" aria-label="查看 ${escapeAttr(entry.title)}">
          <div class="cover">${coverMarkup(entry)}</div>
          <div class="card-body">
            ${metaMarkup ? `<div class="card-meta">${metaMarkup}</div>` : ""}
            <h3 class="card-title">${title}</h3>
            <p class="card-summary">${escapeHtml(entry.summary || "还没有写一段话总结。")}</p>
            <div class="rating-row">${rating}</div>
          </div>
        </button>
        <button class="more-button" type="button" data-action="open-entry-menu" data-id="${escapeAttr(entry.id)}" aria-label="更多操作">${icon("more")}</button>
      </article>
    `;
  }

  function renderEntryGrid(entries, showCategory = false, layout = "card") {
    if (!entries.length) return `<div class="empty-state"><strong>这里还没有作品</strong><span>点击右上角的“＋”，记录第一部作品。</span></div>`;
    const shelf = layout === "shelf";
    return `<div class="entry-grid${shelf ? " shelf-grid" : ""}">${entries.map((entry) => entryCard(entry, showCategory, shelf)).join("")}</div>`;
  }

  function skimTypeOption(type) {
    return SKIM_TYPE_OPTIONS.find((option) => option.id === type) || SKIM_TYPE_OPTIONS[0];
  }

  function renderSkimBar() {
    return `
      <div class="skim-bar">
        <button class="skim-bar-main" type="button" data-action="open-skim">
          <strong>略读</strong>
          <span>${state.skim.length} 条</span>
        </button>
        <button class="skim-bar-add" type="button" data-action="add-skim" aria-label="新增略读">${icon("plus")}</button>
      </div>
    `;
  }

  function skimFormMarkup(item = null) {
    return `
      <form class="skim-form" id="skim-form">
        <div class="field">
          <label for="skim-title">标题</label>
          <input class="input" id="skim-title" type="text" maxlength="160" required value="${escapeAttr(item?.title || "")}">
        </div>
        <div class="field">
          <label for="skim-type">类型</label>
          <select class="select" id="skim-type">
            ${SKIM_TYPE_OPTIONS.map((option) => `<option value="${option.id}" ${(item?.type || "book") === option.id ? "selected" : ""}>${escapeHtml(option.name)}</option>`).join("")}
          </select>
        </div>
        <div class="field">
          <label for="skim-author">作者 <span class="hint">选填</span></label>
          <input class="input" id="skim-author" type="text" maxlength="100" value="${escapeAttr(item?.author || "")}">
        </div>
        <div class="field full">
          <label for="skim-thought">感想 <span class="hint">选填</span></label>
          <textarea class="textarea" id="skim-thought" maxlength="2000">${escapeHtml(item?.thought || "")}</textarea>
        </div>
        <div class="skim-form-actions">
          <button class="button primary" type="submit">${icon("save")} 保存</button>
          <button class="button subtle" type="button" data-action="cancel-skim-form">取消</button>
        </div>
      </form>
    `;
  }

  function skimItemMarkup(item) {
    const expanded = state.skimExpandedId === item.id;
    const menuOpen = state.skimMenuId === item.id;
    return `
      <article class="skim-item${expanded ? " is-expanded" : ""}" data-skim-id="${escapeAttr(item.id)}">
        <button class="skim-row" type="button" data-action="toggle-skim" data-id="${escapeAttr(item.id)}">
          <strong>${escapeHtml(item.title)}</strong>
          ${item.author ? `<span class="skim-author">· ${escapeHtml(item.author)}</span>` : ""}
          <span class="skim-row-end">
            <time>${escapeHtml(item.date)}</time>
            <span class="skim-category">${escapeHtml(skimTypeOption(item.type).name)}</span>
          </span>
        </button>
        ${expanded ? `
          <div class="skim-expanded">
            <button class="skim-menu-button" type="button" data-action="skim-menu" data-id="${escapeAttr(item.id)}" aria-label="略读操作">${icon("more")}</button>
            ${menuOpen ? `
              <div class="skim-menu">
                <button type="button" data-action="edit-skim" data-id="${escapeAttr(item.id)}">编辑</button>
                <button class="danger" type="button" data-action="delete-skim" data-id="${escapeAttr(item.id)}">删除</button>
                <button type="button" data-action="convert-skim" data-id="${escapeAttr(item.id)}">转为正式条目</button>
              </div>
            ` : ""}
            ${item.thought ? `<p>${escapeHtml(item.thought)}</p>` : ""}
            <div class="skim-actions">
              <button class="button subtle" type="button" data-action="edit-skim" data-id="${escapeAttr(item.id)}">编辑</button>
              <button class="button subtle" type="button" data-action="delete-skim" data-id="${escapeAttr(item.id)}">删除</button>
              <button class="button" type="button" data-action="convert-skim" data-id="${escapeAttr(item.id)}">转为正式条目</button>
            </div>
          </div>
        ` : ""}
      </article>
    `;
  }

  function renderSkimPage() {
    return `
      <button class="button subtle" type="button" data-action="go-home">${icon("arrowLeft")} 返回首页</button>
      <section class="page-header">
        <div><p class="eyebrow">SKIM / NOTES</p><h1>略读</h1><p>轻量记录一句话、一段感想，或稍后转成正式条目。</p></div>
        <button class="button primary" type="button" data-action="add-skim">${icon("plus")} 新增略读</button>
      </section>
      ${state.skimAdding ? `<section class="skim-form-card">${skimFormMarkup()}</section>` : ""}
      <section class="skim-list">
        ${state.skim.length ? state.skim.map((item) => state.skimEditingId === item.id ? `<section class="skim-form-card">${skimFormMarkup(item)}</section>` : skimItemMarkup(item)).join("") : `<div class="empty-state"><strong>还没有略读记录</strong><span>点击“新增略读”记录一条轻量内容。</span></div>`}
      </section>
    `;
  }

  async function saveSkim(itemId = "") {
    const title = document.querySelector("#skim-title")?.value.trim();
    if (!title) {
      showToast("请填写标题", "error");
      document.querySelector("#skim-title")?.focus();
      return;
    }
    const current = itemId ? state.skim.find((item) => item.id === itemId) : null;
    const item = normalizeSkim({
      ...(current || {}),
      id: current?.id || uid("skim"),
      title,
      type: document.querySelector("#skim-type")?.value || "book",
      author: document.querySelector("#skim-author")?.value.trim() || "",
      thought: document.querySelector("#skim-thought")?.value.trim() || "",
      date: current?.date || todayDateValue(),
      createdAt: current?.createdAt || new Date().toISOString()
    });
    try {
      await DB.put(DB.STORES.skim, item);
      await loadData();
      state.skimAdding = false;
      state.skimEditingId = null;
      state.skimExpandedId = item.id;
      renderRoute();
    } catch (error) {
      console.error(error);
      showToast(error.message || "略读保存失败", "error");
    }
  }

  function deleteSkim(item) {
    state.pendingDeleteSkimId = item.id;
    openModal(`
      <h2>删除这条略读？</h2>
      <p>“${escapeHtml(item.title)}”删除后无法恢复。</p>
      <div class="modal-actions"><button class="button" type="button" data-action="close-modal">取消</button><button class="button danger" type="button" data-action="confirm-delete-skim">${icon("trash")} 删除</button></div>
    `);
  }

  function convertSkim(item) {
    const type = skimTypeOption(item.type);
    state.newEntryDraft = { title: item.title, author: item.author, category: type.category };
    state.newEntryCategory = type.category;
    go("new");
  }
  function homeCategoryMarkup() {
    const counts = Object.fromEntries(CATEGORY_IDS.map((id) => [id, state.entries.filter((entry) => entry.category === id).length]));
    return `
      <div class="section-heading"><div><h2>选择一个分类</h2><p>从今天想记录的那部作品开始</p></div></div>
      <div class="category-grid">
        ${CATEGORIES.map((category) => `
          <button class="category-tile" type="button" data-action="open-category" data-category="${category.id}">
            <span class="tile-index">${category.index} / ${escapeHtml(category.hint)}</span>
            <h3>${escapeHtml(category.name)}</h3>
            <span class="tile-count">${counts[category.id] || 0} 条记录</span>
          </button>
        `).join("")}
      </div>
    `;
  }

  function managementHubMarkup() {
    return `
      <div class="section-heading">
        <div><h2>子分类管理</h2><p>一个作品可以同时挂多个子分类，筛选条就在对应一级分类页面顶部</p></div>
      </div>
      <div class="management-grid">
        ${SUBCATEGORY_GROUPS.map((group) => {
          const count = state.subcategories.filter((item) => (item.group || categoryGroupId(item.category)) === group.id).length;
          return `
            <button class="category-tile management-tile" type="button" data-action="manage-categories" data-group="${escapeAttr(group.id)}">
              <span class="tile-index">SUBCATEGORY / ${escapeHtml(group.hint)}</span>
              <h3>${escapeHtml(group.name)}</h3>
              <span class="tile-count">${count} 个子分类</span>
            </button>
          `;
        }).join("")}
      </div>
    `;
  }
  function renderHomeResults() {
    const query = state.searchQuery.trim();
    const container = document.querySelector("#home-results");
    const categoryArea = document.querySelector("#home-category-entry");
    if (!container) return;
    if (categoryArea) categoryArea.hidden = Boolean(query);
    if (query) {
      const results = sortEntries(state.entries.filter((entry) => entryMatchesSearch(entry, query)));
      container.innerHTML = `
        <div class="section-heading"><div><h2>搜索结果</h2><p>只搜索标题与别名，共 ${results.length} 条</p></div></div>
        ${results.length ? renderEntryGrid(results, true, "shelf") : `<div class="empty-state"><strong>没有找到相关作品</strong><span>换一个主标题或别名试试。</span></div>`}
      `;
    } else {
      container.innerHTML = managementHubMarkup();
    }
    hydrateIcons(container);
  }

  function renderHome() {
    return `
      <section class="hero">
        <p class="eyebrow">PERSONAL ARCHIVE / 01</p>
        <h1>把看过的作品，留在自己的节奏里。</h1>
        <p>电影、电视剧、动漫、书籍与漫画，都可以在这里留下评分、短评和完整感受。数据只保存在你的设备上。</p>
      </section>

      <div id="home-category-entry">${homeCategoryMarkup()}</div>

      ${renderSkimBar()}

      <div class="search-panel">
        <span class="search-icon" data-icon="search"></span>
        <input id="home-search" type="search" autocomplete="off" placeholder="搜索标题或别名" value="${escapeAttr(state.searchQuery)}" aria-label="搜索标题或别名">
        ${state.searchQuery ? `<button class="clear-search" type="button" data-action="clear-search" aria-label="清空搜索">${icon("close")}</button>` : ""}
      </div>

      <div id="home-results"></div>
    `;
  }

  function renderCategoryPage(categoryId) {
    const category = CATEGORY_MAP[categoryId] || CATEGORY_MAP.movie;
    const allEntries = state.entries.filter((entry) => entry.category === category.id);
    let filtered = allEntries;
    if (state.categoryFilter === "uncategorized") filtered = allEntries.filter((entry) => !entry.subcategoryIds?.length);
    else if (state.categoryFilter !== "all") filtered = allEntries.filter((entry) => (entry.subcategoryIds || []).includes(state.categoryFilter));
    filtered = sortEntries(filtered);
    const subcategories = subcategoriesForCategory(category.id);
    const ordering = state.subOrderGroup === category.id;

    return `
      <section class="page-header">
        <div>
          <p class="eyebrow">ARCHIVE / ${category.index}</p>
          <h1>${escapeHtml(category.name)}</h1>
          <p>从共用子分类中筛选，或直接记录一部${escapeHtml(category.name)}。</p>
        </div>
        <div class="toolbar-right">
          <button class="button primary" type="button" data-action="go-new" data-category="${category.id}">${icon("plus")} 新建条目</button>
        </div>
      </section>

      <div class="toolbar">
        <div class="toolbar-left">
          <div class="chip-row${ordering ? " is-ordering" : ""}" data-drag-container="subcategory" data-drag-group="${escapeAttr(category.id)}">
            <button class="chip ${state.categoryFilter === "all" ? "active" : ""}" type="button" data-action="set-filter" data-filter="all">全部 <span>${allEntries.length}</span></button>
            <button class="chip ${state.categoryFilter === "uncategorized" ? "active" : ""}" type="button" data-action="set-filter" data-filter="uncategorized">未分类</button>
            ${subcategories.map((item, index) => ordering
              ? `<div class="chip chip-order${state.categoryFilter === item.id ? " active" : ""}" data-drag-id="${escapeAttr(item.id)}"><span class="chip-grip" aria-hidden="true">⠿</span><button class="chip-order-name" type="button" data-action="set-filter" data-filter="${escapeAttr(item.id)}">${escapeHtml(item.name)}</button></div>`
              : `<button class="chip ${state.categoryFilter === item.id ? "active" : ""}" type="button" data-drag-id="${escapeAttr(item.id)}" data-action="set-filter" data-filter="${escapeAttr(item.id)}">${escapeHtml(item.name)}</button>`).join("")}
            ${subcategories.length > 1 ? `<button class="chip chip-order-toggle ${ordering ? "active" : ""}" type="button" data-action="toggle-sub-order" data-category="${category.id}">${ordering ? "完成排序" : "拖动排序"}</button>` : ""}
          </div>
        </div>
        <div class="toolbar-right">
          <label class="sr-only" for="sort-select">排序方式</label>
          <select id="sort-select" class="select-control">
            <option value="watch-desc" ${state.sortBy === "watch-desc" ? "selected" : ""}>观看时间</option>
            <option value="rating-desc" ${state.sortBy === "rating-desc" ? "selected" : ""}>评分从高到低</option>
            <option value="rating-asc" ${state.sortBy === "rating-asc" ? "selected" : ""}>评分从低到高</option>
          </select>
        </div>
      </div>

      ${filtered.length ? renderEntryGrid(filtered, false, "shelf") : `<div class="empty-state"><strong>${state.categoryFilter === "all" ? "这个分类还没有作品" : "这个筛选下还没有作品"}</strong><span>可以先新建一条记录，或换一个子分类看看。</span></div>`}
    `;
  }

  function renderCollectionPage(collection, value) {
    const cleanValue = String(value || "").trim();
    const normalizedValue = normalizedSearchText(cleanValue);
    let entries = [];
    let title = "作品集";
    let eyebrow = "COLLECTION";
    if (collection === "author") {
      title = `${cleanValue || "/"} · 作者作品集`;
      eyebrow = "AUTHOR COLLECTION";
      entries = state.entries.filter((entry) => normalizedSearchText(entry.author) === normalizedValue && normalizedValue);
    } else if (collection === "series") {
      title = `${cleanValue || "/"} · 系列作品集`;
      eyebrow = "SERIES COLLECTION";
      entries = state.entries.filter((entry) => normalizedSearchText(entry.series) === normalizedValue && normalizedValue);
    }
    entries = sortEntries(entries);
    return `
      <button class="button subtle" type="button" data-action="go-back">${icon("arrowLeft")} 返回上一页</button>
      <section class="page-header collection-header">
        <div><p class="eyebrow">${eyebrow}</p><h1>${escapeHtml(title)}</h1><p>跨电影、电视剧、动漫、书籍与漫画汇总，共 ${entries.length} 条记录。</p></div>
      </section>
      ${entries.length ? renderEntryGrid(entries, true, "shelf") : `<div class="empty-state"><strong>这个作品集还没有条目</strong><span>可以从详情页的作者或系列进入这里。</span></div>`}
    `;
  }
  function excerptsForEntry(entryId) {
    return state.excerpts
      .filter((item) => item.entryId === entryId)
      .sort((a, b) => {
        const chapter = String(a.chapter || "").localeCompare(String(b.chapter || ""), "zh-CN", { numeric: true });
        return chapter || String(a.location || "").localeCompare(String(b.location || ""), "zh-CN", { numeric: true });
      });
  }

  function excerptHighlightStyle(highlight) {
    return highlight ? ` style="background-color:${escapeAttr(highlight)}"` : "";
  }

  function excerptImagePreviewMarkup() {
    const id = state.excerptImageId;
    const asset = id ? state.assetsById.get(id) : null;
    return asset
      ? `<img src="${escapeAttr(assetUrl(id))}" alt="片段配图">`
      : `<span class="excerpt-image-empty">未选择图片</span>`;
  }

  function excerptImageActionsMarkup() {
    return `
      <button class="button" type="button" data-action="choose-excerpt-image">${icon("image")} 从相册选择</button>
      ${state.excerptImageId ? `<button class="button subtle" type="button" data-action="remove-excerpt-image">移除图片</button>` : ""}
    `;
  }

  function refreshExcerptImageEditor() {
    const preview = document.querySelector("#excerpt-image-preview");
    if (preview) preview.innerHTML = excerptImagePreviewMarkup();
    const actions = document.querySelector("#excerpt-image-actions");
    if (actions) actions.innerHTML = excerptImageActionsMarkup();
  }

  function excerptEditorMarkup(excerpt = null, isNew = false) {
    const prefix = isNew ? "new" : "edit";
    const textId = `${prefix}-excerpt-text`;
    const editorId = isNew ? "excerpt-editor-new" : `excerpt-editor-${excerpt?.id || ""}`;
    return `
      <div class="excerpt-editor" id="${escapeAttr(editorId)}" data-excerpt-editor>
        <label for="${textId}">原文 <span class="hint">选填</span></label>
        <textarea class="textarea" id="${textId}" data-excerpt-text placeholder="摘录原文（选填）">${escapeHtml(excerpt?.text || "")}</textarea>
        <div class="excerpt-image-editor">
          <label>配图 <span class="hint">可选，可从相册选择书页照片或截图</span></label>
          <div class="excerpt-image-body">
            <div class="excerpt-image-preview" id="excerpt-image-preview">${excerptImagePreviewMarkup()}</div>
            <div class="excerpt-image-controls">
              <input class="file-input" id="excerpt-image-file" type="file" accept="image/*">
              <div class="excerpt-image-actions" id="excerpt-image-actions">${excerptImageActionsMarkup()}</div>
            </div>
          </div>
        </div>
        <div class="excerpt-editor-grid">
          <label>高亮色</label>
          <div class="highlight-picker">
            ${HIGHLIGHT_COLORS.map((color, index) => `
              <label class="highlight-option">
                <input type="radio" name="${prefix}-excerpt-highlight" value="${escapeAttr(color)}" ${(excerpt?.highlight || "") === color ? "checked" : ""}>
                <span style="background:${escapeAttr(color || "#ffffff")}"></span>
              </label>
            `).join("")}
          </div>
          <label for="${prefix}-excerpt-thought">感悟</label>
          <textarea class="textarea" id="${prefix}-excerpt-thought" placeholder="可选">${escapeHtml(excerpt?.thought || "")}</textarea>
          <label for="${prefix}-excerpt-chapter">章节</label>
          <input class="input" id="${prefix}-excerpt-chapter" type="text" maxlength="100" value="${escapeAttr(excerpt?.chapter || "")}">
          <label for="${prefix}-excerpt-location">位置</label>
          <input class="input" id="${prefix}-excerpt-location" type="text" maxlength="100" value="${escapeAttr(excerpt?.location || "")}">
          <label for="${prefix}-excerpt-date">日期 <span class="hint">选填</span></label>
          <input class="input" id="${prefix}-excerpt-date" type="date" value="${escapeAttr(excerpt?.date || "")}">
        </div>
        <div class="excerpt-editor-actions">
          <button class="button primary" type="button" data-action="${isNew ? "save-new-excerpt" : "save-excerpt"}" data-id="${escapeAttr(excerpt?.id || "")}">${icon("save")} 保存</button>
          <button class="button subtle" type="button" data-action="${isNew ? "cancel-add-excerpt" : "cancel-edit-excerpt"}">取消</button>
        </div>
      </div>
    `;
  }

  function excerptCardMarkup(excerpt) {
    const editing = state.excerptEditingId === excerpt.id;
    const hasText = Boolean((excerpt.text || "").trim());
    const meta = excerpt.chapter || excerpt.location
      ? `<div class="excerpt-meta">${[excerpt.chapter, excerpt.location].filter(Boolean).map((value) => `<span>${escapeHtml(value)}</span>`).join('<span class="excerpt-separator">·</span>')}</div>`
      : "";
    const image = excerpt.imageId && state.assetsById.has(excerpt.imageId)
      ? `<button class="excerpt-image" type="button" data-action="open-excerpt-image" data-id="${escapeAttr(excerpt.imageId)}"><img src="${escapeAttr(assetUrl(excerpt.imageId))}" alt="片段配图" loading="lazy"></button>`
      : "";
    return `
      <article class="excerpt-card${editing ? " is-editing" : ""}" id="excerpt-card-${escapeAttr(excerpt.id)}" data-excerpt-id="${escapeAttr(excerpt.id)}">
        <div class="excerpt-card-main">
          ${hasText ? `<button class="excerpt-text" type="button" data-action="edit-excerpt" data-id="${escapeAttr(excerpt.id)}"${excerptHighlightStyle(excerpt.highlight)}><span class="excerpt-clamp">${escapeHtml(excerpt.text)}</span></button>` : ""}
          <button class="excerpt-menu-button" type="button" data-action="excerpt-menu" data-id="${escapeAttr(excerpt.id)}" aria-label="片段操作">${icon("more")}</button>
        </div>
        ${image}
        ${meta}
        ${(excerpt.thought || "").trim()
          ? `<div class="excerpt-thought${hasText ? "" : " is-solo"}">${escapeHtml(excerpt.thought)}</div>`
          : `<button class="excerpt-add-thought" type="button" data-action="edit-excerpt" data-id="${escapeAttr(excerpt.id)}">＋ 添加感悟</button>`}
        ${editing ? excerptEditorMarkup(excerpt, false) : ""}
      </article>
    `;
  }

  function renderExcerptsSection(entry) {
    const excerpts = excerptsForEntry(entry.id);
    return `
      <section class="excerpt-section" id="excerpt-section">
        <div class="excerpt-heading">
          <h2>片段</h2>
          <button class="text-button" type="button" data-action="export-excerpts" data-id="${escapeAttr(entry.id)}">导出本作品片段</button>
        </div>
        <div class="excerpt-list">
          ${excerpts.map(excerptCardMarkup).join("")}
        </div>
        ${state.excerptAdding
          ? excerptEditorMarkup(null, true)
          : `<button class="button subtle excerpt-add-button" id="excerpt-add-button" type="button" data-action="add-excerpt">${icon("plus")} 添加片段</button>`}
      </section>
    `;
  }

  function excerptFormValues(prefix) {
    return {
      text: document.querySelector(`#${prefix}-excerpt-text`)?.value.trim() || "",
      highlight: document.querySelector(`input[name="${prefix}-excerpt-highlight"]:checked`)?.value || "",
      thought: document.querySelector(`#${prefix}-excerpt-thought`)?.value.trim() || "",
      chapter: document.querySelector(`#${prefix}-excerpt-chapter`)?.value.trim() || "",
      location: document.querySelector(`#${prefix}-excerpt-location`)?.value.trim() || "",
      date: document.querySelector(`#${prefix}-excerpt-date`)?.value || "",
      imageId: state.excerptImageId || null
    };
  }

  async function saveExcerpt(entryId, excerptId = "") {
    const values = excerptFormValues(excerptId ? "edit" : "new");
    if (!values.text && !values.thought) {
      showToast("原文或感悟至少填一项", "error");
      return;
    }
    const current = excerptId ? state.excerpts.find((item) => item.id === excerptId) : null;
    const now = new Date().toISOString();
    const excerpt = normalizeExcerpt({
      ...(current || {}),
      id: current?.id || uid("excerpt"),
      entryId,
      ...values,
      createdAt: current?.createdAt || now,
      updatedAt: now
    });
    try {
      const pendingImage = excerpt.imageId ? state.formAssets.get(excerpt.imageId) : null;
      if (pendingImage) await DB.put(DB.STORES.assets, pendingImage);
      await DB.put(DB.STORES.excerpts, excerpt);
      await loadData();
      await syncAssetReferenceCounts();
      if (current?.imageId && current.imageId !== excerpt.imageId) await deleteUnreferencedAssets([current.imageId]);
      state.excerptAdding = false;
      state.excerptEditingId = null;
      state.excerptImageId = null;
      state.scrollTarget = `excerpt-card-${excerpt.id}`;
      renderRoute();
    } catch (error) {
      console.error(error);
      showToast(error.message || "片段保存失败", "error");
    }
  }

  function deleteExcerpt(excerpt) {
    state.pendingDeleteExcerptId = excerpt.id;
    openModal(`
      <h2>删除这条片段？</h2>
      <p>删除后无法恢复。</p>
      <div class="modal-actions"><button class="button" type="button" data-action="close-modal">取消</button><button class="button danger" type="button" data-action="confirm-delete-excerpt">${icon("trash")} 删除</button></div>
    `);
  }

  function exportEntryExcerpts(entry) {
    const excerpts = excerptsForEntry(entry.id);
    const blocks = excerpts.map((excerpt) => {
      const section = [excerpt.chapter, excerpt.location].filter(Boolean).join("/");
      const head = [section, excerpt.date].filter(Boolean).join(" · ");
      const lines = head ? [`【${head}】`] : [];
      if (excerpt.text) lines.push(excerpt.text);
      if (excerpt.imageId) lines.push("（附图）");
      if (excerpt.thought) lines.push(`→ ${excerpt.thought}`);
      return lines.join("\n");
    });
    const blob = new Blob([blocks.join("\n\n")], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const safeTitle = String(entry.title || "书籍").replace(/[\\/:*?"<>|]/g, "-");
    link.href = url;
    link.download = `${safeTitle}-片段-${todayDateValue()}.txt`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`已导出 ${excerpts.length} 条片段`, "success");
  }
  function detailSubcategoryMarkup(entry) {
    const items = (entry.subcategoryIds || []).map((id) => ({ id, name: getSubcategory(id)?.name })).filter((item) => item.name);
    if (!items.length) return `<span class="detail-empty">/</span>`;
    return `<div class="detail-tags">${items.map((item) => `<button class="tag-chip" type="button" data-action="filter-subcategory" data-sub-id="${escapeAttr(item.id)}" data-category="${escapeAttr(entry.category)}">${escapeHtml(item.name)}</button>`).join("")}</div>`;
  }

  function progressVisible(status) {
    return status === "在看" || status === "弃番";
  }

  function detailLinkMarkup(value, action) {
    const clean = String(value || "").trim();
    if (!clean) return `<span class="detail-empty">/</span>`;
    return `<button class="detail-link" type="button" data-action="${escapeAttr(action)}" data-value="${escapeAttr(clean)}">${escapeHtml(clean)}</button>`;
  }

  function readPeopleList() {
    const raw = document.querySelector("#entry-people")?.value || "";
    try {
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((item) => item && item.label) : [];
    } catch (error) {
      return [];
    }
  }

  function writePeopleList(list) {
    const input = document.querySelector("#entry-people");
    if (input) input.value = JSON.stringify(list);
    state.currentPeople = list;
  }

  /* 从「A, B(饰)」这类文本里去掉某个人 */
  function removePersonFromText(text, label) {
    return String(text || "")
      .split(/\s*[,，、;；/]\s*/)
      .map((item) => item.trim())
      .filter(Boolean)
      .filter((item) => {
        if (item === label) return false;
        const hit = /[(（]([^)）]+)[)）]\s*$/.exec(item);
        return !(hit && hit[1].trim() === label);
      })
      .join(", ");
  }

  function replacePersonInText(text, oldLabel, newLabel) {
    return String(text || "")
      .split(/\s*[,，、;；/]\s*/)
      .map((item) => item.trim())
      .filter(Boolean)
      .map((item) => {
        if (item === oldLabel) return newLabel;
        const hit = /[(（]([^)）]+)[)）]\s*$/.exec(item);
        if (hit && hit[1].trim() === oldLabel) return item.replace(oldLabel, newLabel);
        return item;
      })
      .join(", ");
  }

  function peopleEditorMarkup(people) {
    const list = Array.isArray(people) ? people : [];
    if (!list.length) return `<p class="people-empty">还没有人物。导入作品会自动带上，也可以手动在主角/配角里写。</p>`;
    return list
      .map((person, index) => `
        <div class="people-row">
          ${person.avatar ? `<img class="people-avatar" src="${escapeAttr(person.avatar)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.display='none'">` : `<span class="people-avatar people-avatar-empty">${escapeHtml((person.name || "").slice(0, 1))}</span>`}
          <div class="people-info">
            <strong>${escapeHtml(person.label || person.name || "")}</strong>
            ${person.original ? `<small>${escapeHtml(person.original)}</small>` : ""}
          </div>
          <div class="people-buttons">
            <button class="button subtle" type="button" data-action="edit-person" data-name="${escapeAttr(person.label || "")}">改</button>
            <button class="button subtle danger-text" type="button" data-action="delete-person" data-name="${escapeAttr(person.label || "")}">删</button>
          </div>
        </div>`)
      .join("");
  }

  function refreshPeopleEditor() {
    const list = readPeopleList();
    state.currentPeople = list;
    const box = document.querySelector("#people-editor");
    if (box) box.innerHTML = peopleEditorMarkup(list);
    refreshCastPreview();
  }

  function refreshCastPreview() {
    const people = document.querySelector("#entry-people") ? readPeopleList() : (state.currentPeople || []);
    if (document.querySelector("#entry-people")) state.currentPeople = people;
    [["lead", "#entry-lead-role"], ["support", "#entry-support-role"]].forEach(([key, selector]) => {
      const target = document.querySelector(`[data-cast-preview="${key}"]`);
      const input = document.querySelector(selector);
      if (!target || !input) return;
      const value = input.value.trim();
      target.innerHTML = value ? `<span class="cast-preview-label">点名字看人物卡</span>${personChips(value, people)}` : "";
    });
  }

  function personChips(text, people) {
    if (!text) return `<span class="detail-empty">/</span>`;
    const list = String(text).split(/\s*,\s*/).map((item) => item.trim()).filter(Boolean);
    const map = new Map((people || []).filter((item) => item && item.label).map((item) => [item.label, item]));
    const list0 = (people || []).filter((item) => item && item.label);
    const findPerson = (text) => {
      const key = String(text || "").trim();
      if (!key) return null;
      return list0.find((item) => item.label === key)
        || list0.find((item) => item.name === key)
        || list0.find((item) => item.original && item.original.toLowerCase() === key.toLowerCase())
        || null;
    };
    const resolve = (text) => {
      const direct = findPerson(text);
      if (direct) return direct.label;
      /* 手填的「角色名(演员名)」：括号里的演员名，中文英文原名都认 */
      const hit = /[(（]([^)）]+)[)）]\s*$/.exec(text);
      const inner = hit ? hit[1].trim() : "";
      if (inner) {
        const person = findPerson(inner) || list0.find((item) => item.name && inner.includes(item.name)) || list0.find((item) => item.original && item.original.toLowerCase().includes(inner.toLowerCase()));
        if (person) return person.label;
      }
      /* 只有角色名时，按「有人在里面」兜底匹配 */
      const loose = list0.find((item) => item.name && text.includes(item.name));
      return loose ? loose.label : "";
    };
    return list
      .map((name) => {
        const key = resolve(name);
        if (!key) return `<span>${escapeHtml(name)}</span>`;
        /* 写成「角色(演员)」时，页面只露角色名，演员名留在人物卡里 */
        const bracket = /[(（][^)）]*[)）]\s*$/.exec(name);
        const shown = bracket ? name.slice(0, bracket.index).trim() || name : name;
        return `<button type="button" class="person-chip" data-action="person-card" data-name="${escapeAttr(key)}" title="${escapeAttr(name)}">${escapeHtml(shown)}</button>`;
      })
      .join(", ");
  }

  function openPersonCard(name) {
    const person = (state.currentPeople || []).find((item) => item && item.label === name);
    if (!person) return;
    const bio = String(person.bio || "");
    const brief = bio.length > 96;
    openModal(`
      <div class="person-card">
        ${person.avatar ? `<img class="person-avatar" src="${escapeAttr(person.avatar)}" alt="${escapeAttr(person.name || name)}" referrerpolicy="no-referrer">` : `<div class="person-avatar person-avatar-empty">${escapeHtml((person.name || name).slice(0, 1))}</div>`}
        <div class="person-body">
          <h2>${escapeHtml(person.name || name)}</h2>
          ${person.original ? `<p class="person-orig">${escapeHtml(person.original)}</p>` : ""}
          ${person.character ? `<p class="person-meta">饰 ${escapeHtml(person.character)}</p>` : ""}
          ${person.birth ? `<p class="person-meta">${escapeHtml(person.birth)}${person.death ? ` — ${escapeHtml(person.death)}` : ""}</p>` : ""}
          ${bio
            ? `<div class="person-bio" data-collapsed="${brief ? "1" : "0"}">${escapeHtml(bio)}</div>
               ${brief ? `<button class="person-bio-toggle" type="button" data-action="toggle-person-bio">展开全文</button>` : ""}`
            : `<p class="person-bio">暂无简介</p>`}
        </div>
      </div>
      <div class="modal-actions">
        <button class="button" type="button" data-action="edit-person" data-name="${escapeAttr(person.label || name)}">编辑</button>
        ${(state.route.name === "entry" || document.querySelector("#entry-people")) ? `<button class="button danger" type="button" data-action="delete-person" data-name="${escapeAttr(person.label || name)}">删除此人</button>` : ""}
        <button class="button primary" type="button" data-action="close-modal">关闭</button>
      </div>
    `);
  }

  function openPersonEditor(label) {
    const person = (state.currentPeople || []).find((item) => item && item.label === label);
    if (!person) return;
    openModal(`
      <h2>编辑人物</h2>
      <p>改完会直接写进这条记录，简介太长也没关系。</p>
      <div class="field"><label for="pe-name">名字</label><input class="input" id="pe-name" type="text" value="${escapeAttr(person.name || "")}"></div>
      <div class="field"><label for="pe-original">英文原名 <span class="hint">选填</span></label><input class="input" id="pe-original" type="text" value="${escapeAttr(person.original || "")}"></div>
      <div class="field"><label for="pe-character">角色 <span class="hint">选填</span></label><input class="input" id="pe-character" type="text" value="${escapeAttr(person.character || "")}"></div>
      <div class="field"><label for="pe-bio">简介</label><textarea class="textarea" id="pe-bio" rows="8">${escapeHtml(person.bio || "")}</textarea></div>
      <div class="modal-actions">
        <button class="button" type="button" data-action="close-modal">取消</button>
        <button class="button primary" type="button" data-action="save-person-edit" data-label="${escapeAttr(label)}">保存</button>
      </div>
    `);
  }

  async function deletePerson(label) {
    const key = String(label || "").trim();
    if (!key) return;
    const entry = state.route.name === "entry" ? state.entries.find((item) => item.id === state.route.id) : null;
    if (entry) {
      entry.people = (entry.people || []).filter((item) => item && item.label !== key);
      entry.leadRole = removePersonFromText(entry.leadRole, key);
      entry.supportRole = removePersonFromText(entry.supportRole, key);
      entry.author = removePersonFromText(entry.author, key);
      await DB.put(DB.STORES.entries, entry);
      closeModal();
      renderRoute();
      showToast("已从这个条目移除", "success");
      return;
    }
    const list = readPeopleList().filter((item) => item && item.label !== key);
    writePeopleList(list);
    ["#entry-lead-role", "#entry-support-role", "#entry-author"].forEach((selector) => {
      const input = document.querySelector(selector);
      if (input) input.value = removePersonFromText(input.value, key);
    });
    refreshPeopleEditor();
    closeModal();
    showToast("已移除，保存条目后生效", "success");
  }

  function renderDetail(entry) {
    const category = CATEGORY_MAP[entry.category] || CATEGORY_MAP.movie;
    state.currentPeople = Array.isArray(entry.people) ? entry.people : [];
    return `
      <div class="detail-wrap">
        <button class="button subtle" type="button" data-action="go-back">${icon("arrowLeft")} 返回</button>
        <section class="detail-hero">
          <div class="detail-cover">${entry.coverImageId && state.assetsById.has(entry.coverImageId)
            ? `<button class="cover-zoom" type="button" data-action="open-cover" data-id="${escapeAttr(entry.coverImageId)}" aria-label="查看或下载封面"><img src="${escapeAttr(assetUrl(entry.coverImageId))}" alt="${escapeAttr(entry.title || "封面图")}" loading="lazy"><span class="cover-zoom-hint">查看 / 下载</span></button>`
            : coverMarkup(entry, true)}</div>
          <div class="detail-info">
            <div class="detail-title-row"><h1>${escapeHtml(entry.title || "未命名作品")}</h1>${entry.isCasual ? `<span class="detail-casual">消遣</span>` : ""}</div>
            <p class="detail-alias"><span>别名</span>${detailValue(entry.alias)}</p>
            <div class="rating-row">${renderStars(entry.rating)}<span class="rating-number">${Number(entry.rating || 0).toFixed(1)} / 5</span></div>
            <dl class="detail-facts">
              <div class="detail-fact"><dt>作者</dt><dd>${state.currentPeople.length ? personChips(entry.author, state.currentPeople) : detailLinkMarkup(entry.author, "open-author")}</dd></div>
              <div class="detail-fact"><dt>国家 / 地区</dt><dd>${detailValue(entry.country)}</dd></div>
              <div class="detail-fact"><dt>发行时间</dt><dd>${detailDateValue(entry.releaseDate)}</dd></div>
              <div class="detail-fact"><dt>首次观看</dt><dd>${detailDateValue(entry.watchDate)}</dd></div>
              <div class="detail-fact"><dt>观看状态</dt><dd>${entry.status ? `<span class="status-badge">${escapeHtml(entry.status)}</span>` : `<span class="detail-empty">/</span>`}</dd></div>
              ${progressVisible(entry.status) ? `<div class="detail-fact"><dt>观看进度</dt><dd>${detailValue(entry.progress)}</dd></div>` : ""}
              <div class="detail-fact"><dt>系列</dt><dd>${detailLinkMarkup(entry.series, "open-series")}</dd></div>
              <div class="detail-fact"><dt>子分类</dt><dd><span class="badge">${escapeHtml(category.name)}</span> ${detailSubcategoryMarkup(entry)}</dd></div>
            </dl>
            <p class="detail-summary">${escapeHtml(entry.summary || "还没有写一段话总结。")}</p>
            <div class="detail-actions">
              <button class="button primary" type="button" data-action="edit-entry" data-id="${escapeAttr(entry.id)}">${icon("edit")} 编辑</button>
              <button class="button danger" type="button" data-action="delete-entry" data-id="${escapeAttr(entry.id)}">${icon("trash")} 删除</button>
            </div>
          </div>
        </section>
        <section class="detail-content">
          <h2>详细评价</h2>
          ${entry.leadRole || entry.supportRole ? `
            <dl class="detail-cast">
              ${entry.leadRole ? `<div class="detail-fact"><dt>主角</dt><dd>${personChips(entry.leadRole, state.currentPeople)}</dd></div>` : ""}
              ${entry.supportRole ? `<div class="detail-fact"><dt>配角</dt><dd>${personChips(entry.supportRole, state.currentPeople)}</dd></div>` : ""}
            </dl>` : ""}
          <div class="rich-content">${entry.detailHtml ? reviewHtmlForView(entry.detailHtml) : `<p style="color:var(--muted)">还没有写详细评价。</p>`}</div>
          ${hasAnyDimScore(entry) || entry.detailHtml ? `
            <div class="detail-hex">
              <p class="detail-hex-hint">点文字查看对应段落</p>
              ${hexChartMarkup(dimScoresOf(entry))}
            </div>` : ""}
        </section>
        ${renderExcerptsSection(entry)}
      </div>
    `;
  }
  function ratingPicker(value) {
    const current = Math.round(clamp(value, 0, 5) * 10) / 10;
    return `
      <div class="rating-picker" id="rating-picker" data-rating="${current}">
        ${Array.from({ length: 5 }, (_, index) => {
          const starValue = index + 1;
          const fill = clamp((current - index) * 100, 0, 100);
          return `<button class="star-button" type="button" data-action="set-rating" data-value="${starValue}" aria-label="${starValue} 星"><span>★</span><span class="fill" style="width:${fill}%">★</span></button>`;
        }).join("")}
        <div class="rating-input-wrap">
          <input class="rating-input" id="rating-input" type="number" min="0" max="5" step="0.1" inputmode="decimal" value="${current.toFixed(1)}" aria-label="评分数值，0 到 5，可精确到 0.1">
          <span class="rating-total">/ 5</span>
        </div>
      </div>
    `;
  }

  function subcategoryPickerMarkup(category, selectedIds = []) {
    const selected = new Set(selectedIds);
    const items = subcategoriesForCategory(category).slice().sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
    if (!items.length) return `<div class="empty-state tag-picker-empty">这一组还没有子分类，先在首页「子分类管理」里添加。</div>`;
    return `
      <div class="tag-picker" id="sub-picker">
        ${items.map((item) => `
          <label class="tag-option">
            <input type="checkbox" name="entry-subcategory" value="${escapeAttr(item.id)}" ${selected.has(item.id) ? "checked" : ""}>
            <span>${escapeHtml(item.name)}</span>
          </label>
        `).join("")}
      </div>
    `;
  }

  function renderEntryForm(entry = null, defaultCategory = null) {
    const isEdit = Boolean(entry);
    const draft = !entry ? state.newEntryDraft : null;
    const requestedCategory = CATEGORY_MAP[defaultCategory] ? defaultCategory : (CATEGORY_MAP[draft?.category] ? draft.category : null);
    const category = entry?.category && CATEGORY_MAP[entry.category]
      ? entry.category
      : (requestedCategory || "movie");
    const categoryLocked = isEdit || Boolean(requestedCategory);
    const selectedSubcategoryIds = entry?.subcategoryIds || [];
    const statusOptions = ["", ...STATUS_OPTIONS];
    return `
      <div class="form-shell">
        <div class="page-header">
          <div><p class="eyebrow">${isEdit ? "EDIT / ENTRY" : "NEW / ENTRY"}</p><h1>${isEdit ? "编辑条目" : "记录一部作品"}</h1><p>把标题、评分和此刻的感受留下来。</p></div>
          <div class="header-actions">
            <button class="button subtle" type="button" data-action="open-search" aria-label="搜索并自动填入" title="搜索并自动填入">${icon("search")}</button>
            <button class="button subtle" type="button" data-action="cancel-form">${icon("close")} 取消</button>
          </div>
        </div>
        <form id="entry-form" class="form-card">
          <div class="form-grid">
            <div class="field">
              <label for="entry-category">一级分类</label>
              ${categoryLocked
                ? `<div class="locked-value">${escapeHtml(categoryLabel(category))}<span>已自动带入</span></div><input id="entry-category" type="hidden" value="${escapeAttr(category)}">`
                : `<select class="select" id="entry-category" required>${CATEGORY_IDS.map((id) => `<option value="${id}" ${id === category ? "selected" : ""}>${escapeHtml(categoryLabel(id))}</option>`).join("")}</select>`}
            </div>
            <div class="field full">
              <label>子分类 <span class="hint">可多选，选完会出现在对应一级分类的筛选条里</span></label>
              <div id="sub-picker-wrap">${subcategoryPickerMarkup(category, selectedSubcategoryIds)}</div>
            </div>
            <div class="field full">
              <label for="entry-title">标题</label>
              <input class="input" id="entry-title" type="text" maxlength="160" required placeholder="例如：海边的曼彻斯特" value="${escapeAttr(entry?.title || draft?.title || "")}">
            </div>
            <div class="field full">
              <label for="entry-alias">别名 <span class="hint">可选，可用于外语名、又名或原名</span></label>
              <input class="input" id="entry-alias" type="text" maxlength="240" placeholder="例如：The Shawshank Redemption" value="${escapeAttr(entry?.alias || "")}">
            </div>
            <div class="field">
              <label for="entry-author">作者 <span class="hint">选填</span></label>
              <input class="input" id="entry-author" type="text" maxlength="100" placeholder="导演、作者或创作者" value="${escapeAttr(entry?.author || draft?.author || "")}">
            </div>
            <div class="field">
              <label for="entry-country">国家 / 地区 <span class="hint">选填</span></label>
              <input class="input" id="entry-country" type="text" maxlength="80" placeholder="例如：中国 / 日本" value="${escapeAttr(entry?.country || "")}">
            </div>
            <div class="field full">
              <label>发行时间 <span class="hint">选填</span></label>
              ${dateFieldMarkup("entry-release", entry?.releaseDate || "")}
            </div>
            <div class="field full">
              <label>首次观看日期 <span class="hint">选填</span></label>
              ${dateFieldMarkup("entry-watch", entry?.watchDate || "")}
            </div>
            <div class="field">
              <label for="entry-status">观看状态 <span class="hint">选填</span></label>
              <select class="select" id="entry-status">${statusOptions.map((status) => `<option value="${escapeAttr(status)}" ${entry?.status === status ? "selected" : ""}>${status || "/"}</option>`).join("")}</select>
            </div>
            <div class="field${progressVisible(entry?.status) ? "" : " is-hidden"}" id="entry-progress-field">
              <label for="entry-progress">观看进度 <span class="hint">选填</span></label>
              <input class="input" id="entry-progress" type="text" maxlength="80" placeholder="例如：第3集 / 漫画12话 / 重读中" value="${escapeAttr(entry?.progress || "")}">
            </div>
            <div class="field full">
              <label for="entry-series">系列 <span class="hint">选填，同一文本会进入同一系列作品集</span></label>
              <input class="input" id="entry-series" type="text" maxlength="100" placeholder="例如：漫威电影宇宙" value="${escapeAttr(entry?.series || "")}">
            </div>
            <div class="field full">
              <label>封面图 <span class="hint">可选，上传后会自动压缩</span></label>
              <div class="cover-upload">
                <div class="cover-preview" id="cover-preview">${entry?.coverImageId && state.assetsById.has(entry.coverImageId) ? `<img src="${escapeAttr(assetUrl(entry.coverImageId))}" alt="封面预览">` : (entry?.coverUrl ? `<img src="${escapeAttr(entry.coverUrl)}" alt="封面预览" referrerpolicy="no-referrer">` : `<div class="placeholder">未上传</div>`)}</div>
                <div class="upload-copy">
                  <p>建议使用竖版封面，支持 JPG、PNG、WebP。</p>
                  <input class="file-input" id="cover-file" type="file" accept="image/*">
                  <button class="button" type="button" data-action="choose-cover">${icon("image")} 选择图片</button>
                  ${entry?.coverImageId || entry?.coverUrl ? `<button class="button subtle" type="button" data-action="remove-cover">移除封面</button>` : ""}
                </div>
              </div>
            </div>
            <div class="field full">
              <label class="casual-check"><input id="entry-is-casual" type="checkbox" ${entry?.isCasual ? "checked" : ""}><span>消遣读物</span></label>
            </div>
            <div class="field full"><label>评分</label>${ratingPicker(entry?.rating || 0)}</div>
            <div class="field full">
              <label for="entry-summary">一段话总结 <span class="hint">会显示在卡片上</span></label>
              <textarea class="textarea" id="entry-summary" maxlength="180" placeholder="用一句话记录它留给你的感觉">${escapeHtml(entry?.summary || draft?.summary || "")}</textarea>
            </div>
            <div class="field full">
              <label for="detail-editor">详细评价 <span class="hint">支持文字、加粗、小标题、隔断、分段落和插入图片</span></label>
              <input type="hidden" id="entry-people" value="${escapeAttr(JSON.stringify(entry?.people || []))}">
              <div class="editor-cast">
                <label for="entry-lead-role">主角 <span class="hint">选填</span></label>
                <input class="input" id="entry-lead-role" type="text" maxlength="120" placeholder="例如：刘培强(吴京)，多个用逗号" value="${escapeAttr(entry?.leadRole || "")}">
                <label for="entry-support-role">配角 <span class="hint">选填</span></label>
                <input class="input" id="entry-support-role" type="text" maxlength="120" placeholder="例如：刘培强(吴京)，多个用逗号" value="${escapeAttr(entry?.supportRole || "")}">
                <div class="cast-preview" data-cast-preview="lead"></div>
                <div class="cast-preview" data-cast-preview="support"></div>
              </div>
              <div class="people-editor" id="people-editor">${peopleEditorMarkup(entry?.people || [])}</div>
              <div class="editor-dock" id="editor-dock">
                <div class="editor-section-menu" id="editor-section-menu" hidden>
                  ${SECTION_SEQUENCE.map((id) => REVIEW_SECTION_MAP[id]).map((section) => `<button type="button" data-action="insert-section" data-sec="${section.id}">${section.emoji} ${escapeHtml(section.name)}</button>`).join("")}
                  <button type="button" data-action="insert-section" data-sec="">正文</button>
                </div>
                <div class="editor-toolbar" id="editor-toolbar">
                  <button type="button" data-editor-command="bold"><strong>B</strong></button>
                  <button type="button" data-editor-command="italic"><em>I</em></button>
                  <button type="button" data-editor-command="heading">小标题</button>
                  <button type="button" data-editor-command="divider">隔断</button>
                  <button type="button" data-action="toggle-section-menu">段落 ▾</button>
                  <button type="button" data-action="insert-review-image">${icon("image")} 插入图片</button>
                  <input class="file-input" id="review-image-file" type="file" accept="image/*" multiple>
                  <button type="button" class="editor-save" data-action="save-entry-quick">${icon("save")} 保存</button>
                </div>
              </div>
              <div class="editor" id="detail-editor" contenteditable="true" data-placeholder="写下完整感受……">${entry?.detailHtml ? reviewHtmlForView(entry.detailHtml) : ""}</div>
            </div>
            <div class="field full">
              <label>六维分布 <span class="hint">0–5，可填 0.1；对应详细评价里你已经分好的段落</span></label>
              <div class="dim-editor" id="dim-editor">
                <div class="dim-inputs">
                  ${AXIS_SECTIONS.map((axis) => `
                    <label class="dim-input-row">
                      <span>${axis.emoji} ${escapeHtml(axis.name)}</span>
                      <input class="input" type="number" min="0" max="5" step="0.1" inputmode="decimal" data-dim="${axis.id}" value="${(Number.isFinite(Number(entry?.dimScores?.[axis.id])) ? Number(entry.dimScores[axis.id]) : 0).toFixed(1)}">
                    </label>`).join("")}
                </div>
                <div class="hex-inline" id="hex-inline-preview">${hexChartMarkup(dimScoresOf(entry), { compact: true })}</div>
              </div>
            </div>
          </div>
          <div class="form-actions"><button class="button subtle" type="button" data-action="cancel-form">取消</button><div class="form-actions-right"><button class="button primary" type="submit">${icon("save")} 保存条目</button></div></div>
          <button class="save-fab" id="save-fab" type="button" data-action="save-entry-quick" aria-label="保存条目">${icon("save")}<span>保存</span></button>
        </form>
      </div>
    `;
  }
  function backupNoticeMarkup() {
    const last = state.lastBackupAt ? new Date(state.lastBackupAt) : null;
    const days = last ? Math.floor((Date.now() - last.getTime()) / 86400000) : Infinity;
    if (days <= 14) return "";
    return `<div class="backup-notice"><strong>温和提醒：该做一次本地备份了</strong>${last ? `距离最近一次导出已过去 ${days} 天。` : "你还没有导出过本地备份。"}建议把备份文件保存到 OneDrive、网盘或另一块硬盘。</div>`;
  }

  function renderSettings() {
    const estimate = state.storageEstimate || {};
    const used = estimate.usage == null ? "浏览器未提供" : formatMegabytes(estimate.usage);
    const quota = estimate.quota == null ? "浏览器未提供" : formatMegabytes(estimate.quota);
    const cleanup = readCleanupStats();
    const lastAutoCleanup = cleanup.lastAutoCleanupAt
      ? `${cleanup.lastAutoCleanupCount} 张 / 释放 ${formatMegabytes(cleanup.lastAutoCleanupBytes)}`
      : "尚未清理";
    return `
      <section class="page-header">
        <div><p class="eyebrow">LOCAL / SETTINGS</p><h1>设置</h1><p>备份、存储状态与隐私说明都在这里。CineBook 不需要账号，也不会把内容上传到服务器。</p></div>
      </section>
      ${backupNoticeMarkup()}
      <div class="settings-grid">
        <div>
          <section class="settings-card">
            <h2>本地备份</h2>
            <p>导出一个包含 data.json 与 images/ 图片文件夹的 .zip 文件。请手动保存到你信任的位置。</p>
            <div class="settings-actions">
              <button class="button primary" type="button" data-action="export-backup">${icon("download")} 一键导出备份</button>
              <button class="button" type="button" data-action="choose-import">${icon("upload")} 一键导入恢复</button>
              <input class="file-input" id="import-file" type="file" accept=".zip,application/zip">
            </div>
            <div class="status-row"><span class="status-label">最近一次导出</span><span class="status-value">${state.lastBackupAt ? escapeHtml(formatDate(state.lastBackupAt, true)) : "尚未导出"}</span></div>
            <div class="status-row"><span class="status-label">最近备份记录</span><span class="status-value">${state.backupRecords.length} 条</span></div>
            ${state.backupRecords.length ? `
              <div class="backup-list">${state.backupRecords.slice(0, 8).map((record) => `<div class="backup-item"><strong title="${escapeAttr(record.filename)}">${escapeHtml(record.filename)}</strong><time>${escapeHtml(formatDate(record.timestamp, true))}</time></div>`).join("")}</div>
              <p style="margin:11px 0 0;color:var(--muted);font-size:11px">建议保留最近 5 份，更早的可以手动删除本地文件；应用不会自动删除你的备份。</p>
            ` : ""}
          </section>
          <section class="settings-card">
            <h2>存储管理</h2>
            <p>所有内容默认只保存在当前设备。持久化授权可以降低浏览器自动清理数据的概率。</p>
            <div class="status-row"><span class="status-label">持久化存储授权</span><span class="status-value ${state.storagePersisted ? "good" : "warn"}">${state.storagePersisted ? "已获得" : "尚未获得"}</span></div>
            <div class="status-row"><span class="status-label">已用空间</span><span class="status-value">${used}</span></div>
            <div class="status-row"><span class="status-label">存储配额</span><span class="status-value">${quota}</span></div>
            <div class="status-row"><span class="status-label">图片总张数</span><span class="status-value">${state.assetsById.size} 张</span></div>
            <div class="status-row"><span class="status-label">上次自动清理</span><span class="status-value">${lastAutoCleanup}</span></div>
            <div class="status-row"><span class="status-label">累计释放空间</span><span class="status-value">${formatMegabytes(cleanup.totalReclaimedBytes)}</span></div>
            <div class="settings-actions">
              <button class="button primary" type="button" data-action="cleanup-orphan-images">${icon("trash")} 立即清理</button>
              <button class="button" type="button" data-action="clear-temp-cache">${icon("shield")} 清理临时缓存</button>
            </div>
            ${state.storagePersisted ? "" : `<p style="margin:13px 0 0;color:var(--muted);font-size:11px">如果没有获得授权，建议将应用“添加到主屏幕”或安装为 PWA 后再试。浏览器仍会尽量保存数据，但清理概率更高。</p>`}
          </section>
        </div>
        <div>
          <section class="settings-card">
            <h2>数据概览</h2>
            <p>这里是当前设备中的记录数量。</p>
            ${CATEGORY_IDS.map((id) => `<div class="status-row"><span class="status-label">${escapeHtml(categoryLabel(id))}</span><span class="status-value">${state.entries.filter((entry) => entry.category === id).length} 条</span></div>`).join("")}
            <div class="status-row"><span class="status-label">子分类</span><span class="status-value">${state.subcategories.length} 个</span></div>
          </section>
          <section class="settings-card">
            <h2>搜索数据源</h2>
            <p>新建条目时用哪个源搜索并自动填表。默认 NeoDB：中文、免 key、接口自带跨域许可，浏览器直连就行，不用代理。</p>
            <div class="field">
              <label for="search-source">数据源</label>
              <select class="select" id="search-source">
                ${Object.entries(SEARCH_SOURCES).map(([value, label]) => `<option value="${value}" ${searchSource() === value ? "selected" : ""}>${escapeHtml(label)}</option>`).join("")}
              </select>
            </div>
            <div class="field">
              <label for="neo-base">NeoDB 地址 <span class="hint">留空用内置镜像，一般不用填</span></label>
              <input class="input" id="neo-base" type="text" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://neodb.fyi" value="${escapeAttr(state.neoBaseUrl)}">
            </div>
            <div class="field">
              <label for="name-format">人名格式 <span class="hint">中日韩只用中文就选上面，Hollywood 想要英文名选下面</span></label>
              <select class="select" id="name-format">
                <option value="zh" ${state.nameFormat === "zh" ? "selected" : ""}>只中文（有中文名就只显示中文）</option>
                <option value="zh-en" ${state.nameFormat === "zh-en" ? "selected" : ""}>中文(英文)，英文太长只取名字</option>
              </select>
            </div>
            <div class="field">
              <label for="bgm-base">Bangumi 代理地址 <span class="hint">留空就是直连，直连在浏览器里会被跨域拦</span></label>
              <input class="input" id="bgm-base" type="text" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://cinebook-bgm.你的子域.workers.dev" value="${escapeAttr(state.bgmBaseUrl)}">
            </div>
            <div class="field">
              <label for="tmdb-base">TMDB 代理地址 <span class="hint">只在上面的数据源选 TMDB 时用</span></label>
              <input class="input" id="tmdb-base" type="text" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://cinebook-tmdb.你的子域.workers.dev" value="${escapeAttr(state.tmdbBaseUrl)}">
            </div>
            <p class="field-note">TMDB 的部署方法见包里的「TMDB代理部署说明.md」。用 Bangumi 的话这一栏留空即可。</p>
            <div class="status-row"><span class="status-label">运行环境</span><span class="status-value">${escapeHtml(runtimeLabel())}</span></div>
            <div class="status-row"><span class="status-label">版本</span><span class="status-value">${escapeHtml(APP_VERSION)}</span></div>
            <div class="settings-actions">
              <button class="button primary" type="button" data-action="save-search-source">${icon("check")} 保存</button>
              <button class="button" type="button" data-action="test-search-source">测试连接</button>
            </div>
            <p class="field-note" id="search-test-status" data-kind=""></p>
          </section>
          <section class="settings-card">
            <h2>使用提示</h2>
            <p>Windows 与手机之间不需要实时同步：导出备份，把 .zip 文件放到 OneDrive / 网盘 / 数据线拷贝，再在另一台设备导入即可。</p>
            <button class="button" type="button" data-action="open-manual">${icon("folder")} 打开使用手册</button>
          </section>
        </div>
      </div>
    `;
  }

  /* ===== 搜索导入：Bangumi（默认）/ TMDB 代理 / 关闭 ===== */
  const APP_VERSION = "v0.0.25";
  const SEARCH_SOURCES = {
    neodb: "NeoDB（中文，免代理）",
    bangumi: "Bangumi（中文）",
    tmdb: "TMDB 代理",
    off: "关闭"
  };
  const NEO_MIRRORS = ["https://neodb.fyi", "https://film.upstairs.cn"];
  const BGM_DIRECT = "https://api.bgm.tv";
  const BGM_TYPE_LABELS = { 1: "书籍", 2: "动画", 3: "音乐", 4: "游戏", 6: "三次元" };

  function searchSource() {
    return SEARCH_SOURCES[state.searchSource] ? state.searchSource : "neodb";
  }

  function bgmBase() {
    const proxy = String(state.bgmBaseUrl || "").trim().replace(/\/+$/, "");
    return proxy || BGM_DIRECT;
  }

  function tmdbBaseUrl() {
    return String(state.tmdbBaseUrl || "").trim().replace(/\/+$/, "");
  }

  /* 打包成 App（PakePlus / Tauri）时，Tauri 的 http 插件在原生层发请求，不受浏览器跨域限制 */
  function nativeFetch() {
    const tauri = window.__TAURI__ || window.__TAURI_INTERNALS__ || null;
    const http = tauri?.http?.fetch || tauri?.httpFetch;
    return typeof http === "function" ? http : null;
  }

  function runtimeLabel() {
    if (nativeFetch()) return "App 模式（原生请求，可绕开跨域）";
    return "浏览器模式（受跨域限制）";
  }

  /* 统一的 GET 请求：默认 8 秒超时；跨域被拦/断网这类错误重试也没用，直接失败 */
  async function httpJson(url, options = {}) {
    const { timeout = 8000, retries = 2, ...init } = options;
    let lastError = new Error("网络请求失败");
    for (let attempt = 1; attempt <= retries; attempt += 1) {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), timeout);
      let response = null;
      try {
        const native = nativeFetch();
        response = native
          ? await native(url, { method: init.method || "GET", headers: init.headers, body: init.body, connectTimeout: timeout, responseType: 1 })
          : await fetch(url, { ...init, signal: controller.signal, cache: "no-store" });
      } catch (error) {
        window.clearTimeout(timer);
        const aborted = error?.name === "AbortError";
        lastError = new Error(aborted ? "请求超时" : "连不上：网络不通，或对方不允许跨域");
        /* 跨域被拦是死路，再试多少次都一样，直接抛 */
        if (!aborted) throw lastError;
      }
      if (response) {
        window.clearTimeout(timer);
        if (response.ok) {
          const text = await response.text();
          try {
            return text ? JSON.parse(text) : {};
          } catch (error) {
            throw new Error("返回的不是 JSON");
          }
        }
        if (response.status === 404) throw new Error("没有找到这条记录");
        if (response.status === 401 || response.status === 403) throw new Error(`被拒绝（${response.status}）`);
        if (response.status === 429) lastError = new Error("请求太频繁，等一下再搜");
        else if (response.status >= 500) lastError = new Error(`对方服务器出错（${response.status}）`);
        else throw new Error(`返回 ${response.status}`);
      }
      if (attempt < retries) await new Promise((resolve) => window.setTimeout(resolve, 500 * attempt));
    }
    throw lastError;
  }

  async function tmdbRequest(path, params = {}) {
    const base = tmdbBaseUrl();
    if (!base) throw new Error("还没有填代理地址，先到设置页填");
    const url = new URL(`${base}${path}`);
    Object.entries(params).forEach(([name, value]) => {
      if (value !== undefined && value !== null && value !== "") url.searchParams.set(name, value);
    });
    return httpJson(url.toString());
  }

  function tmdbPosterUrl(path, size = "w200") {
    const base = tmdbBaseUrl();
    return path && base ? `${base}/img/${size}${path}` : "";
  }

  /* ---------- NeoDB（官方 API 自带跨域许可，浏览器可直连，免代理） ---------- */
  const NEO_TYPE_KEEP = ["Movie", "TVSeason", "TVShow", "Book", "Edition"];
  const NEO_AREA_LABELS = {
    CN: "中国", HK: "中国香港", TW: "中国台湾", MO: "中国澳门",
    US: "美国", JP: "日本", KR: "韩国", GB: "英国", FR: "法国", DE: "德国",
    IT: "意大利", ES: "西班牙", RU: "俄罗斯", IN: "印度", TH: "泰国",
    CA: "加拿大", AU: "澳大利亚", NZ: "新西兰", SE: "瑞典", DK: "丹麦",
    NO: "挪威", NL: "荷兰", BE: "比利时", IE: "爱尔兰", PL: "波兰",
    BR: "巴西", MX: "墨西哥", AR: "阿根廷", TR: "土耳其", IR: "伊朗",
    SG: "新加坡", MY: "马来西亚", PH: "菲律宾", ID: "印度尼西亚", VN: "越南"
  };

  /* 书籍条目没有 area 字段，豆瓣同步过来的作者名里会带「[日本]」这种前缀，从中取国家 */
  const NEO_AREA_BY_NAME = {
    中国: "CN", 中国大陆: "CN", 中国香港: "HK", 中国台湾: "TW", 香港: "HK", 台湾: "TW", 澳门: "MO",
    日本: "JP", 韩国: "KR", 朝鲜: "KP", 美国: "US", 英国: "GB", 法国: "FR", 德国: "DE",
    意大利: "IT", 西班牙: "ES", 葡萄牙: "PT", 荷兰: "NL", 比利时: "BE", 瑞士: "CH", 奥地利: "AT",
    瑞典: "SE", 挪威: "NO", 丹麦: "DK", 芬兰: "FI", 冰岛: "IS", 爱尔兰: "IE", 波兰: "PL",
    捷克: "CZ", 匈牙利: "HU", 罗马尼亚: "RO", 俄罗斯: "RU", 乌克兰: "UA", 希腊: "GR",
    土耳其: "TR", 以色列: "IL", 伊朗: "IR", 印度: "IN", 泰国: "TH", 越南: "VN",
    新加坡: "SG", 马来西亚: "MY", 菲律宾: "PH", 印度尼西亚: "ID", 印尼: "ID",
    加拿大: "CA", 墨西哥: "MX", 巴西: "BR", 阿根廷: "AR", 智利: "CL", 哥伦比亚: "CO",
    秘鲁: "PE", 澳大利亚: "AU", 新西兰: "NZ", 南非: "ZA", 埃及: "EG", 尼日利亚: "NG"
  };

  function neoCountryFromNames(names) {
    const list = Array.isArray(names) ? names : [names];
    for (const raw of list) {
      const hit = /[[【]\s*([^\]】]+?)\s*[\]】]/.exec(String(raw || ""));
      if (!hit) continue;
      const code = NEO_AREA_BY_NAME[hit[1].trim()];
      if (code) return code;
    }
    return "";
  }

  function neoStripAreaPrefix(text) {
    return String(text || "").replace(/^\s*[[【]\s*[^\]】]+?\s*[\]】]\s*/, "").trim();
  }

  function neoBases() {
    const custom = String(state.neoBaseUrl || "").trim().replace(/\/+$/, "");
    /* 留空就用内置镜像，按顺序试 */
    return custom ? [custom] : NEO_MIRRORS.slice();
  }

  function neoImage(url) {
    const text = String(url || "").trim();
    if (!text) return "";
    return text.replace(/^https:\/\/neodb\.social/i, state.neoBase || NEO_MIRRORS[0]);
  }

  function neoArea(code) {
    const list = Array.isArray(code) ? code : [code];
    return list
      .map((item) => String(item || "").trim())
      .filter(Boolean)
      .map((item) => NEO_AREA_LABELS[item.toUpperCase()] || item)
      .join("、");
  }

  /* 两字母地区码 → 国旗 emoji */
  function neoFlag(code) {
    const key = String(code || "").trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(key)) return "";
    return key.replace(/[A-Z]/g, (letter) => String.fromCodePoint(127397 + letter.charCodeAt(0)));
  }

  function neoAreaFlags(code) {
    const list = Array.isArray(code) ? code : [code];
    const out = [];
    list
      .map((item) => String(item || "").trim().toUpperCase())
      .filter(Boolean)
      .forEach((key) => {
        /* 台湾用文字，不用旗帜 */
        if (key === "TW") {
          if (!out.includes("中国台湾")) out.push("中国台湾");
          return;
        }
        const flag = neoFlag(key) || NEO_AREA_LABELS[key] || key;
        if (flag && !out.includes(flag)) out.push(flag);
      });
    return out.join(" ");
  }

  function neoHasChinese(text) {
    return /[\u4e00-\u9fa5]/.test(String(text || ""));
  }

  function neoTitles(item) {
    const list = [];
    const push = (text) => {
      const value = String(text || "").trim();
      if (value && !list.includes(value)) list.push(value);
    };
    push(item.display_title);
    push(item.title);
    push(item.orig_title);
    (item.localized_title || []).forEach((entry) => {
      if (String(entry?.lang || "").toLowerCase().startsWith("zh")) push(entry.text);
    });
    return list;
  }

  function neoTitle(item) {
    const list = neoTitles(item);
    return list.find(neoHasChinese) || list[0] || "";
  }

  function neoAliases(item) {
    const main = neoTitle(item);
    const out = [];
    const add = (text) => {
      const value = String(text || "").trim();
      if (!value || value === main || neoHasChinese(value) || out.includes(value)) return;
      out.push(value);
    };
    (item.localized_title || [])
      .filter((entry) => String(entry?.lang || "").toLowerCase().startsWith("en"))
      .forEach((entry) => add(entry.text));
    add(item.orig_title);
    add(item.title);
    return out.slice(0, 2).join(" / ");
  }

  function neoCategory(item, detail) {
    const type = String(detail?.type || item?.type || "");
    const genreText = (detail?.genre || item?.genre || []).map((g) => String(g).toLowerCase()).join(" ");
    const tagText = (detail?.tags || item?.tags || []).map((g) => String(g).toLowerCase()).join(" ");
    const genre = `${genreText} ${tagText}`;
    if (type === "Book" || type === "Edition") return /comic|manga|画集|漫画|绘本|连环画/.test(genre) ? "comic" : "novel";
    if (type === "TVSeason" || type === "TVShow") return /animation|anime|动画/.test(genre) ? "anime" : "series";
    if (type === "Movie") return /animation|anime|动画/.test(genre) ? "anime" : "movie";
    return "";
  }

  function neoTypeLabel(item) {
    const map = { Movie: "电影", TVSeason: "剧集", TVShow: "剧集", Book: "书籍", Edition: "书籍" };
    return map[String(item?.type || "")] || String(item?.type || "");
  }

  async function neoRequest(path) {
    let lastError = new Error("连不上 NeoDB");
    for (const base of neoBases()) {
      try {
        /* 不设 Accept-Language：浏览器会按系统语言自动带上，手动设会被浏览器判为非法请求头 */
        const data = await httpJson(`${base}${path}`, { timeout: 9000, retries: 1 });
        state.neoBase = base;
        return { data, base };
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError;
  }

  async function neoSearch(query) {
    const result = await neoRequest(`/api/catalog/search?query=${encodeURIComponent(query)}`);
    const list = Array.isArray(result.data?.data) ? result.data.data : [];
    state.neoBase = result.base;
    return list
      .filter((item) => NEO_TYPE_KEEP.includes(String(item.type || "")))
      .slice(0, 20)
      .map((item) => ({
        id: `${item.type === "Edition" ? "book" : (item.category || "")}|${item.uuid || ""}`,
        title: neoTitle(item),
        alias: neoAliases(item),
        label: neoTypeLabel(item),
        year: String(item.year || "").slice(0, 4),
        poster: neoImage(item.cover_image_url),
        score: Number(item.rating || 0)
      }));
  }

  const neoPersonCache = new Map();

  function neoPickName(list, langPrefix) {
    const items = Array.isArray(list) ? list : [];
    const hit = items.find((item) => String(item?.lang || "").toLowerCase().startsWith(String(langPrefix || "").toLowerCase()));
    return String(hit?.text || "").trim();
  }

  function neoPickLocalized(list, langs) {
    const items = Array.isArray(list) ? list : [];
    for (const lang of langs) {
      const hit = items.find((item) => String(item?.lang || "").toLowerCase().startsWith(String(lang).toLowerCase()));
      if (hit && String(hit.text || "").trim()) return String(hit.text).trim();
    }
    return "";
  }

  function neoShortEn(text) {
    const value = String(text || "").trim();
    if (!value) return "";
    /* 太长的英文名只保留第一段（名字），避免一长串占满整行 */
    return value.length > 24 ? value.split(/\s+/)[0] : value;
  }

  async function neoPersonInfo(credit) {
    const rawName = neoStripAreaPrefix(credit?.name || "");
    const url = String(credit?.person_url || "");
    let zh = neoHasChinese(rawName) ? rawName : "";
    let en = neoHasChinese(rawName) ? "" : rawName;
    let avatar = "";
    let bio = "";
    let birth = "";
    let death = "";
    if (url) {
      try {
        if (!neoPersonCache.has(url)) {
          const result = await neoRequest(url);
          const data = result.data || {};
          const zhName =
            neoPickName(data.localized_name, "zh-cn") ||
            neoPickName(data.localized_name, "zh-hans") ||
            neoPickName(data.localized_name, "zh") ||
            (neoHasChinese(data.display_name) ? data.display_name : "");
          const enName =
            neoPickName(data.localized_name, "en") ||
            (neoHasChinese(data.display_name) ? "" : data.display_name);
          const bioPick = neoPickLocalized(data.localized_bio, ["zh-cn", "zh-hans", "zh", "zh-tw", "zh-hk", "en"]);
          neoPersonCache.set(url, {
            zh: String(zhName || "").trim(),
            en: String(enName || "").trim(),
            avatar: String(data.cover_image_url || "").trim(),
            bio: String(bioPick || data.bio || "").trim(),
            birth: String(data.birth_date || "").trim(),
            death: String(data.death_date || "").trim()
          });
        }
        const cached = neoPersonCache.get(url);
        if (cached) {
          zh = cached.zh || zh;
          en = cached.en || en;
          avatar = cached.avatar || "";
          bio = cached.bio || "";
          birth = cached.birth || "";
          death = cached.death || "";
        }
      } catch (error) {
        /* 拿不到就只用原名 */
      }
    }
    /* 人名格式：只中文 / 中文(英文)；英文过长只取第一段 */
    let display = zh || neoShortEn(en) || rawName;
    if (state.nameFormat === "zh-en" && zh && en) display = `${zh}(${neoShortEn(en)})`;
    const character = String(credit?.character_name || "").trim();
    const label = character ? `${character}(${display})` : display;
    const original = String(en || "").trim();
    return {
      label,
      person: {
        label,
        name: display,
        original: original && original !== display ? original : "",
        avatar: neoImage(avatar),
        bio: bio.length > 900 ? `${bio.slice(0, 900)}…` : bio,
        character,
        birth,
        death
      }
    };
  }

  async function neoPeopleList(credits, roles, limit) {
    const picked = credits.filter((item) => roles.includes(String(item.role || ""))).slice(0, limit);
    const infos = await Promise.all(picked.map((item) => neoPersonInfo(item)));
    const labels = [];
    const people = [];
    infos.forEach((info) => {
      if (!info || !info.label) return;
      if (!labels.includes(info.label)) labels.push(info.label);
      if (info.person && !people.some((item) => item.label === info.person.label)) people.push(info.person);
    });
    return { labels, people };
  }

  async function neoImport(id, button) {
    const [category, uuid] = String(id).split("|");
    if (!category || !uuid) return;
    const original = button?.textContent || "导入";
    if (button) { button.disabled = true; button.textContent = "导入中…"; }
    try {
      let detail = null;
      try {
        const result = await neoRequest(`/api/${category}/${uuid}`);
        detail = result.data || null;
        state.neoBase = result.base;
      } catch (error) {
        detail = null;
      }
      if (!detail) throw new Error("拿不到详情，稍后再试");
      const credits = Array.isArray(detail.credits) ? detail.credits : [];
      let areaCodes = detail.area || detail.origin_country || [];
      /* 书籍没有 area：从作者名的「[日本]」前缀里认，再退到作者数组本身 */
      if (!areaCodes.length) {
        const creditNames = credits.map((item) => item.name).filter(Boolean);
        const guess =
          neoCountryFromNames(creditNames) ||
          neoCountryFromNames(Array.isArray(detail.author) ? detail.author : []);
        if (guess) areaCodes = [guess];
        else {
          const publisher = String(detail.pub_house || detail.publisher || "");
          const langs = (Array.isArray(detail.language) ? detail.language : [detail.language]).join(" ").toLowerCase();
          if (/出版社|出版公司|书局|出版集团/.test(publisher) && langs.includes("zh")) areaCodes = ["CN"];
        }
      }
      /* 国家统一用国旗 emoji；缺码的国家仍回退中文名 */
      const area = neoAreaFlags(areaCodes) || neoArea(areaCodes);
      const isBook = ["Book", "Edition", "book"].includes(String(detail.type || category));
      const authorRoles = isBook ? ["author", "playwright"] : ["director", "playwright"];
      let authorInfo = await neoPeopleList(credits, authorRoles, 3);
      if (!authorInfo.labels.length && Array.isArray(detail.author) && detail.author.length) {
        const names = detail.author.map((name) => neoStripAreaPrefix(name)).filter(Boolean).slice(0, 3);
        authorInfo = {
          labels: names,
          people: names.map((name) => ({ label: name, name, original: "", avatar: "", bio: "", character: "", birth: "", death: "" }))
        };
      }
      const actorCredits = credits.filter((item) => String(item.role || "") === "actor");
      const leadInfo = await neoPeopleList(actorCredits.slice(0, 4), ["actor"], 4);
      const supportInfo = await neoPeopleList(actorCredits.slice(4, 8), ["actor"], 4);
      const people = [];
      [authorInfo, leadInfo, supportInfo].forEach((group) => {
        group.people.forEach((person) => {
          if (people.length < 12 && !people.some((item) => item.label === person.label)) people.push(person);
        });
      });
      const filled = await applyEntryDataToForm({
        category: neoCategory({ type: detail?.type || (category === "book" ? "Edition" : category) }, detail) || (category === "book" ? "novel" : "movie"),
        title: neoTitle(detail),
        alias: neoAliases(detail),
        author: authorInfo.labels.join(", "),
        country: area,
        date: String(detail.release_date || detail.opening_date || detail.pub_year || detail.year || "").trim(),
        leadRole: leadInfo.labels.join(", "),
        supportRole: supportInfo.labels.join(", "),
        posterUrl: neoImage(detail.cover_image_url)
      });
      if (people.length) {
        writePeopleList(people);
        refreshPeopleEditor();
      }
      if (!filled) { closeModal(); return; }
      closeModal();
      showToast("已填入表单，检查后保存", "success");
    } catch (error) {
      showToast(error.message || "导入失败", "error");
    } finally {
      if (button) { button.disabled = false; button.textContent = original; }
    }
  }

  /* ---------- Bangumi ---------- */
  function bgmImage(item, size = "small") {
    const images = item?.images || {};
    return images[size] || images.common || images.medium || images.large || images.grid || "";
  }

  function bgmTitle(item) {
    return String(item?.name_cn || item?.name || "").trim();
  }

  function bgmAlias(item) {
    const name = String(item?.name || "").trim();
    return name && name !== bgmTitle(item) ? name : "";
  }

  function bgmDate(item) {
    return String(item?.date || item?.air_date || "").trim();
  }

  function bgmInfobox(subject, keys) {
    const list = Array.isArray(subject?.infobox) ? subject.infobox : [];
    for (const key of keys) {
      const row = list.find((item) => String(item.key || "").trim() === key);
      if (!row) continue;
      const raw = row.value;
      const values = Array.isArray(raw) ? raw : [raw];
      const text = values
        .map((entry) => (entry && typeof entry === "object" ? String(entry.v || entry.k || "").trim() : String(entry || "").trim()))
        .filter(Boolean)
        .join("、");
      if (text) return text;
    }
    return "";
  }

  function bgmCategory(subject) {
    const type = Number(subject?.type);
    const tags = (subject?.tags || []).map((tag) => tag.name || "").join(" ");
    const info = bgmInfobox(subject, ["放送类型", "类型", "平台", "出版社", "国家/地区"]);
    const blob = `${tags} ${info}`;
    if (type === 2) return "anime";
    if (type === 1) return /漫画|画集|画册|comic|manga/i.test(blob) ? "comic" : "novel";
    if (type === 6) return /电视剧|连续剧|日剧|美剧|韩剧|英剧|剧集|网络剧|\bTV\b/i.test(blob) ? "series" : "movie";
    return "movie";
  }

  async function bgmSearch(query) {
    let items = [];
    let lastError = null;
    try {
      /* v0 搜索：一次拿全部类型（POST，可能被跨域预检拦下） */
      const payload = await httpJson(`${bgmBase()}/v0/search/subjects?limit=12&offset=0`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        timeout: 6000,
        retries: 1,
        body: JSON.stringify({ keyword: query, filter: { type: [1, 2, 6] } })
      });
      if (Array.isArray(payload?.data)) items = payload.data;
    } catch (error) {
      lastError = error;
    }
    if (!items.length) {
      /* 退回旧的 GET 搜索（简单请求，不会被预检拦），先只查一个类型探路 */
      for (const type of [2, 6, 1]) {
        try {
          const data = await httpJson(`${bgmBase()}/search/subject/${encodeURIComponent(query)}?type=${type}&responseGroup=small&max_results=8`, { retries: 1 });
          (data?.list || []).forEach((item) => items.push(item));
        } catch (error) {
          lastError = error;
          /* 连不上就不要再试另外两个类型，否则会空转一分钟 */
          if (/连不上|超时/.test(error.message || "")) break;
        }
      }
      if (!items.length && lastError) throw lastError;
    }
    const seen = new Set();
    return items
      .filter((item) => [1, 2, 6].includes(Number(item.type)))
      .filter((item) => {
        if (seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
      })
      .slice(0, 20)
      .map((item) => ({
        id: item.id,
        title: bgmTitle(item),
        alias: bgmAlias(item),
        label: BGM_TYPE_LABELS[Number(item.type)] || "",
        year: bgmDate(item).slice(0, 4),
        poster: bgmImage(item),
        score: Number(item.score || item.rating?.score || 0)
      }));
  }

  async function bgmImport(id, button) {
    const originalText = button?.textContent || "导入";
    if (button) { button.disabled = true; button.textContent = "导入中…"; }
    try {
      const subject = await httpJson(`${bgmBase()}/v0/subjects/${id}`);
      const category = bgmCategory(subject);
      const authorKeys = category === "movie" || category === "series"
        ? ["导演", "编剧"]
        : category === "anime" ? ["动画制作", "原作"] : ["作者", "原作", "出版社"];
      let characters = [];
      try {
        const data = await httpJson(`${bgmBase()}/v0/subjects/${id}/characters`);
        if (Array.isArray(data)) characters = data;
      } catch (error) {
        characters = [];
      }
      const lead = characters.filter((person) => /主角/.test(String(person.relation || ""))).map((person) => String(person.name || "").trim()).filter(Boolean);
      const support = characters.filter((person) => /配角|客串/.test(String(person.relation || ""))).map((person) => String(person.name || "").trim()).filter(Boolean);
      const actors = bgmInfobox(subject, ["主演"]);
      const filled = await applyEntryDataToForm({
        category,
        title: bgmTitle(subject),
        alias: bgmAlias(subject),
        author: bgmInfobox(subject, authorKeys) || bgmInfobox(subject, ["原作", "作者", "动画制作", "出版社"]),
        country: bgmInfobox(subject, ["国家/地区", "国家", "地区", "制片国家/地区"]),
        date: bgmDate(subject),
        leadRole: lead.length ? lead.slice(0, 4).join("、") : actors,
        supportRole: support.length ? support.slice(0, 6).join("、") : "",
        posterUrl: bgmImage(subject, "large") || bgmImage(subject, "common")
      });
      if (!filled) { closeModal(); return; }
      closeModal();
      showToast("已填入表单，检查后保存", "success");
    } catch (error) {
      showToast(error.message || "导入失败", "error");
      if (button) { button.disabled = false; button.textContent = originalText; }
    }
  }

  /* ---------- 搜索弹窗 ---------- */
  function searchResultMarkup(item) {
    const meta = [item.label, item.year, item.score ? Number(item.score).toFixed(1) : ""].filter(Boolean).join(" · ");
    return `
      <div class="tmdb-result">
        <div class="tmdb-poster">${item.poster ? `<img src="${escapeAttr(item.poster)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<span>无封面</span>`}</div>
        <div class="tmdb-info">
          <strong>${escapeHtml(item.title || "（无标题）")}</strong>
          <p class="tmdb-meta">${escapeHtml(meta)}</p>
          ${item.alias ? `<p class="tmdb-sub">${escapeHtml(item.alias)}</p>` : ""}
          <button class="button primary" type="button" data-action="search-import" data-id="${escapeAttr(String(item.id))}">导入</button>
        </div>
      </div>`;
  }

  function openSearchModal() {
    state.searchResults = [];
    const source = searchSource();
    const hint = source === "off"
      ? "搜索已关闭，用下面的「手动添加」。"
      : source === "tmdb" && !tmdbBaseUrl()
        ? "还没有填 TMDB 代理地址，先到设置页填；或直接用手动添加。"
        : "搜到之后点「导入」，会填进当前表单，检查后可再改。";
    openModal(`
      <h2>搜索导入</h2>
      <div class="tmdb-search-row">
        <input class="input" id="search-query" type="search" autocomplete="off" placeholder="${source === "bangumi" ? "中文名或原名都可以" : "片名 / 剧名"}">
        <button class="button primary" type="button" data-action="search-run">搜索</button>
      </div>
      <div class="tmdb-results" id="search-results"><p class="detail-empty">${escapeHtml(hint)}</p></div>
      <div class="modal-actions">
        <button class="button" type="button" data-action="close-modal">关闭</button>
      </div>
    `);
    const input = document.querySelector("#search-query");
    input?.focus();
    input?.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        searchRun();
      }
    });
  }

  async function searchRun() {
    const query = String(document.querySelector("#search-query")?.value || "").trim();
    const box = document.querySelector("#search-results");
    if (!query || !box) return;
    const source = searchSource();
    if (source === "off") {
      box.innerHTML = `<p class="detail-empty">搜索已关闭，用「手动添加」。</p>`;
      return;
    }
    if (source === "tmdb" && !tmdbBaseUrl()) {
      box.innerHTML = `<p class="detail-empty">还没有填 TMDB 代理地址，先到设置页填。</p>`;
      return;
    }
    const startedAt = Date.now();
    box.innerHTML = `<p class="detail-empty">搜索中…<span id="search-tick">0 秒</span></p>`;
    const ticker = window.setInterval(() => {
      const tick = document.querySelector("#search-tick");
      if (tick) tick.textContent = `${Math.round((Date.now() - startedAt) / 1000)} 秒`;
    }, 500);
    try {
      if (source === "neodb") {
        state.searchResults = await neoSearch(query);
      } else if (source === "bangumi") {
        state.searchResults = await bgmSearch(query);
      } else {
        const data = await tmdbRequest("/search", { q: query });
        state.searchResults = (data.results || []).map((item) => ({
          id: item.id,
          title: item.title || "",
          alias: item.original_title && item.original_title !== item.title ? item.original_title : "",
          label: item.media_type === "tv" ? "剧集" : "电影",
          year: String(item.date || "").slice(0, 4),
          poster: tmdbPosterUrl(item.poster_path),
          score: Number(item.vote_average || 0),
          posterPath: item.poster_path || "",
          mediaType: item.media_type || "movie",
          date: item.date || ""
        }));
      }
    } catch (error) {
      window.clearInterval(ticker);
      state.searchResults = [];
      box.innerHTML = `<p class="detail-empty">${escapeHtml(error.message || "搜索失败")}</p>`;
      return;
    }
    window.clearInterval(ticker);
    box.innerHTML = state.searchResults.length
      ? state.searchResults.map(searchResultMarkup).join("")
      : `<p class="detail-empty">暂无结果</p>`;
  }

  async function searchImport(id, button) {
    const item = state.searchResults.find((candidate) => String(candidate.id) === String(id));
    if (!item) return;
    if (searchSource() === "neodb") {
      await neoImport(item.id, button);
      return;
    }
    if (searchSource() === "bangumi") {
      await bgmImport(item.id, button);
      return;
    }
    const originalText = button?.textContent || "导入";
    if (button) { button.disabled = true; button.textContent = "导入中…"; }
    try {
      const isMovie = item.mediaType !== "tv";
      const detail = await tmdbRequest(isMovie ? `/movie/${item.id}` : `/tv/${item.id}`, isMovie ? { credits: "1" } : {});
      const posterPath = detail.poster_path || item.posterPath || "";
      const filled = await applyEntryDataToForm({
        category: isMovie ? "movie" : "series",
        title: detail.title || item.title,
        alias: detail.original_title || item.alias || "",
        author: (detail.directors || []).join(" / "),
        country: (detail.countries || []).join(" / "),
        date: detail.date || item.date || "",
        posterUrl: posterPath ? tmdbPosterUrl(posterPath, "w500") : ""
      });
      if (!filled) { closeModal(); return; }
      closeModal();
      showToast("已填入表单，检查后保存", "success");
    } catch (error) {
      showToast(error.message || "导入失败", "error");
      if (button) { button.disabled = false; button.textContent = originalText; }
    }
  }

  function sectionHeadHtml(sectionId) {
    const section = REVIEW_SECTION_MAP[sectionId];
    return section ? `<span class="rv-head" contenteditable="false">${section.emoji}<span class="rv-name">${escapeHtml(section.name)}</span></span>&nbsp;&nbsp;` : "";
  }

  async function setCoverFromUrl(form, url) {
    if (!url) return false;
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error("cover");
      const blob = await response.blob();
      if (!blob.type.startsWith("image/")) throw new Error("cover");
      const asset = await prepareImageAsset(new File([blob], "cover", { type: blob.type }), 1400);
      form.dataset.coverAssetId = asset.id;
      delete form.dataset.coverUrl;
      delete form.dataset.removeCover;
      const preview = document.querySelector("#cover-preview");
      if (preview) preview.innerHTML = `<img src="${escapeAttr(assetUrl(asset.id))}" alt="封面预览">`;
      return true;
    } catch (error) {
      /* 对方不给 CORS 时存不进本地库，那就先按在线封面用，显示不受影响 */
      form.dataset.coverUrl = url;
      delete form.dataset.coverAssetId;
      delete form.dataset.removeCover;
      const preview = document.querySelector("#cover-preview");
      if (preview) preview.innerHTML = `<img src="${escapeAttr(url)}" alt="封面预览" referrerpolicy="no-referrer">`;
      showToast("封面用了在线地址（离线时不显示，可手动换成本地图）");
      return false;
    }
  }

  /* 把整理好的数据填进当前表单（搜索导入与手动添加共用） */
  async function applyEntryDataToForm(data) {
    const form = document.querySelector("#entry-form");
    if (!form) return false;
    const targetCategory = CATEGORY_MAP[data.category] ? data.category : (data.mediaType === "tv" ? "series" : "movie");
    const categorySelect = document.querySelector("#entry-category");
    if (categorySelect && categorySelect.tagName === "SELECT" && categorySelect.value !== targetCategory) {
      categorySelect.value = targetCategory;
      categorySelect.dispatchEvent(new Event("change", { bubbles: true }));
    }
    const setValue = (selector, value) => {
      const element = document.querySelector(selector);
      if (element && value) element.value = value;
    };
    setValue("#entry-title", data.title);
    setValue("#entry-alias", data.alias);
    setValue("#entry-author", data.author);
    setValue("#entry-country", data.country);
    setValue("#entry-lead-role", data.leadRole);
    setValue("#entry-support-role", data.supportRole);
    const peopleInput = document.querySelector("#entry-people");
    if (peopleInput) peopleInput.value = Array.isArray(data.people) && data.people.length ? JSON.stringify(data.people) : "";
    if (data.overview) {
      setValue("#entry-summary", String(data.overview).slice(0, 180));
      const editor = document.querySelector("#detail-editor");
      if (editor && !editor.textContent.replace(/\u00a0/g, " ").trim()) {
        editor.innerHTML = `<p data-sec="summary">${sectionHeadHtml("summary")}${escapeHtml(String(data.overview).slice(0, 400))}</p>`;
      }
    }
    if (data.date) {
      const releaseInput = document.querySelector("#entry-release-value");
      if (releaseInput) {
        releaseInput.value = data.date;
        refreshDateField("entry-release");
      }
    }
    if (data.posterUrl) await setCoverFromUrl(form, data.posterUrl);
    return true;
  }

  function renderRoute() {
    installDragSort();
    if (!window.__cbRangeBound) {
      window.__cbRangeBound = true;
      document.addEventListener("selectionchange", rememberEditorRange);
    }
    state.route = parseRoute();
    const app = document.querySelector("#app");
    if (!app) return;
    closeActionMenu();
    if (state.route.name === "home") app.innerHTML = renderHome();
    else if (state.route.name === "category") app.innerHTML = renderCategoryPage(CATEGORY_MAP[state.route.category] ? state.route.category : "movie");
    else if (state.route.name === "entry") {
      const entry = state.entries.find((item) => item.id === state.route.id);
      app.innerHTML = entry ? renderDetail(entry) : `<div class="empty-state"><strong>找不到这条记录</strong><button class="button primary" type="button" data-action="go-home">返回首页</button></div>`;
    } else if (state.route.name === "collection") app.innerHTML = renderCollectionPage(state.route.collection, state.route.value);
    else if (state.route.name === "new") app.innerHTML = renderEntryForm(null, CATEGORY_MAP[state.newEntryCategory] ? state.newEntryCategory : null);
    else if (state.route.name === "edit") {
      const entry = state.entries.find((item) => item.id === state.route.id);
      app.innerHTML = entry ? renderEntryForm(entry, entry.category) : `<div class="empty-state"><strong>找不到这条记录</strong><button class="button primary" type="button" data-action="go-home">返回首页</button></div>`;
    } else if (state.route.name === "skim") app.innerHTML = renderSkimPage();
    else if (state.route.name === "settings") app.innerHTML = renderSettings();
    else app.innerHTML = renderHome();

    hydrateIcons(app);
    bindRouteEvents();
    if (state.route.name === "home") {
      renderHomeResults();
      bindHomeSearch();
    }
    const scrollTargetId = state.scrollTarget || "";
    state.scrollTarget = "";
    const target = scrollTargetId ? document.getElementById(scrollTargetId) : null;
    if (target) {
      target.scrollIntoView({ block: "start", behavior: "auto" });
      window.requestAnimationFrame(() => target.querySelector("textarea, input")?.focus({ preventScroll: true }));
    } else {
      window.scrollTo({ top: 0, behavior: "auto" });
    }
    app.focus({ preventScroll: true });
  }

  function bindHomeSearch() {
    const input = document.querySelector("#home-search");
    if (!input) return;
    input.addEventListener("input", () => {
      state.searchQuery = input.value;
      const clearButton = document.querySelector("[data-action='clear-search']");
      if (state.searchQuery && !clearButton) input.insertAdjacentHTML("afterend", `<button class="clear-search" type="button" data-action="clear-search" aria-label="清空搜索">${icon("close")}</button>`);
      else if (!state.searchQuery && clearButton) clearButton.remove();
      window.clearTimeout(state.searchTimer);
      state.searchTimer = window.setTimeout(renderHomeResults, 200);
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        input.value = "";
        state.searchQuery = "";
        renderRoute();
      }
    });
  }

  function bindRouteEvents() {
    const sortSelect = document.querySelector("#sort-select");
    if (sortSelect) sortSelect.addEventListener("change", () => {
      state.sortBy = sortSelect.value;
      renderRoute();
    });
    const form = document.querySelector("#entry-form");
    if (form) bindEntryForm(form);
    const skimForm = document.querySelector("#skim-form");
    if (skimForm) skimForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      await saveSkim(state.skimEditingId || "");
    });
    const excerptImageInput = document.querySelector("#excerpt-image-file");
    if (excerptImageInput) {
      excerptImageInput.addEventListener("change", async () => {
        const file = excerptImageInput.files?.[0];
        if (!file) return;
        try {
          const asset = await prepareImageAsset(file, 1600);
          state.excerptImageId = asset.id;
          refreshExcerptImageEditor();
        } catch (error) {
          showToast(error.message || "图片处理失败", "error");
        }
        excerptImageInput.value = "";
      });
    }
  }

  function bindEntryForm(form) {
    const peopleInput = document.querySelector("#entry-people");
    if (peopleInput) {
      state.currentPeople = readPeopleList();
      refreshCastPreview();
      ["#entry-lead-role", "#entry-support-role"].forEach((selector) => {
        document.querySelector(selector)?.addEventListener("input", refreshCastPreview);
      });
    }
    const categorySelect = document.querySelector("#entry-category");
    const coverInput = document.querySelector("#cover-file");
    const reviewInput = document.querySelector("#review-image-file");
    const editor = document.querySelector("#detail-editor");
    const ratingInput = document.querySelector("#rating-input");
    if (ratingInput) {
      ratingInput.addEventListener("input", () => {
        if (ratingInput.value === "") return;
        const value = Number(ratingInput.value);
        if (!Number.isFinite(value)) return;
        setRating(value, false);
      });
      ratingInput.addEventListener("blur", () => {
        const value = Number(ratingInput.value);
        setRating(ratingInput.value !== "" && Number.isFinite(value) ? value : 0);
      });
    }

    categorySelect?.addEventListener("change", () => {
      const next = categorySelect.value;
      const wrap = document.querySelector("#sub-picker-wrap");
      if (!wrap) return;
      const previous = Array.from(document.querySelectorAll('input[name="entry-subcategory"]:checked')).map((input) => input.value);
      const allowed = new Set(subcategoriesForCategory(next).map((item) => item.id));
      const kept = previous.filter((id) => allowed.has(id));
      const removed = previous.length - kept.length;
      wrap.innerHTML = subcategoryPickerMarkup(next, kept);
      if (removed > 0) showToast(`已移除 ${removed} 个不属于「${categoryLabel(next)}」的子分类`);
    });

    const statusSelect = document.querySelector("#entry-status");
    statusSelect?.addEventListener("change", () => {
      const field = document.querySelector("#entry-progress-field");
      if (field) field.classList.toggle("is-hidden", !progressVisible(statusSelect.value));
    });
    document.querySelector("[data-action='choose-cover']")?.addEventListener("click", () => coverInput?.click());
    document.querySelector("[data-action='remove-cover']")?.addEventListener("click", () => {
      const preview = document.querySelector("#cover-preview");
      if (preview) preview.innerHTML = `<div class="placeholder">未上传</div>`;
      form.dataset.removeCover = "1";
      form.dataset.coverUrl = "";
      delete form.dataset.coverAssetId;
      document.querySelector("[data-action='remove-cover']")?.remove();
    });
    coverInput?.addEventListener("change", async () => {
      const file = coverInput.files?.[0];
      if (!file) return;
      try {
        const asset = await prepareImageAsset(file, 1400);
        form.dataset.coverAssetId = asset.id;
        delete form.dataset.removeCover;
        const preview = document.querySelector("#cover-preview");
        if (preview) preview.innerHTML = `<img src="${escapeAttr(assetUrl(asset.id))}" alt="封面预览">`;
      } catch (error) {
        showToast(error.message || "图片处理失败", "error");
      }
      coverInput.value = "";
    });

    document.querySelector("[data-action='insert-review-image']")?.addEventListener("click", () => reviewInput?.click());
    reviewInput?.addEventListener("change", async () => {
      const files = Array.from(reviewInput.files || []);
      for (const [index, file] of files.entries()) {
        try {
          const asset = await prepareImageAsset(file, 1600);
          const mark = `cb-img-${Date.now()}-${index}`;
          editor?.focus();
          document.execCommand("insertHTML", false, `<p data-mark="${mark}"><img data-cinebook-image="${escapeAttr(asset.id)}" src="${escapeAttr(assetUrl(asset.id))}" alt="${escapeAttr(file.name || "评价图片")}"></p>`);
          const holder = editor?.querySelector(`p[data-mark="${mark}"]`);
          if (holder) {
            holder.removeAttribute("data-mark");
            const image = holder.querySelector("img");
            image?.removeAttribute("data-mark");
            placeCaretAround(image || holder, true);
          }
        } catch (error) {
          showToast(error.message || "图片插入失败", "error");
        }
      }
      reviewInput.value = "";
    });

    editor?.addEventListener("click", (event) => {
      const image = event.target.closest("img[data-cinebook-image]");
      if (!image) return;
      event.preventDefault();
      placeCaretAround(image, true);
    });

    editor?.addEventListener("keydown", (event) => {
      if (event.key !== "Backspace" && event.key !== "Delete") return;
      const selection = window.getSelection();
      if (!selection.rangeCount || !selection.isCollapsed) return;
      const target = adjacentEditorElement(editor, selection.getRangeAt(0), event.key === "Backspace" ? "before" : "after", "img[data-cinebook-image], hr.cb-divider");
      if (!target) return;
      event.preventDefault();
      target.remove();
      syncEditorToolbar();
    });

    document.querySelectorAll("[data-editor-command]").forEach((button) => {
      button.addEventListener("mousedown", (event) => event.preventDefault());
      button.addEventListener("click", () => {
        editor?.focus();
        const command = button.dataset.editorCommand;
        if (command === "heading") toggleHeading(editor);
        else if (command === "divider") insertDivider(editor);
        else document.execCommand(command, false, null);
        syncEditorToolbar();
      });
    });

    /* 段落下拉 + 插入 */
    const sectionMenu = document.querySelector("#editor-section-menu");
    document.querySelector("[data-action='toggle-section-menu']")?.addEventListener("mousedown", (event) => event.preventDefault());
    document.querySelector("[data-action='toggle-section-menu']")?.addEventListener("click", () => {
      if (!sectionMenu) return;
      sectionMenu.hidden = !sectionMenu.hidden;
      updateEditorDock();
    });
    sectionMenu?.querySelectorAll("[data-action='insert-section']").forEach((button) => {
      button.addEventListener("mousedown", (event) => event.preventDefault());
      button.addEventListener("click", () => {
        editor?.focus();
        insertSectionBlock(editor, button.dataset.sec || "");
        sectionMenu.hidden = true;
        syncEditorToolbar();
        updateEditorDock();
      });
    });

    /* 六维数值联动 */
    const dimEditor = document.querySelector("#dim-editor");
    dimEditor?.addEventListener("input", () => {
      const preview = document.querySelector("#hex-inline-preview");
      if (preview) preview.innerHTML = hexChartMarkup(readDimScoresFromForm(), { compact: true });
    });

    /* 键盘上方浮动工具条 */
    if (!window.__cbDockBound) {
      window.__cbDockBound = true;
      window.visualViewport?.addEventListener("resize", updateEditorDock);
      window.visualViewport?.addEventListener("scroll", updateEditorDock);
      window.addEventListener("orientationchange", () => window.setTimeout(updateEditorDock, 200));
    }
    editor?.addEventListener("pointerdown", () => {
      const menu = document.querySelector("#editor-section-menu");
      if (menu) menu.hidden = true;
    });
    editor?.addEventListener("focus", updateEditorDock);
    editor?.addEventListener("blur", () => window.setTimeout(updateEditorDock, 120));

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      await saveEntryForm(form);
    });
  }

  async function sha256Hex(blob) {
    if (!window.crypto?.subtle?.digest) return uid("asset");
    const digest = await window.crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  async function prepareImageAsset(file, maxDimension) {
    const asset = await compressImage(file, maxDimension);
    const existing = state.assetsById.get(asset.id);
    if (existing) return existing;
    state.formAssets.set(asset.id, asset);
    state.assetsById.set(asset.id, asset);
    return asset;
  }

  async function compressImage(file, maxDimension) {
    if (!file || !file.type.startsWith("image/")) throw new Error("请选择图片文件");
    const bitmap = await new Promise((resolve, reject) => {
      if ("createImageBitmap" in window) createImageBitmap(file).then(resolve).catch(reject);
      else {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error("无法读取图片"));
        image.src = URL.createObjectURL(file);
      }
    });
    const width = bitmap.width || bitmap.naturalWidth;
    const height = bitmap.height || bitmap.naturalHeight;
    const scale = Math.min(1, maxDimension / Math.max(width, height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext("2d", { alpha: false });
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    if (bitmap.close) bitmap.close();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/webp", .84)) || await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", .86));
    if (!blob) throw new Error("图片压缩失败");
    const mimeType = blob.type || "image/jpeg";
    const extension = mimeType.includes("webp") ? "webp" : mimeType.includes("png") ? "png" : "jpg";
    const id = await sha256Hex(blob);
    return { id, hash: id, refCount: 0, blob, mimeType, filename: `${id}.${extension}`, originalName: file.name || "", createdAt: new Date().toISOString() };
  }

  function formRating() {
    const raw = Number(document.querySelector("#rating-input")?.value);
    const fallback = Number(document.querySelector("#rating-picker")?.dataset.rating || 0);
    const value = Number.isFinite(raw) ? raw : fallback;
    return Math.round(clamp(value, 0, 5) * 10) / 10;
  }

  /* ===== 详细评价编辑器：小标题 / 隔断 / 图片光标 ===== */
  function caretBlock(editor, range) {
    let node = range.startContainer;
    if (node.nodeType === Node.TEXT_NODE) node = node.parentNode;
    while (node && node.parentNode !== editor) node = node.parentNode;
    return node && node !== editor && editor.contains(node) ? node : null;
  }

  function placeCaretAtElementEdge(element, atStart) {
    if (!element) return;
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(Boolean(atStart));
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function placeCaretAround(element, after) {
    if (!element || !element.parentNode) return;
    const parent = element.parentNode;
    const index = Array.prototype.indexOf.call(parent.childNodes, element);
    const range = document.createRange();
    range.setStart(parent, index + (after ? 1 : 0));
    range.collapse(true);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function splitBlockAt(block, range) {
    const head = document.createRange();
    head.selectNodeContents(block);
    head.setEnd(range.startContainer, range.startOffset);
    const tail = document.createRange();
    tail.selectNodeContents(block);
    tail.setStart(range.startContainer, range.startOffset);
    return { before: head.cloneContents(), after: tail.cloneContents() };
  }

  function fragmentHasContent(fragment) {
    if (fragment.textContent.trim()) return true;
    return Array.from(fragment.querySelectorAll("*")).some((node) => node.tagName !== "BR");
  }

  function toggleHeading(editor) {
    if (!editor) return;
    const selection = window.getSelection();
    if (!selection.rangeCount) return;
    const range = selection.getRangeAt(0);
    const block = caretBlock(editor, range);

    /* 光标直接在编辑器里（空编辑器）：就地插入一个小标题块 */
    if (!block) {
      const heading = document.createElement("h2");
      heading.appendChild(document.createElement("br"));
      const insert = range.cloneRange();
      insert.collapse(true);
      insert.insertNode(heading);
      placeCaretAtElementEdge(heading, true);
      return;
    }

    /* 已在标题里：整块还原成普通段落 */
    if (/^H[1-6]$/.test(block.tagName)) {
      const paragraph = document.createElement("p");
      while (block.firstChild) paragraph.appendChild(block.firstChild);
      block.replaceWith(paragraph);
      placeCaretAtElementEdge(paragraph, false);
      return;
    }

    /* 光标处断块：前文留在正文，后文也不动，中间插入空小标题 */
    const { before, after } = splitBlockAt(block, range);
    const nodes = [];
    if (fragmentHasContent(before)) {
      const paragraph = document.createElement("p");
      paragraph.appendChild(before);
      nodes.push(paragraph);
    }
    const heading = document.createElement("h2");
    heading.appendChild(document.createElement("br"));
    nodes.push(heading);
    if (fragmentHasContent(after)) {
      const paragraph = document.createElement("p");
      paragraph.appendChild(after);
      nodes.push(paragraph);
    }
    block.replaceWith(...nodes);
    placeCaretAtElementEdge(heading, true);
  }

  function insertDivider(editor) {
    if (!editor) return;
    const mark = `cb-divider-${Date.now()}`;
    document.execCommand("insertHTML", false, `<hr class="cb-divider" data-mark="${mark}">`);
    const divider = editor.querySelector(`hr[data-mark="${mark}"]`);
    if (!divider) return;
    divider.removeAttribute("data-mark");
    placeCaretAround(divider, true);
  }

  function adjacentEditorElement(editor, range, direction, selector) {
    const container = range.startContainer;
    if (container.nodeType !== Node.TEXT_NODE) {
      const index = range.startOffset + (direction === "before" ? -1 : 0);
      const child = container.childNodes[index];
      return child && child.nodeType === 1 && child.matches(selector) ? child : null;
    }
    if (direction === "before" && range.startOffset > 0) return null;
    if (direction === "after" && range.startOffset < container.length) return null;
    const sibling = direction === "before" ? container.previousSibling : container.nextSibling;
    return sibling && sibling.nodeType === 1 && sibling.matches(selector) ? sibling : null;
  }

  function syncEditorToolbar() {
    const editor = document.querySelector("#detail-editor");
    if (!editor || !editor.parentElement) return;
    const selection = window.getSelection();
    if (!selection.rangeCount) return;
    const range = selection.getRangeAt(0);
    if (!editor.contains(range.startContainer)) return;
    const block = caretBlock(editor, range);
    editor.parentElement.querySelectorAll(".editor-toolbar button[data-editor-command]").forEach((button) => {
      const command = button.dataset.editorCommand;
      let active = false;
      if (command === "heading") active = Boolean(block && block.tagName === "H2");
      else if (command !== "divider") {
        try { active = document.queryCommandState(command); } catch (error) { active = false; }
      }
      button.classList.toggle("is-active", active);
    });
  }

  /* ===== 六维分布图 ===== */
  function hexPoint(angleDeg, radius) {
    const rad = (angleDeg * Math.PI) / 180;
    return [160 + radius * Math.cos(rad), 150 + radius * Math.sin(rad)];
  }

  function dimScoresOf(entry) {
    return normalizeDimScores(entry?.dimScores);
  }

  function hasAnyDimScore(entry) {
    const scores = dimScoresOf(entry);
    return AXIS_SECTIONS.some((axis) => scores[axis.id] > 0);
  }

  function hexChartMarkup(scores, options = {}) {
    const compact = options.compact === true;
    const values = normalizeDimScores(scores);
    const radius = 104;
    const rings = [1, 2, 3, 4, 5].map((step) => {
      const points = AXIS_SECTIONS.map((axis) => hexPoint(axis.angle, (radius * step) / 5).map((n) => n.toFixed(1)).join(",")).join(" ");
      return `<polygon class="hex-ring" points="${points}"></polygon>`;
    }).join("");
    const spokes = AXIS_SECTIONS.map((axis) => {
      const [x, y] = hexPoint(axis.angle, radius);
      return `<line class="hex-spoke" x1="160" y1="150" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}"></line>`;
    }).join("");
    const crosses = [0, 1, 2].map((index) => {
      const [x1, y1] = hexPoint(AXIS_SECTIONS[index].angle, radius);
      const [x2, y2] = hexPoint(AXIS_SECTIONS[index + 3].angle, radius);
      return `<line class="hex-cross" x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"></line>`;
    }).join("");
    const shape = AXIS_SECTIONS.map((axis) => {
      const [x, y] = hexPoint(axis.angle, (radius * values[axis.id]) / 5);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(" ");
    const dots = AXIS_SECTIONS.map((axis) => {
      const [x, y] = hexPoint(axis.angle, (radius * values[axis.id]) / 5);
      return `<circle class="hex-dot" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.6"></circle>`;
    }).join("");
    const labels = AXIS_SECTIONS.map((axis) => {
      const [x, y] = hexPoint(axis.angle, radius * 1.3);
      return `<button class="hex-label" type="button" data-action="hex-label" data-sec="${axis.id}" style="left:${((x / 320) * 100).toFixed(2)}%;top:${((y / 300) * 100).toFixed(2)}%">${escapeHtml(axis.name)}<small>${values[axis.id].toFixed(1)}</small></button>`;
    }).join("");
    return `
      <div class="hex-wrap${compact ? " compact" : ""}">
        <svg class="hex-svg" viewBox="0 0 320 300" role="img" aria-label="六维分布图">
          ${rings}${spokes}${crosses}
          <polygon class="hex-shape" points="${shape}"></polygon>
          ${dots}
        </svg>
        ${labels}
      </div>
    `;
  }

  function readDimScoresFromForm() {
    const scores = {};
    AXIS_SECTIONS.forEach((axis) => {
      const input = document.querySelector(`[data-dim="${axis.id}"]`);
      const value = Number(input?.value);
      scores[axis.id] = Number.isFinite(value) ? Math.round(clamp(value, 0, 5) * 10) / 10 : 0;
    });
    return scores;
  }

  /* ===== 结构化段落：梗概 / 剧情 / ... / 缺陷 ===== */
  function sectionText(html, sectionId) {
    if (!html) return "";
    const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
    const blocks = Array.from(doc.body.children);
    let active = false;
    const lines = [];
    blocks.forEach((block) => {
      const mark = block.getAttribute("data-sec");
      if (mark) active = mark === sectionId;
      if (!active) return;
      if (block.tagName === "HR") return;
      const clone = block.cloneNode(true);
      clone.querySelectorAll(".rv-head").forEach((head) => head.remove());
      const text = clone.textContent.replace(/[ \t]+/g, " ").replace(/\n{2,}/g, "\n").trim();
      if (text) lines.push(text);
    });
    return lines.join("\n");
  }

  function sectionHeadNode(section) {
    const head = document.createElement("span");
    head.className = "rv-head";
    head.setAttribute("contenteditable", "false");
    head.appendChild(document.createTextNode(section.emoji));
    const name = document.createElement("span");
    name.className = "rv-name";
    name.textContent = section.name;
    head.appendChild(name);
    return head;
  }

  let editorSavedRange = null;

  function rememberEditorRange() {
    const editor = document.querySelector("#detail-editor");
    if (!editor) return;
    const selection = window.getSelection();
    if (!selection.rangeCount) return;
    const range = selection.getRangeAt(0);
    if (editor.contains(range.startContainer) && editor.contains(range.endContainer)) editorSavedRange = range.cloneRange();
  }

  /* 光标被工具条抢走时，还原到上次在编辑器里的位置 */
  function restoreEditorRange(editor) {
    if (!editor) return null;
    const selection = window.getSelection();
    if (selection.rangeCount && editor.contains(selection.getRangeAt(0).startContainer)) return selection.getRangeAt(0);
    if (editorSavedRange && editor.contains(editorSavedRange.startContainer)) {
      editor.focus({ preventScroll: true });
      selection.removeAllRanges();
      selection.addRange(editorSavedRange);
      return editorSavedRange;
    }
    return null;
  }

  /* 详细评价的固定段落顺序 */
  const SECTION_SEQUENCE = ["summary", "plot", "pacing", "visual", "character", "emotion", "complete", "flaw"];
  const SECTION_ORDER = Object.fromEntries(SECTION_SEQUENCE.map((id, index) => [id, index]));

  function sectionBlockOf(node) {
    if (!node) return "";
    const holder = node.nodeType === 1 ? node : node.parentElement;
    const block = holder?.closest?.("[data-sec]") || holder?.closest?.("p,div,li");
    if (!block) return "";
    if (block.getAttribute("data-sec")) return block.getAttribute("data-sec");
    /* 属性丢了也不要紧，靠段落头的文字认 */
    const head = block.querySelector(".rv-head .rv-name");
    const name = String(head?.textContent || "").trim();
    const hit = REVIEW_SECTIONS.find((item) => item.name === name);
    return hit ? hit.id : "";
  }

  /* 把段落放到它该在的位置：梗概→剧情→节奏→画面→人物→情绪→完整→缺陷 */
  function placeSectionBlock(editor, block, sectionId) {
    if (!editor || !block || block.parentNode !== editor) return;
    const order = SECTION_ORDER[sectionId];
    if (order == null) return;
    const siblingOrder = (el) => {
      const id = el.getAttribute("data-sec");
      const value = id == null ? null : SECTION_ORDER[id];
      return value == null ? null : value;
    };
    const siblings = Array.prototype.filter.call(editor.children, (el) => el !== block);
    /* 先找「排在我后面」的第一个段落，插到它前面 */
    const later = siblings.find((el) => {
      const value = siblingOrder(el);
      return value != null && value > order;
    });
    if (later) {
      later.before(block);
      return;
    }
    /* 否则插到「排在我前面」的最后一个段落后面 */
    let anchor = null;
    siblings.forEach((el) => {
      const value = siblingOrder(el);
      if (value != null && value < order) anchor = el;
    });
    if (anchor) anchor.after(block);
  }

  function insertSectionBlock(editor, sectionId) {
    if (!editor) return;
    const selection = window.getSelection();
    const range = restoreEditorRange(editor) || (selection.rangeCount ? selection.getRangeAt(0) : null);

    if (!sectionId) {
      /* 选「正文」：把光标所在段落还原成普通段落 */
      const block = range ? caretBlock(editor, range) : null;
      if (block && block.hasAttribute("data-sec")) {
        delete block.dataset.sec;
        block.querySelectorAll(".rv-head").forEach((head) => head.remove());
        placeCaretAtElementEdge(block, false);
      }
      return;
    }

    const section = REVIEW_SECTION_MAP[sectionId];
    if (!section) return;
    const block = range ? caretBlock(editor, range) : null;
    /* 光标已经在这个段落里，不用重建，直接写 */
    if (block && (block.getAttribute("data-sec") === sectionId || sectionBlockOf(block) === sectionId)) return;
    /* 已经有这个段落的框：跳过去接着写，绝不再加一个 */
    const existing = Array.prototype.find.call(editor.querySelectorAll("[data-sec]"), (node) => node.getAttribute("data-sec") === sectionId)
      || Array.prototype.find.call(editor.querySelectorAll("p,div,li"), (node) => sectionBlockOf(node) === sectionId);
    if (existing && existing !== block) {
      existing.scrollIntoView({ block: "center", behavior: "smooth" });
      placeCaretAtElementEdge(existing, false);
      syncEditorToolbar();
      return;
    }
    const blockBody = block ? block.cloneNode(true) : null;
    blockBody?.querySelectorAll(".rv-head").forEach((head) => head.remove());
    const blockEmpty = !blockBody?.textContent.trim() && !blockBody?.querySelector("img, hr");
    if (block && block.hasAttribute("data-sec") && blockEmpty) {
      block.dataset.sec = sectionId;
      const old = block.querySelector(".rv-head");
      const head = sectionHeadNode(section);
      if (old) old.replaceWith(head);
      else block.insertBefore(head, block.firstChild);
      placeSectionBlock(editor, block, sectionId);
      placeCaretAtElementEdge(block, false);
      return;
    }

    const paragraph = document.createElement("p");
    paragraph.dataset.sec = sectionId;
    paragraph.appendChild(sectionHeadNode(section));
    paragraph.appendChild(document.createTextNode("\u00a0\u00a0"));

    const isEmptyBlock = block && !block.textContent.trim() && !block.querySelector("img,hr");
    if (isEmptyBlock) block.replaceWith(paragraph);
    else if (block && block.parentNode === editor) block.after(paragraph);
    else editor.appendChild(paragraph);
    /* 落位：按固定顺序插到该在的地方，而不是随便跟在后面 */
    placeSectionBlock(editor, paragraph, sectionId);

    const textNode = paragraph.lastChild;
    const caret = document.createRange();
    caret.setStart(textNode, textNode.length);
    caret.collapse(true);
    selection.removeAllRanges();
    selection.addRange(caret);
    paragraph.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  function currentDetailEntry() {
    if (state.route.name !== "entry") return null;
    return state.entries.find((item) => item.id === state.route.id) || null;
  }

  function openSectionModal(sectionId) {
    const section = REVIEW_SECTION_MAP[sectionId];
    if (!section) return;
    const editor = document.querySelector("#detail-editor");
    const entry = currentDetailEntry();
    const html = editor ? editor.innerHTML : (entry?.detailHtml || "");
    const scores = editor ? readDimScoresFromForm() : dimScoresOf(entry);
    const text = sectionText(html, sectionId);
    const score = Number(scores[sectionId] || 0);
    openModal(`
      <h2>${section.emoji} ${escapeHtml(section.name)}</h2>
      ${section.axis ? `<p class="sec-modal-score">六维分值 <strong>${score.toFixed(1)}</strong> / 5</p>` : ""}
      <div class="sec-modal-body">${text ? escapeHtml(text).replace(/\n/g, "<br>") : `<span class="detail-empty">还没有写这一项。</span>`}</div>
      <div class="modal-actions"><button class="button" type="button" data-action="close-modal">关闭</button></div>
    `);
  }

  /* ===== 键盘上方的编辑工具条 ===== */
  function updateEditorDock() {
    const dock = document.querySelector("#editor-dock");
    const editor = document.querySelector("#detail-editor");
    if (!dock || !editor) return;
    const focused = document.activeElement === editor || editor.contains(document.activeElement);
    const touch = window.matchMedia("(pointer: coarse)").matches;
    const viewport = window.visualViewport;
    const fab = document.querySelector("#save-fab");
    if (focused && touch && viewport) {
      const keyboard = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
      dock.classList.add("is-floating");
      dock.style.bottom = `${keyboard}px`;
      if (fab) fab.style.bottom = `${keyboard + 12}px`;
    } else {
      dock.classList.remove("is-floating");
      dock.style.bottom = "";
      if (fab) fab.style.bottom = "";
    }
  }

  function editorEntryHtml() {
    const editor = document.querySelector("#detail-editor");
    if (!editor) return { detailHtml: "", reviewImageIds: [] };
    const clone = editor.cloneNode(true);
    clone.querySelectorAll("h1,h2,h3").forEach((heading) => {
      if (!heading.textContent.trim()) heading.remove();
    });
    const reviewImageIds = [];
    clone.querySelectorAll("img").forEach((image) => {
      const id = image.dataset.cinebookImage;
      if (!id) {
        image.remove();
        return;
      }
      reviewImageIds.push(id);
      image.removeAttribute("src");
      image.removeAttribute("style");
      image.removeAttribute("contenteditable");
    });
    return { detailHtml: sanitizeRichHtml(clone.innerHTML), reviewImageIds: Array.from(new Set(reviewImageIds)) };
  }

  async function saveEntryForm(form) {
    const title = document.querySelector("#entry-title")?.value.trim();
    if (!title) {
      showToast("请填写标题", "error");
      document.querySelector("#entry-title")?.focus();
      return;
    }
    const original = state.route.name === "edit" ? state.entries.find((item) => item.id === state.route.id) : null;
    const category = categoryKey(document.querySelector("#entry-category")?.value, "movie");
    const subcategoryIds = Array.from(document.querySelectorAll('input[name="entry-subcategory"]:checked')).map((input) => input.value);
    const alias = document.querySelector("#entry-alias")?.value.trim() || "";
    const author = document.querySelector("#entry-author")?.value.trim() || "";
    const country = document.querySelector("#entry-country")?.value.trim() || "";
    const releaseDate = readDateValue("entry-release");
    const watchDate = readDateValue("entry-watch");
    const progress = document.querySelector("#entry-progress")?.value.trim() || "";
    const status = STATUS_OPTIONS.includes(document.querySelector("#entry-status")?.value) ? document.querySelector("#entry-status").value : "";
    const series = document.querySelector("#entry-series")?.value.trim() || "";
    const summary = document.querySelector("#entry-summary").value.trim();
    const leadRole = document.querySelector("#entry-lead-role")?.value.trim() || "";
    const supportRole = document.querySelector("#entry-support-role")?.value.trim() || "";
    let people = [];
    try {
      const rawPeople = document.querySelector("#entry-people")?.value || "";
      const parsed = rawPeople ? JSON.parse(rawPeople) : [];
      if (Array.isArray(parsed)) people = parsed.filter((item) => item && item.label).slice(0, 12);
    } catch (error) {
      people = [];
    }
    const dimScores = readDimScoresFromForm();
    const { detailHtml, reviewImageIds } = editorEntryHtml();
    let coverImageId = form.dataset.coverAssetId || original?.coverImageId || null;
    let coverUrl = form.dataset.coverUrl !== undefined ? (form.dataset.coverUrl || "") : (original?.coverUrl || "");
    if (form.dataset.removeCover === "1") {
      coverImageId = null;
      coverUrl = "";
    }
    if (coverImageId) coverUrl = "";
    const now = new Date().toISOString();
    const entry = {
      id: original?.id || uid("entry"),
      category,
      subcategoryIds,
      title,
      alias,
      author,
      country,
      releaseDate,
      watchDate,
      progress,
      status,
      isCasual: document.querySelector("#entry-is-casual")?.checked === true,
      series,
      coverImageId,
      coverUrl,
      rating: formRating(),
      summary,
      leadRole,
      supportRole,
      people,
      dimScores,
      detailHtml,
      reviewImageIds,
      createdAt: original?.createdAt || now,
      updatedAt: now
    };

    try {
      const usedIds = Array.from(new Set([coverImageId, ...reviewImageIds].filter(Boolean)));
      const newAssets = usedIds.filter((id) => state.formAssets.has(id)).map((id) => state.formAssets.get(id));
      await DB.putMany(DB.STORES.assets, newAssets);
      await DB.put(DB.STORES.entries, entry);
      const oldIds = original ? collectAssetIds(original) : [];
      await loadData();
      await deleteUnreferencedAssets(oldIds);
      state.formAssets.clear();
      state.newEntryDraft = null;
      if (original) {
        showToast("条目已更新", "success");
        go(`entry/${entry.id}`, true);
      } else {
        state.categoryFilter = "all";
        state.newEntryCategory = "";
        showToast("条目已保存", "success");
        go(`category/${entry.category}`, true);
      }
    } catch (error) {
      console.error(error);
      showToast(error.message || "保存失败，请重试", "error");
    }
  }

  function deleteEntry(entry) {
    openModal(`
      <h2>删除这条记录？</h2>
      <p>“${escapeHtml(entry.title || "未命名作品")}”及其本地图片会从 CineBook 中删除，此操作无法撤销。</p>
      <div class="modal-actions"><button class="button" type="button" data-action="close-modal">取消</button><button class="button danger" type="button" data-action="confirm-delete-entry" data-id="${escapeAttr(entry.id)}">${icon("trash")} 确认删除</button></div>
    `);
  }

  function openEntryMenu(entry, anchor) {
    closeActionMenu();
    const menu = document.createElement("div");
    menu.className = "action-menu";
    menu.id = "action-menu";
    menu.innerHTML = `
      <button type="button" data-action="edit-entry" data-id="${escapeAttr(entry.id)}">${icon("edit")} 编辑</button>
      <button class="danger" type="button" data-action="delete-entry" data-id="${escapeAttr(entry.id)}">${icon("trash")} 删除</button>
    `;
    document.body.appendChild(menu);
    const rect = anchor.getBoundingClientRect();
    menu.style.top = `${Math.min(window.innerHeight - menu.offsetHeight - 12, rect.bottom + 5)}px`;
    menu.style.left = `${Math.max(10, rect.right - menu.offsetWidth)}px`;
    hydrateIcons(menu);
  }

  function closeActionMenu() {
    document.querySelector("#action-menu")?.remove();
  }

  function closeExcerptMenu() {
    document.querySelectorAll(".excerpt-menu").forEach((menu) => menu.remove());
  }

  function toggleExcerptMenu(button) {
    const card = button.closest(".excerpt-card");
    const id = button.dataset.id;
    if (!card || !id) return;
    const alreadyOpen = card.querySelector(".excerpt-menu");
    closeExcerptMenu();
    if (alreadyOpen) return;
    const menu = document.createElement("div");
    menu.className = "excerpt-menu";
    menu.innerHTML = `
      <button type="button" data-action="edit-excerpt" data-id="${escapeAttr(id)}">编辑</button>
      <button class="danger" type="button" data-action="delete-excerpt" data-id="${escapeAttr(id)}">删除</button>
    `;
    (card.querySelector(".excerpt-card-main") || card).appendChild(menu);
  }

  /* 弹窗打开时压一条历史记录，手机返回键就能直接关掉弹窗 */
  function pushOverlayState() {
    try {
      history.pushState({ cbOverlay: true }, "");
    } catch (error) {
      /* 某些环境不让改历史，忽略即可 */
    }
  }

  function dismissModal() {
    const root = document.querySelector("#modal-root");
    if (root) root.innerHTML = "";
    state.pendingDeleteSubcategory = null;
    state.nameModalCallback = null;
    state.datePickerTarget = "";
    state.datePickerValue = "";
  }

  function openModal(content) {
    const root = document.querySelector("#modal-root");
    const wasOpen = !!root.querySelector(".modal-backdrop");
    root.innerHTML = `<div class="modal-backdrop"><section class="modal" role="dialog" aria-modal="true">${content}</section></div>`;
    hydrateIcons(root);
    root.querySelector("input,select,button")?.focus();
    if (!wasOpen && !history.state?.cbOverlay) pushOverlayState();
  }

  function closeModal() {
    if (history.state?.cbOverlay) {
      history.back();
      return;
    }
    dismissModal();
  }

  function showToast(message, type = "") {
    const region = document.querySelector("#toast-region");
    const toast = document.createElement("div");
    toast.className = `toast ${type}`;
    toast.textContent = message;
    region.appendChild(toast);
    window.setTimeout(() => toast.remove(), 3600);
  }

  function openLightbox(src, options = {}) {
    const root = document.querySelector("#lightbox-root");
    const download = options.download
      ? `<a class="lightbox-download" href="${escapeAttr(src)}" download="${escapeAttr(options.download)}">${icon("download")} 下载图片</a>`
      : "";
    if (!root.querySelector(".lightbox") && !history.state?.cbOverlay) pushOverlayState();
    root.innerHTML = `
      <div class="lightbox">
        <button class="lightbox-close" type="button" data-action="close-lightbox" aria-label="关闭">×</button>
        ${download}
        <img src="${escapeAttr(src)}" alt="放大查看">
      </div>`;
    hydrateIcons(root);
  }

  function openNameModal(title, value, callback) {
    state.nameModalCallback = callback;
    openModal(`
      <h2>${escapeHtml(title)}</h2>
      <div class="field"><label for="name-modal-input">名称</label><input class="input" id="name-modal-input" maxlength="40" value="${escapeAttr(value)}"></div>
      <div class="modal-actions"><button class="button" type="button" data-action="close-modal">取消</button><button class="button primary" type="button" data-action="confirm-name-modal">${icon("check")} 保存</button></div>
    `);
    const input = document.querySelector("#name-modal-input");
    input?.focus();
    input?.select();
  }

  function openCategoryManager(groupId) {
    const group = getSubcategoryGroup(groupId);
    const items = subcategoriesForGroup(group.id);
    openModal(`
      <h2>管理${escapeHtml(group.name)}子分类</h2>
      <p>${escapeHtml(group.hint)}。点标签可重命名或删除；长按标签可以拖动排序。删除后用到它的条目会归入“未分类”。</p>
      <div class="field">
        <label for="new-subcategory-name">新建子分类</label>
        <div class="inline-add"><input class="input" id="new-subcategory-name" maxlength="40" placeholder="例如：悬疑"><button class="button primary" type="button" data-action="add-subcategory" data-group="${escapeAttr(group.id)}">添加</button></div>
      </div>
      <div class="sub-tag-grid" data-drag-container="subcategory" data-drag-group="${escapeAttr(group.id)}">
        ${items.length ? items.map((item) => {
          const count = state.entries.filter((entry) => (entry.subcategoryIds || []).includes(item.id)).length;
          return `<button class="sub-tag" type="button" data-action="sub-tag" data-drag-id="${escapeAttr(item.id)}" data-id="${escapeAttr(item.id)}"><span class="sub-tag-grip" aria-hidden="true">⠿</span><span>${escapeHtml(item.name)}</span><small>${count}</small></button>`;
        }).join("") : `<div class="empty-state" style="padding:20px 12px">这个分组还没有自建子分类。</div>`}
      </div>
      <div class="modal-actions"><button class="button" type="button" data-action="close-modal">完成</button></div>
    `);
  }

  function openSubTagActions(item) {
    const group = getSubcategoryGroup(item.group || item.category);
    const list = subcategoriesForGroup(group.id);
    const index = list.findIndex((candidate) => candidate.id === item.id);
    openModal(`
      <h2>${escapeHtml(item.name)}</h2>
      <p>${escapeHtml(group.name)}子分类</p>
      <div class="sub-tag-actions">
        <button class="button" type="button" data-action="rename-subcategory" data-id="${escapeAttr(item.id)}">重命名</button>
        <button class="button danger" type="button" data-action="delete-subcategory" data-id="${escapeAttr(item.id)}">删除</button>
      </div>
      <div class="modal-actions"><button class="button" type="button" data-action="back-to-manager" data-group="${escapeAttr(group.id)}">返回</button></div>
    `);
  }

  /* ===== 拖动排序 ===== */
  async function persistDragOrder(container) {
    const ids = Array.prototype.map.call(container.querySelectorAll("[data-drag-id]"), (el) => el.getAttribute("data-drag-id"));
    if (!ids.length) return;
    const list = state.subcategories.slice();
    let next = 0;
    ids.forEach((id) => {
      const row = list.find((item) => item.id === id);
      if (row) row.sortOrder = next++;
    });
    list
      .filter((row) => !ids.includes(row.id))
      .sort((a, b) => (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0))
      .forEach((row) => { row.sortOrder = next++; });
    await DB.putMany(DB.STORES.subcategories, list);
    await loadData();
    const groupId = container.getAttribute("data-drag-group");
    if (container.closest("#modal-root") && groupId) {
      openCategoryManager(groupId);
      return;
    }
    renderRoute();
  }

  function installDragSort() {
    if (window.__cbDragBound) return;
    window.__cbDragBound = true;

    let item = null;
    let container = null;
    let timer = 0;
    let startX = 0;
    let startY = 0;
    let active = false;
    let moved = false;

    document.addEventListener("pointerdown", (event) => {
      const target = event.target.closest("[data-drag-id]");
      if (!target || event.button > 0) return;
      const box = target.closest("[data-drag-container]");
      if (!box) return;
      if (event.target.closest("input, textarea, select")) return;
      item = target;
      container = box;
      startX = event.clientX;
      startY = event.clientY;
      moved = false;
      const grip = event.target.closest("[data-drag-grip], .chip-grip, .sub-tag-grip");
      active = !!grip;
      if (active) {
        item.classList.add("is-dragging");
        event.preventDefault();
        if (navigator.vibrate) navigator.vibrate(8);
      } else {
        timer = window.setTimeout(() => {
          if (!item) return;
          active = true;
          item.classList.add("is-dragging");
          if (navigator.vibrate) navigator.vibrate(10);
        }, 180);
      }
      window.addEventListener("pointermove", onMove, { passive: false });
      window.addEventListener("pointerup", onEnd, true);
      window.addEventListener("pointercancel", onEnd, true);
    }, true);

    function onMove(event) {
      if (!item) return;
      if (!active) {
        if (Math.hypot(event.clientX - startX, event.clientY - startY) > 12) window.clearTimeout(timer);
        return;
      }
      if (!moved) {
        if (Math.hypot(event.clientX - startX, event.clientY - startY) < 8) return;
        moved = true;
      }
      event.preventDefault();
      const siblings = Array.prototype.filter.call(container.querySelectorAll("[data-drag-id]"), (el) => el !== item);
      let after = null;
      siblings.forEach((el) => {
        const rect = el.getBoundingClientRect();
        if (event.clientY > rect.top + rect.height / 2) after = el;
      });
      const firstDraggable = siblings[0] || null;
      if (after) {
        if (after.nextElementSibling !== item) after.after(item);
      } else if (firstDraggable && firstDraggable !== item && firstDraggable.previousElementSibling !== item) {
        /* 只插到第一个可拖项之前，别越过「全部 / 未分类」 */
        container.insertBefore(item, firstDraggable);
      }
      const height = window.visualViewport ? window.visualViewport.height : window.innerHeight;
      if (event.clientY < 90) window.scrollBy(0, -14);
      else if (event.clientY > height - 90) window.scrollBy(0, 14);
    }

    function onEnd() {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd, true);
      window.removeEventListener("pointercancel", onEnd, true);
      window.clearTimeout(timer);
      const dragged = active && moved;
      const box = container;
      const node = item;
      item = null;
      container = null;
      active = false;
      moved = false;
      if (node) node.classList.remove("is-dragging");
      if (dragged && box) {
        window.__cbDragJustEnded = Date.now();
        if (node) node.classList.add("cb-drag-done");
        persistDragOrder(box);
      }
    }

    document.addEventListener("click", (event) => {
      if (!window.__cbDragJustEnded) return;
      if (Date.now() - window.__cbDragJustEnded < 450) {
        event.preventDefault();
        event.stopPropagation();
        window.__cbDragJustEnded = 0;
      }
    }, true);
  }


  function openDeleteSubcategoryModal(item) {
    const count = state.entries.filter((entry) => (entry.subcategoryIds || []).includes(item.id)).length;
    state.pendingDeleteSubcategory = item;
    openModal(`
      <h2>删除“${escapeHtml(item.name)}”？</h2>
      <p>删除后会从${count ? ` ${count} 条条目中移除这个子分类（条目本身不会删除，其它子分类保留）` : "条目中移除这个子分类"}；移除后没有任何子分类的条目会落到“未分类”。</p>
      <div class="modal-actions"><button class="button" type="button" data-action="close-modal">取消</button><button class="button danger" type="button" data-action="confirm-delete-subcategory">${icon("trash")} 删除子分类</button></div>
    `);
  }

  async function addSubcategory(groupId, name) {
    const group = getSubcategoryGroup(groupId);
    const cleanName = String(name || "").trim();
    if (!cleanName) {
      showToast("请填写子分类名称", "error");
      return;
    }
    if (state.subcategories.some((item) => getSubcategoryGroup(item.group || item.category).id === group.id && item.name.toLowerCase() === cleanName.toLowerCase())) {
      showToast("这个子分类已经存在", "error");
      return;
    }
    await DB.put(DB.STORES.subcategories, {
      id: uid("sub"),
      group: group.id,
      category: group.defaultCategory,
      name: cleanName,
      sortOrder: subcategoriesForGroup(group.id).length,
      createdAt: new Date().toISOString()
    });
    await loadData();
    openCategoryManager(group.id);
    showToast("子分类已添加", "success");
  }

  async function renameSubcategory(item, name) {
    const cleanName = String(name || "").trim();
    const group = getSubcategoryGroup(item.group || item.category);
    if (!cleanName) return;
    if (state.subcategories.some((candidate) => candidate.id !== item.id && getSubcategoryGroup(candidate.group || candidate.category).id === group.id && candidate.name.toLowerCase() === cleanName.toLowerCase())) {
      showToast("这个子分类已经存在", "error");
      return;
    }
    item.name = cleanName;
    item.group = group.id;
    await DB.put(DB.STORES.subcategories, item);
    await loadData();
    openCategoryManager(group.id);
    showToast("子分类已重命名", "success");
  }

  async function deleteSubcategoryAndUnassign(item) {
    const group = getSubcategoryGroup(item.group || item.category);
    const entries = state.entries.filter((entry) => (entry.subcategoryIds || []).includes(item.id));
    if (entries.length) {
      await DB.putMany(DB.STORES.entries, entries.map((entry) => ({
        ...entry,
        subcategoryIds: (entry.subcategoryIds || []).filter((id) => id !== item.id)
      })));
    }
    await DB.remove(DB.STORES.subcategories, item.id);
    await loadData();
    state.categoryFilter = "all";
    state.pendingDeleteSubcategory = null;
    openCategoryManager(group.id);
    showToast(entries.length ? `子分类已删除，并从 ${entries.length} 条记录中移除` : "子分类已删除", "success");
  }
  function buildExportData() {
    const assetPathById = new Map();
    const images = [];
    const referencedIds = new Set();
    state.entries.forEach((entry) => collectAssetIds(entry).forEach((id) => referencedIds.add(id)));
    state.excerpts.forEach((excerpt) => {
      if (excerpt.imageId) referencedIds.add(excerpt.imageId);
    });
    referencedIds.forEach((id) => {
      const asset = state.assetsById.get(id);
      if (!asset?.blob) return;
      const path = assetPath(asset);
      assetPathById.set(id, path);
      images.push({ path, mimeType: asset.mimeType || "application/octet-stream", filename: asset.filename || `${id}.bin` });
    });

    const entries = state.entries.map((entry) => ({
      id: entry.id,
      category: entry.category,
      subcategoryIds: Array.isArray(entry.subcategoryIds) ? [...entry.subcategoryIds] : [],
      title: entry.title || "",
      alias: entry.alias || "",
      author: entry.author || "",
      country: entry.country || "",
      releaseDate: entry.releaseDate || "",
      watchDate: entry.watchDate || "",
      progress: entry.progress || "",
      status: entry.status || "",
      isCasual: entry.isCasual === true,
      series: entry.series || "",
      coverImage: entry.coverImageId ? (assetPathById.get(entry.coverImageId) || null) : null,
      rating: clamp(entry.rating, 0, 5),
      summary: entry.summary || "",
      leadRole: entry.leadRole || "",
      supportRole: entry.supportRole || "",
      dimScores: normalizeDimScores(entry.dimScores),
      detailHtml: exportDetailHtml(entry, assetPathById),
      reviewImages: Array.from(new Set(collectAssetIds(entry).map((id) => assetPathById.get(id)).filter(Boolean))),
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt
    }));

    return {
      app: "CineBook",
      version: 5,
      exportedAt: new Date().toISOString(),
      categories: CATEGORY_IDS,
      subcategoryGroups: SUBCATEGORY_GROUPS.map((group) => ({ ...group, categories: [...group.categories] })),
      subcategories: state.subcategories.map((item) => ({ ...normalizeSubcategory(item) })),
      images,
      entries,
      excerpts: state.excerpts.map((item) => {
        const { imageId, ...rest } = item;
        return { ...rest, image: imageId ? (assetPathById.get(imageId) || null) : null };
      }),
      skim: state.skim.map((item) => ({ ...item }))
    };
  }

  async function exportBackup() {
    if (state.busy) {
      showToast("已有导入或备份任务正在进行", "error");
      return;
    }
    state.busy = true;
    try {
      const data = buildExportData();
      const files = [{ name: "data.json", data: JSON.stringify(data, null, 2) }];
      const imageEntries = new Map();
      for (const entry of state.entries) {
        for (const id of collectAssetIds(entry)) {
          const asset = state.assetsById.get(id);
          if (!asset?.blob || imageEntries.has(assetPath(asset))) continue;
          imageEntries.set(assetPath(asset), asset);
        }
      }
      for (const excerpt of state.excerpts) {
        const asset = excerpt.imageId ? state.assetsById.get(excerpt.imageId) : null;
        if (!asset?.blob || imageEntries.has(assetPath(asset))) continue;
        imageEntries.set(assetPath(asset), asset);
      }
      for (const [path, asset] of imageEntries) files.push({ name: path, data: asset.blob });
      const now = new Date();
      const dateStamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
      const filename = `PrivateLog-backup-${dateStamp}.zip`;
      const blob = await window.Zip.createZip(files, now);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      const record = { timestamp: now.toISOString(), filename };
      state.backupRecords = [record, ...state.backupRecords.filter((item) => item.filename !== filename)].slice(0, 30);
      state.lastBackupAt = record.timestamp;
      await DB.setMeta("lastBackupAt", state.lastBackupAt);
      await DB.setMeta("backupRecords", state.backupRecords);
      showToast(`已导出 ${filename}`, "success");
      if (state.route.name === "settings") renderRoute();
    } catch (error) {
      console.error(error);
      showToast(error.message || "导出失败", "error");
    } finally {
      state.busy = false;
    }
  }

  async function importBackup(file) {
    if (!file) return;
    if (state.busy) {
      showToast("已有导入或备份任务正在进行", "error");
      return;
    }
    state.busy = true;
    try {
      const zip = await window.Zip.readZip(file);
      const dataEntry = zip.map.get("data.json") || zip.map.get("./data.json");
      if (!dataEntry) throw new Error("备份中没有 data.json");
      const data = JSON.parse(new TextDecoder().decode(dataEntry.data));
      if (!Array.isArray(data.entries)) throw new Error("备份数据格式不正确");

      const assetIdByPath = new Map();
      const assets = [];
      for (const [name, entry] of zip.map.entries()) {
        const normalized = name.replace(/^\.\//, "");
        if (!normalized.startsWith("images/") || normalized.endsWith("/")) continue;
        const metadata = (data.images || []).find((image) => image.path === normalized);
        const filename = normalized.slice("images/".length);
        const blob = new Blob([entry.data], { type: metadata?.mimeType || "application/octet-stream" });
        const id = await sha256Hex(blob);
        assetIdByPath.set(normalized, id);
        if (!assets.some((asset) => asset.id === id)) {
          assets.push({ id, hash: id, refCount: 0, blob, mimeType: metadata?.mimeType || blob.type || "application/octet-stream", filename: metadata?.filename || filename, originalName: filename, createdAt: new Date().toISOString() });
        }
      }

      const savedGroups = Array.isArray(data.subcategoryGroups) ? data.subcategoryGroups : SUBCATEGORY_GROUPS;
      const subcategoryGroups = SUBCATEGORY_GROUPS.map((group) => {
        const saved = savedGroups.find((item) => item && item.id === group.id) || {};
        return { ...group, name: String(saved.name || group.name), categories: [...group.categories] };
      });
      const subcategories = Array.isArray(data.subcategories)
        ? data.subcategories.map((item) => normalizeSubcategory({ ...item, group: SUBCATEGORY_GROUP_MAP[item?.group] ? item.group : undefined }))
        : [];
      const entries = data.entries.map((item) => {
        const detail = importedDetailHtml(item.detailHtml || "", assetIdByPath);
        const legacyIds = item.subcategory ? [String(item.subcategory)] : [];
        const rawIds = Array.isArray(item.subcategoryIds) ? item.subcategoryIds : legacyIds;
        const subcategoryIds = Array.from(new Set(rawIds.filter(Boolean).map(String)));
        return normalizeEntry({
          id: String(item.id || uid("entry")),
          category: categoryKey(item.category, subcategories.find((subcategory) => subcategory.id === subcategoryIds[0])?.category || "movie"),
          subcategoryIds,
          title: String(item.title || "未命名作品"),
          alias: String(item.alias || ""),
          author: String(item.author || ""),
          country: String(item.country || ""),
          releaseDate: String(item.releaseDate || ""),
          watchDate: String(item.watchDate || ""),
          progress: String(item.progress || ""),
          status: STATUS_OPTIONS.includes(item.status) ? item.status : "",
          isCasual: item.isCasual === true,
          series: String(item.series || ""),
          coverImageId: item.coverImage ? (assetIdByPath.get(String(item.coverImage).replace(/^\.\//, "")) || null) : null,
          rating: clamp(item.rating, 0, 5),
          summary: String(item.summary || ""),
          leadRole: String(item.leadRole || ""),
          supportRole: String(item.supportRole || ""),
          dimScores: normalizeDimScores(item.dimScores),
          detailHtml: detail.html,
          reviewImageIds: detail.usedIds,
          createdAt: item.createdAt || new Date().toISOString(),
          updatedAt: item.updatedAt || item.createdAt || new Date().toISOString()
        });
      });

      const entryIds = new Set(entries.map((item) => item.id));
      const excerpts = (Array.isArray(data.excerpts) ? data.excerpts : []).map((item) => {
        const excerpt = normalizeExcerpt(item);
        excerpt.entryId = excerpt.entryId && entryIds.has(excerpt.entryId) ? excerpt.entryId : null;
        const imagePath = item.image ? String(item.image).replace(/^\.\//, "") : "";
        excerpt.imageId = imagePath ? (assetIdByPath.get(imagePath) || null) : null;
        return excerpt;
      });
      const unassignedCount = excerpts.filter((item) => !item.entryId).length;
      const skim = (Array.isArray(data.skim) ? data.skim : []).map(normalizeSkim);

      if (subcategoryGroups.length !== SUBCATEGORY_GROUPS.length) throw new Error("备份中的子分类分组配置不完整");
      await DB.replaceAllData({ entries, subcategories, assets, excerpts, skim });
      await loadData();
      await syncAssetReferenceCounts();
      state.categoryFilter = "all";
      state.searchQuery = "";
      showToast(`已恢复 ${entries.length} 条记录${unassignedCount ? `，另有 ${unassignedCount} 条未归属片段` : ""}`, "success");
      go("home");
    } catch (error) {
      console.error(error);
      showToast(error.message || "导入失败，请确认选择的是 CineBook 备份 zip", "error");
    } finally {
      state.busy = false;
    }
  }

  function setRating(value, syncInput = true) {
    const picker = document.querySelector("#rating-picker");
    if (!picker) return;
    const rating = Math.round(clamp(value, 0, 5) * 10) / 10;
    picker.dataset.rating = rating;
    picker.querySelectorAll(".star-button").forEach((button, index) => {
      const fill = clamp((rating - index) * 100, 0, 100);
      const fillElement = button.querySelector(".fill");
      if (fillElement) fillElement.style.width = `${fill}%`;
    });
    const input = picker.querySelector("#rating-input");
    if (input && syncInput) input.value = rating.toFixed(1);
  }

  function bindGlobalEvents() {
    document.addEventListener("click", async (event) => {
      const goButton = event.target.closest("[data-go]");
      if (goButton) {
        event.preventDefault();
        if (goButton.dataset.go === "new") state.newEntryCategory = state.route.name === "category" && CATEGORY_MAP[state.route.category] ? state.route.category : "";
        go(goButton.dataset.go);
        return;
      }

      if (event.target.classList.contains("modal-backdrop") || event.target.closest("button[data-action='close-modal']")) {
        closeModal();
        return;
      }

      const actionElement = event.target.closest("[data-action]");
      if (!actionElement) {
        closeActionMenu();
        closeExcerptMenu();
        return;
      }
      const action = actionElement.dataset.action;
      if (action !== "excerpt-menu") closeExcerptMenu();

      if (action === "close-lightbox") {
        if (history.state?.cbOverlay) history.back();
        else document.querySelector("#lightbox-root").innerHTML = "";
        return;
      }
      if (action === "open-cover") {
        const assetId = actionElement.dataset.id;
        const url = assetUrl(assetId);
        if (!url) return;
        const asset = state.assetsById.get(assetId);
        const mime = asset?.mimeType || "";
        const ext = mime.includes("png") ? "png" : mime.includes("webp") ? "webp" : "jpg";
        const entry = state.route.name === "entry" ? state.entries.find((item) => item.id === state.route.id) : null;
        const name = String(entry?.title || "封面").replace(/[\\/:*?"<>|]/g, "-");
        openLightbox(url, { download: `${name}.${ext}` });
        return;
      }
      if (action === "hex-label") {
        openSectionModal(actionElement.dataset.sec);
        return;
      }
      if (action === "add-excerpt") {
        state.excerptAdding = true;
        state.excerptEditingId = null;
        state.excerptImageId = null;
        state.scrollTarget = "excerpt-editor-new";
        renderRoute();
        return;
      }
      if (action === "edit-excerpt") {
        const target = state.excerpts.find((item) => item.id === actionElement.dataset.id);
        state.excerptAdding = false;
        state.excerptEditingId = actionElement.dataset.id;
        state.excerptImageId = target?.imageId || null;
        state.scrollTarget = `excerpt-editor-${actionElement.dataset.id}`;
        renderRoute();
        return;
      }
      if (action === "choose-excerpt-image") {
        document.querySelector("#excerpt-image-file")?.click();
        return;
      }
      if (action === "remove-excerpt-image") {
        state.excerptImageId = null;
        refreshExcerptImageEditor();
        return;
      }
      if (action === "open-excerpt-image") {
        const url = assetUrl(actionElement.dataset.id);
        if (url) openLightbox(url);
        return;
      }
      if (action === "excerpt-menu") {
        toggleExcerptMenu(actionElement);
        return;
      }
      if (action === "save-new-excerpt") return saveExcerpt(state.route.id);
      if (action === "save-excerpt") return saveExcerpt(state.route.id, actionElement.dataset.id);
      if (action === "cancel-add-excerpt") {
        state.excerptAdding = false;
        state.scrollTarget = "excerpt-add-button";
        renderRoute();
        return;
      }
      if (action === "cancel-edit-excerpt") {
        state.excerptEditingId = null;
        state.scrollTarget = `excerpt-card-${actionElement.dataset.id}`;
        renderRoute();
        return;
      }
      if (action === "delete-excerpt") {
        const excerpt = state.excerpts.find((item) => item.id === actionElement.dataset.id);
        if (excerpt) deleteExcerpt(excerpt);
        return;
      }
      if (action === "confirm-delete-excerpt") {
        const excerpt = state.excerpts.find((item) => item.id === state.pendingDeleteExcerptId);
        if (!excerpt) return closeModal();
        try {
          await DB.remove(DB.STORES.excerpts, excerpt.id);
          await loadData();
          if (excerpt.imageId) await deleteUnreferencedAssets([excerpt.imageId]);
          closeModal();
          showToast("片段已删除", "success");
          state.scrollTarget = "excerpt-section";
          renderRoute();
        } catch (error) {
          showToast(error.message || "片段删除失败", "error");
        }
        return;
      }
      if (action === "export-excerpts") {
        const entry = state.entries.find((item) => item.id === actionElement.dataset.id);
        if (entry) exportEntryExcerpts(entry);
        return;
      }
      if (action === "open-skim") return go("skim");
      if (action === "add-skim") {
        state.skimAdding = true;
        state.skimEditingId = null;
        return go("skim");
      }
      if (action === "toggle-skim") {
        state.skimExpandedId = state.skimExpandedId === actionElement.dataset.id ? null : actionElement.dataset.id;
        state.skimMenuId = null;
        renderRoute();
        return;
      }
      if (action === "skim-menu") {
        state.skimMenuId = state.skimMenuId === actionElement.dataset.id ? null : actionElement.dataset.id;
        renderRoute();
        return;
      }
      if (action === "edit-skim") {
        state.skimAdding = false;
        state.skimEditingId = actionElement.dataset.id;
        state.skimExpandedId = actionElement.dataset.id;
        renderRoute();
        return;
      }
      if (action === "delete-skim") {
        const item = state.skim.find((candidate) => candidate.id === actionElement.dataset.id);
        if (item) deleteSkim(item);
        return;
      }
      if (action === "confirm-delete-skim") {
        const item = state.skim.find((candidate) => candidate.id === state.pendingDeleteSkimId);
        if (!item) return closeModal();
        try {
          await DB.remove(DB.STORES.skim, item.id);
          await loadData();
          closeModal();
          showToast("略读已删除", "success");
          renderRoute();
        } catch (error) {
          showToast(error.message || "略读删除失败", "error");
        }
        return;
      }
      if (action === "convert-skim") {
        const item = state.skim.find((candidate) => candidate.id === actionElement.dataset.id);
        if (item) convertSkim(item);
        return;
      }
      if (action === "cancel-skim-form") {
        state.skimAdding = false;
        state.skimEditingId = null;
        renderRoute();
        return;
      }
      if (action === "go-home") return go("home");
      if (action === "go-back") return history.length > 1 ? history.back() : go("home");
      if (action === "go-new") {
        state.newEntryCategory = CATEGORY_MAP[actionElement.dataset.category] ? actionElement.dataset.category : "";
        return go("new");
      }
      if (action === "open-category") {
        state.categoryFilter = "all";
        return go(`category/${actionElement.dataset.category}`);
      }
      if (action === "open-entry") return go(`entry/${actionElement.dataset.id}`);
      if (action === "edit-entry") return go(`edit/${actionElement.dataset.id}`);
      if (action === "delete-entry") {
        const entry = state.entries.find((item) => item.id === actionElement.dataset.id);
        if (entry) deleteEntry(entry);
        return;
      }
      if (action === "confirm-delete-entry") {
        const entry = state.entries.find((item) => item.id === actionElement.dataset.id);
        if (!entry) return closeModal();
        try {
          const deletedAssetIds = collectAssetIds(entry).concat(
            state.excerpts.filter((item) => item.entryId === entry.id).map((item) => item.imageId).filter(Boolean)
          );
          const deletedExcerptIds = state.excerpts.filter((item) => item.entryId === entry.id).map((item) => item.id);
          await DB.remove(DB.STORES.entries, entry.id);
          for (const excerptId of deletedExcerptIds) await DB.remove(DB.STORES.excerpts, excerptId);
          await loadData();
          await deleteUnreferencedAssets(deletedAssetIds);
          closeModal();
          showToast("记录已删除", "success");
          go(entry.category ? `category/${entry.category}` : "home");
        } catch (error) {
          showToast(error.message || "删除失败", "error");
        }
        return;
      }
      if (action === "open-entry-menu") {
        const entry = state.entries.find((item) => item.id === actionElement.dataset.id);
        if (entry) openEntryMenu(entry, actionElement);
        return;
      }
      if (action === "clear-search") {
        state.searchQuery = "";
        renderRoute();
        return;
      }
      if (action === "set-filter") {
        state.categoryFilter = actionElement.dataset.filter;
        renderRoute();
        return;
      }
      if (action === "manage-categories") return openCategoryManager(actionElement.dataset.group || actionElement.dataset.category);
      if (action === "open-author") return go(`author/${encodeURIComponent(actionElement.dataset.value || "")}`);
      if (action === "open-series") return go(`series/${encodeURIComponent(actionElement.dataset.value || "")}`);
      if (action === "filter-subcategory") {
        const category = CATEGORY_MAP[actionElement.dataset.category] ? actionElement.dataset.category : "movie";
        state.categoryFilter = actionElement.dataset.subId || "all";
        return go(`category/${category}`);
      }
      if (action === "open-date-picker") return openDatePicker(actionElement.dataset.target || "");
      if (action === "clear-date") {
        const target = actionElement.dataset.target || "";
        const input = document.querySelector(`#${target}-value`);
        if (input) input.value = "";
        refreshDateField(target);
        return;
      }
      if (action === "dp-year") {
        state.datePickerValue = buildDatePrecision(actionElement.dataset.value, "", "");
        renderDatePickerModal();
        return;
      }
      if (action === "dp-month") {
        const parts = splitDatePrecision(state.datePickerValue);
        state.datePickerValue = buildDatePrecision(parts.year, actionElement.dataset.value, "");
        renderDatePickerModal();
        return;
      }
      if (action === "dp-day") {
        const parts = splitDatePrecision(state.datePickerValue);
        state.datePickerValue = buildDatePrecision(parts.year, parts.month, actionElement.dataset.value);
        return commitDatePicker();
      }
      if (action === "dp-confirm") return commitDatePicker();
      if (action === "dp-clear") {
        state.datePickerValue = "";
        return commitDatePicker();
      }
      if (action === "person-card") {
        openPersonCard(actionElement.dataset.name || "");
        return;
      }
      if (action === "open-search") {
        openSearchModal();
        return;
      }
      if (action === "search-run") {
        await searchRun();
        return;
      }
      if (action === "search-import") {
        await searchImport(actionElement.dataset.id, actionElement);
        return;
      }
      if (action === "delete-person") {
        await deletePerson(actionElement.dataset.name || "");
        return;
      }
      if (action === "edit-person") {
        openPersonEditor(actionElement.dataset.name || "");
        return;
      }
      if (action === "save-person-edit") {
        const label = actionElement.dataset.label || "";
        const patch = {
          name: document.querySelector("#pe-name")?.value.trim() || "",
          original: document.querySelector("#pe-original")?.value.trim() || "",
          character: document.querySelector("#pe-character")?.value.trim() || "",
          bio: document.querySelector("#pe-bio")?.value || ""
        };
        const apply = (item) => {
          if (!item || item.label !== label) return item;
          const next = { ...item, ...patch };
          next.label = next.character ? `${next.character}(${next.name || next.original || label})` : (next.name || label);
          return next;
        };
        const entry = state.route.name === "entry" ? state.entries.find((item) => item.id === state.route.id) : null;
        const peopleInput = document.querySelector("#entry-people");
        if (entry) {
          const before = entry.people || [];
          entry.people = before.map(apply);
          const after = entry.people.find((item) => item && before.some((old) => old.label === label && old !== item));
          const nextLabel = after?.label || label;
          if (nextLabel !== label) {
            entry.leadRole = replacePersonInText(entry.leadRole, label, nextLabel);
            entry.supportRole = replacePersonInText(entry.supportRole, label, nextLabel);
            entry.author = replacePersonInText(entry.author, label, nextLabel);
          }
          await DB.put(DB.STORES.entries, entry);
          closeModal();
          renderRoute();
          showToast("人物信息已更新", "success");
          return;
        }
        if (peopleInput) {
          let list = [];
          try { list = JSON.parse(peopleInput.value || "[]"); } catch (error) { list = []; }
          const before = Array.isArray(list) ? list : [];
          const updated = before.map(apply);
          const after = updated.find((item, index) => item && before[index] && before[index].label === label && item.label !== label);
          writePeopleList(updated);
          if (after?.label && after.label !== label) {
            ["#entry-lead-role", "#entry-support-role", "#entry-author"].forEach((selector) => {
              const input = document.querySelector(selector);
              if (input) input.value = replacePersonInText(input.value, label, after.label);
            });
          }
          refreshPeopleEditor();
          closeModal();
          showToast("人物信息已更新，保存条目后生效", "success");
          return;
        }
        closeModal();
        return;
      }
      if (action === "toggle-person-bio") {
        const bio = document.querySelector("#modal-root .person-bio");
        const button = actionElement;
        if (bio) {
          const collapsed = bio.dataset.collapsed === "1";
          bio.dataset.collapsed = collapsed ? "0" : "1";
          if (button) button.textContent = collapsed ? "收起" : "展开全文";
        }
        return;
      }
      if (action === "save-entry-quick") {
        const form = document.querySelector("#entry-form");
        if (form) form.requestSubmit();
        return;
      }
      if (action === "save-search-source") {
        const select = document.querySelector("#search-source");
        state.searchSource = SEARCH_SOURCES[select?.value] ? select.value : "neodb";
        state.tmdbBaseUrl = document.querySelector("#tmdb-base")?.value.trim().replace(/\/+$/, "") || "";
        state.bgmBaseUrl = document.querySelector("#bgm-base")?.value.trim().replace(/\/+$/, "") || "";
        state.neoBaseUrl = document.querySelector("#neo-base")?.value.trim().replace(/\/+$/, "") || "";
        state.nameFormat = document.querySelector("#name-format")?.value === "zh-en" ? "zh-en" : "zh";
        await DB.setMeta("searchSource", state.searchSource);
        await DB.setMeta("tmdbBaseUrl", state.tmdbBaseUrl);
        await DB.setMeta("bgmBaseUrl", state.bgmBaseUrl);
        await DB.setMeta("neoBaseUrl", state.neoBaseUrl);
        await DB.setMeta("nameFormat", state.nameFormat);
        showToast("搜索设置已保存", "success");
        return;
      }
      if (action === "test-search-source") {
        const select = document.querySelector("#search-source");
        const source = SEARCH_SOURCES[select?.value] ? select.value : "neodb";
        const baseInput = document.querySelector("#tmdb-base");
        const previousBase = state.tmdbBaseUrl;
        const previousBgmBase = state.bgmBaseUrl;
        state.tmdbBaseUrl = baseInput ? baseInput.value.trim().replace(/\/+$/, "") : previousBase;
        const bgmInput = document.querySelector("#bgm-base");
        state.bgmBaseUrl = bgmInput ? bgmInput.value.trim().replace(/\/+$/, "") : previousBgmBase;
        const prevNeo = state.neoBaseUrl;
        const neoInput = document.querySelector("#neo-base");
        state.neoBaseUrl = neoInput ? neoInput.value.trim().replace(/\/+$/, "") : prevNeo;
        const status = document.querySelector("#search-test-status");
        const button = actionElement;
        const startedAt = Date.now();
        const setStatus = (text, kind = "") => {
          if (!status) return;
          status.textContent = text;
          status.dataset.kind = kind;
        };
        const tick = () => setStatus(`测试中… ${Math.round((Date.now() - startedAt) / 1000)} 秒`);
        tick();
        const timer = window.setInterval(tick, 500);
        if (button) button.disabled = true;
        let result = "";
        let successText = "";
        let kind = "ok";
        try {
          if (source === "off") {
            result = "搜索是关闭状态，不需要连接。";
          } else if (source === "neodb") {
            const result = await neoRequest("/api/catalog/search?query=matrix");
            const list = result.data?.data;
            if (!Array.isArray(list) || !list.length) throw new Error("NeoDB 返回异常");
            result.bgmBase = result.base;
            state.neoBase = result.base;
            successText = `成功：已连上 NeoDB（${result.base}）`;
          } else if (source === "bangumi") {
            const data = await httpJson(`${bgmBase()}/v0/subjects/2`);
            if (!data?.id) throw new Error("Bangumi 返回异常");
            result = `成功：已连上 Bangumi${state.bgmBaseUrl ? "（走代理）" : "（直连）"}。`;
          } else {
            const data = await tmdbRequest("/health");
            if (!data?.ok) throw new Error("代理返回异常");
            if (data.hasKey === false) throw new Error("代理能连上，但没配 TMDB_KEY");
            result = "成功：TMDB 代理能连上。";
          }
          state.searchSource = source;
          await DB.setMeta("searchSource", source);
          await DB.setMeta("tmdbBaseUrl", state.tmdbBaseUrl);
          await DB.setMeta("bgmBaseUrl", state.bgmBaseUrl);
          await DB.setMeta("neoBaseUrl", state.neoBaseUrl);
        } catch (error) {
          state.tmdbBaseUrl = previousBase;
          state.bgmBaseUrl = previousBgmBase;
          state.neoBaseUrl = prevNeo;
          kind = "error";
          result = `失败：${error.message || "连接失败"}`;
        } finally {
          window.clearInterval(timer);
          if (button) button.disabled = false;
          const spent = ((Date.now() - startedAt) / 1000).toFixed(1);
          const shown = successText || result;
          setStatus(kind === "ok" ? `${shown}（${spent} 秒）` : `${shown}（${spent} 秒 · ${runtimeLabel()}）`, kind);
          showToast(shown, kind === "ok" ? "success" : "error");
        }
        return;
      }
      if (action === "sub-tag") {
        const item = state.subcategories.find((candidate) => candidate.id === actionElement.dataset.id);
        if (item) openSubTagActions(item);
        return;
      }
      if (action === "back-to-manager") {
        openCategoryManager(actionElement.dataset.group);
        return;
      }
      if (action === "toggle-sub-order") {
        const target = actionElement.dataset.category || "";
        state.subOrderGroup = state.subOrderGroup === target ? "" : target;
        renderRoute();
        return;
      }
      if (action === "add-subcategory") {
        await addSubcategory(actionElement.dataset.group || actionElement.dataset.category, document.querySelector("#new-subcategory-name")?.value);
        return;
      }
      if (action === "rename-subcategory") {
        const item = state.subcategories.find((candidate) => candidate.id === actionElement.dataset.id);
        if (item) openNameModal("重命名子分类", item.name, (name) => renameSubcategory(item, name));
        return;
      }
      if (action === "delete-subcategory") {
        const item = state.subcategories.find((candidate) => candidate.id === actionElement.dataset.id);
        if (item) openDeleteSubcategoryModal(item);
        return;
      }
      if (action === "confirm-delete-subcategory") {
        const item = state.pendingDeleteSubcategory;
        if (item) await deleteSubcategoryAndUnassign(item);
        return;
      }
      if (action === "confirm-name-modal") {
        const callback = state.nameModalCallback;
        const value = document.querySelector("#name-modal-input")?.value;
        state.nameModalCallback = null;
        closeModal();
        if (callback) await callback(value);
        return;
      }
      if (action === "set-rating") {
        setRating(Number(actionElement.dataset.value));
        return;
      }
      if (action === "cancel-form") {
        if (state.route.name === "edit") return go(`entry/${state.route.id}`);
        state.newEntryDraft = null;
        return go(state.newEntryCategory ? `category/${state.newEntryCategory}` : "home");
      }
      if (action === "export-backup") return exportBackup();
      if (action === "choose-import") return document.querySelector("#import-file")?.click();
      if (action === "cleanup-orphan-images") {
        const result = await runOrphanImageCleanup();
        await refreshStorageStatus();
        if (state.route.name === "settings") renderRoute();
        if (!result.skipped) showToast(`已清理 ${result.count} 张，释放 ${formatMegabytes(result.bytes)}`, "success");
        return;
      }
      if (action === "clear-temp-cache") return clearTemporaryCache();
      if (action === "open-manual") return window.open("使用手册.md", "_blank");
    });

    document.addEventListener("change", async (event) => {
      if (event.target.id === "import-file") {
        await importBackup(event.target.files?.[0]);
        event.target.value = "";
      }
    });

    document.addEventListener("click", (event) => {
      const image = event.target.closest(".rich-content img");
      if (image && image.src) openLightbox(image.src);
      if (!event.target.closest(".excerpt-menu, .excerpt-menu-button")) closeExcerptMenu();
      if (state.excerptEditingId && !event.target.closest(".excerpt-card") && !event.target.closest(".excerpt-menu")) {
        state.excerptEditingId = null;
        renderRoute();
      }
      if (state.skimMenuId && !event.target.closest(".skim-item")) {
        state.skimMenuId = null;
        renderRoute();
      }
    });

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        closeActionMenu();
        closeExcerptMenu();
        if (state.excerptEditingId) {
          state.excerptEditingId = null;
          renderRoute();
        } else if (state.skimMenuId) {
          state.skimMenuId = null;
          renderRoute();
        } else if (document.querySelector("#lightbox-root").innerHTML) document.querySelector("#lightbox-root").innerHTML = "";
        else if (document.querySelector("#modal-root").innerHTML) closeModal();
      }
    });

    window.addEventListener("hashchange", renderRoute);
    window.addEventListener("popstate", () => {
      if (document.querySelector("#modal-root .modal-backdrop")) {
        dismissModal();
        return;
      }
      const lightbox = document.querySelector("#lightbox-root .lightbox");
      if (lightbox) document.querySelector("#lightbox-root").innerHTML = "";
    });
    window.addEventListener("resize", closeActionMenu);
    window.addEventListener("scroll", closeActionMenu, { passive: true });
    document.addEventListener("selectionchange", syncEditorToolbar);
  }

  async function registerServiceWorker() {
    if (!("serviceWorker" in navigator) || !/^https?:$/.test(location.protocol)) return;
    try {
      await navigator.serviceWorker.register("sw.js");
    } catch (error) {
      console.warn("Service Worker 注册失败", error);
    }
  }

  async function init() {
    try {
      await DB.openDB();
      await loadData();
      await syncAssetReferenceCounts();
      logCategoryCounts();
      await loadMeta();
      await refreshStorageStatus();
      bindGlobalEvents();
      renderRoute();
      registerServiceWorker();
      window.setTimeout(() => {
        runOrphanImageCleanup({ automatic: true });
      }, 5000);
    } catch (error) {
      console.error(error);
      document.querySelector("#app").innerHTML = `<div class="empty-state"><strong>本地数据初始化失败</strong><span>${escapeHtml(error.message || "请刷新页面重试。")}</span></div>`;
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();





