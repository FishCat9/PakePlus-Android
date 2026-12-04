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

  function formatBytes(bytes) {
    const number = Number(bytes || 0);
    if (number < 1024) return `${number} B`;
    if (number < 1024 * 1024) return `${(number / 1024).toFixed(1)} KB`;
    return `${(number / 1024 / 1024).toFixed(1)} MB`;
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

  function subcategoriesForCategory(categoryId) {
    const groupId = categoryGroupId(categoryId);
    return state.subcategories
      .filter((item) => (item.group || categoryGroupId(item.category)) === groupId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  function getSubcategory(id) {
    return state.subcategories.find((item) => item.id === id) || null;
  }

  function subcategoryLabel(id) {
    return getSubcategory(id)?.name || "未分类";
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
      createdAt: source.createdAt || new Date().toISOString()
    };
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
          <div class="chip-row">
            <button class="chip ${state.categoryFilter === "all" ? "active" : ""}" type="button" data-action="set-filter" data-filter="all">全部 <span>${allEntries.length}</span></button>
            <button class="chip ${state.categoryFilter === "uncategorized" ? "active" : ""}" type="button" data-action="set-filter" data-filter="uncategorized">未分类</button>
            ${subcategories.map((item) => `<button class="chip ${state.categoryFilter === item.id ? "active" : ""}" type="button" data-action="set-filter" data-filter="${escapeAttr(item.id)}">${escapeHtml(item.name)}</button>`).join("")}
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

  function renderDetail(entry) {
    const category = CATEGORY_MAP[entry.category] || CATEGORY_MAP.movie;
    return `
      <div class="detail-wrap">
        <button class="button subtle" type="button" data-action="go-back">${icon("arrowLeft")} 返回</button>
        <section class="detail-hero">
          <div class="detail-cover">${coverMarkup(entry, true)}</div>
          <div class="detail-info">
            <div class="detail-title-row"><h1>${escapeHtml(entry.title || "未命名作品")}</h1>${entry.isCasual ? `<span class="detail-casual">消遣</span>` : ""}</div>
            <p class="detail-alias"><span>别名</span>${detailValue(entry.alias)}</p>
            <div class="rating-row">${renderStars(entry.rating)}<span class="rating-number">${Number(entry.rating || 0).toFixed(1)} / 5</span></div>
            <dl class="detail-facts">
              <div class="detail-fact"><dt>作者</dt><dd>${detailLinkMarkup(entry.author, "open-author")}</dd></div>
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
              ${entry.leadRole ? `<div class="detail-fact"><dt>主角</dt><dd>${escapeHtml(entry.leadRole)}</dd></div>` : ""}
              ${entry.supportRole ? `<div class="detail-fact"><dt>配角</dt><dd>${escapeHtml(entry.supportRole)}</dd></div>` : ""}
            </dl>` : ""}
          <div class="rich-content">${entry.detailHtml ? reviewHtmlForView(entry.detailHtml) : `<p style="color:var(--muted)">还没有写详细评价。</p>`}</div>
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
          <button class="button subtle" type="button" data-action="cancel-form">${icon("close")} 取消</button>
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
                <div class="cover-preview" id="cover-preview">${entry?.coverImageId && state.assetsById.has(entry.coverImageId) ? `<img src="${escapeAttr(assetUrl(entry.coverImageId))}" alt="封面预览">` : `<div class="placeholder">未上传</div>`}</div>
                <div class="upload-copy">
                  <p>建议使用竖版封面，支持 JPG、PNG、WebP。</p>
                  <input class="file-input" id="cover-file" type="file" accept="image/*">
                  <button class="button" type="button" data-action="choose-cover">${icon("image")} 选择图片</button>
                  ${entry?.coverImageId ? `<button class="button subtle" type="button" data-action="remove-cover">移除封面</button>` : ""}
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
              <label for="detail-editor">详细评价 <span class="hint">支持文字、加粗、小标题、隔断和插入图片</span></label>
              <div class="editor-cast">
                <label for="entry-lead-role">主角 <span class="hint">选填</span></label>
                <input class="input" id="entry-lead-role" type="text" maxlength="120" placeholder="例如：角色名，多个用逗号" value="${escapeAttr(entry?.leadRole || "")}">
                <label for="entry-support-role">配角 <span class="hint">选填</span></label>
                <input class="input" id="entry-support-role" type="text" maxlength="120" placeholder="例如：角色名，多个用逗号" value="${escapeAttr(entry?.supportRole || "")}">
              </div>
              <div class="editor-toolbar">
                <button type="button" data-editor-command="bold"><strong>B</strong></button>
                <button type="button" data-editor-command="italic"><em>I</em></button>
                <button type="button" data-editor-command="heading">小标题</button>
                <button type="button" data-editor-command="divider">隔断</button>
                <button type="button" data-action="insert-review-image">${icon("image")} 插入图片</button>
                <input class="file-input" id="review-image-file" type="file" accept="image/*" multiple>
              </div>
              <div class="editor" id="detail-editor" contenteditable="true" data-placeholder="写下完整感受……">${entry?.detailHtml ? reviewHtmlForView(entry.detailHtml) : ""}</div>
            </div>
          </div>
          <div class="form-actions"><button class="button subtle" type="button" data-action="cancel-form">取消</button><div class="form-actions-right"><button class="button primary" type="submit">${icon("save")} 保存条目</button></div></div>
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
            <h2>使用提示</h2>
            <p>Windows 与手机之间不需要实时同步：导出备份，把 .zip 文件放到 OneDrive / 网盘 / 数据线拷贝，再在另一台设备导入即可。</p>
            <button class="button" type="button" data-action="open-manual">${icon("folder")} 打开使用手册</button>
          </section>
        </div>
      </div>
    `;
  }

  function renderRoute() {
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
      button.addEventListener("click", () => {
        editor?.focus();
        const command = button.dataset.editorCommand;
        if (command === "heading") toggleHeading(editor);
        else if (command === "divider") insertDivider(editor);
        else document.execCommand(command, false, null);
        syncEditorToolbar();
      });
    });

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
    const { detailHtml, reviewImageIds } = editorEntryHtml();
    let coverImageId = form.dataset.coverAssetId || original?.coverImageId || null;
    if (form.dataset.removeCover === "1") coverImageId = null;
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
      rating: formRating(),
      summary,
      leadRole,
      supportRole,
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

  function openModal(content) {
    const root = document.querySelector("#modal-root");
    root.innerHTML = `<div class="modal-backdrop"><section class="modal" role="dialog" aria-modal="true">${content}</section></div>`;
    hydrateIcons(root);
    root.querySelector("input,select,button")?.focus();
  }

  function closeModal() {
    document.querySelector("#modal-root").innerHTML = "";
    state.pendingDeleteSubcategory = null;
    state.nameModalCallback = null;
    state.datePickerTarget = "";
    state.datePickerValue = "";
  }

  function showToast(message, type = "") {
    const region = document.querySelector("#toast-region");
    const toast = document.createElement("div");
    toast.className = `toast ${type}`;
    toast.textContent = message;
    region.appendChild(toast);
    window.setTimeout(() => toast.remove(), 3600);
  }

  function openLightbox(src) {
    const root = document.querySelector("#lightbox-root");
    root.innerHTML = `<div class="lightbox"><button class="lightbox-close" type="button" data-action="close-lightbox" aria-label="关闭">×</button><img src="${escapeAttr(src)}" alt="放大查看"></div>`;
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
    const items = state.subcategories
      .filter((item) => getSubcategoryGroup(item.group || item.category).id === group.id)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    openModal(`
      <h2>管理${escapeHtml(group.name)}子分类</h2>
      <p>${escapeHtml(group.hint)}。删除子分类时，使用它的条目会自动归入“未分类”。</p>
      <div class="field">
        <label for="new-subcategory-name">新建子分类</label>
        <div style="display:flex;gap:8px"><input class="input" id="new-subcategory-name" maxlength="40" placeholder="例如：悬疑"><button class="button primary" type="button" data-action="add-subcategory" data-group="${escapeAttr(group.id)}">添加</button></div>
      </div>
      <div class="backup-list">
        ${items.length ? items.map((item) => `
          <div class="backup-item"><strong>${escapeHtml(item.name)}</strong><span style="display:flex;gap:5px;flex:0 0 auto"><button class="button subtle" type="button" data-action="rename-subcategory" data-id="${escapeAttr(item.id)}">重命名</button><button class="button danger" type="button" data-action="delete-subcategory" data-id="${escapeAttr(item.id)}">删除</button></span></div>
        `).join("") : `<div class="empty-state" style="padding:22px 12px">这个分组还没有自建子分类。</div>`}
      </div>
      <div class="modal-actions"><button class="button" type="button" data-action="close-modal">完成</button></div>
    `);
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
        document.querySelector("#lightbox-root").innerHTML = "";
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





