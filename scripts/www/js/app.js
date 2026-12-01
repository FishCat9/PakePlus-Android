/* CineBook 纯前端应用：本地 IndexedDB + PWA，不依赖后端或构建工具。 */
(function () {
  "use strict";

  const CATEGORIES = [
    { id: "movie", name: "电影", hint: "光影与故事", index: "01" },
    { id: "series", name: "电视剧", hint: "一集一集慢慢看", index: "02" },
    { id: "anime", name: "动漫", hint: "想象与线条", index: "03" },
    { id: "novel", name: "小说", hint: "纸页与想象", index: "04" }
  ];
  const CATEGORY_MAP = Object.fromEntries(CATEGORIES.map((item) => [item.id, item]));
  const CATEGORY_IDS = CATEGORIES.map((item) => item.id);

  const state = {
    entries: [],
    subcategories: [],
    assetsById: new Map(),
    assetUrls: new Map(),
    formAssets: new Map(),
    searchQuery: "",
    searchTimer: null,
    categoryFilter: "all",
    sortBy: "updated-desc",
    storagePersisted: false,
    storageEstimate: null,
    lastBackupAt: null,
    backupRecords: [],
    pendingDeleteSubcategory: null,
    nameModalCallback: null,
    newEntryCategory: "movie",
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
    return { name: "home" };
  }

  function go(path) {
    const next = path === "home" ? "#/" : `#${path.startsWith("/") ? path : `/${path}`}`;
    if (location.hash === next) renderRoute();
    else location.hash = next;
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

  function getSubcategory(id) {
    return state.subcategories.find((item) => item.id === id) || null;
  }

  function subcategoryLabel(id) {
    return getSubcategory(id)?.name || "未分类";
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
    state.entries = await DB.getAll(DB.STORES.entries);
    state.subcategories = await DB.getAll(DB.STORES.subcategories);
    const assets = await DB.getAll(DB.STORES.assets);
    state.assetsById = new Map(assets.map((asset) => [asset.id, asset]));
    state.assetUrls.forEach((url) => URL.revokeObjectURL(url));
    state.assetUrls.clear();
  }

  async function loadMeta() {
    state.lastBackupAt = await DB.getMeta("lastBackupAt", null);
    state.backupRecords = await DB.getMeta("backupRecords", []);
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

  function entryMatchesSearch(entry, query) {
    const keyword = String(query || "").trim().toLowerCase().replace(/\s+/g, "");
    if (!keyword) return false;
    const title = String(entry.title || "").trim().toLowerCase().replace(/\s+/g, "");
    return title.includes(keyword);
  }

  function sortEntries(entries) {
    const sorted = [...entries];
    const [field, direction] = state.sortBy.split("-");
    sorted.sort((a, b) => {
      const comparison = field === "rating"
        ? clamp(a.rating, 0, 5) - clamp(b.rating, 0, 5)
        : new Date(a.updatedAt || a.createdAt || 0) - new Date(b.updatedAt || b.createdAt || 0);
      return direction === "asc" ? comparison : -comparison;
    });
    return sorted;
  }

  function entryCard(entry, showCategory = false, shelf = false) {
    const label = escapeHtml(showCategory ? categoryLabel(entry.category) : subcategoryLabel(entry.subcategory));
    const title = escapeHtml(entry.title || "未命名作品");
    const rating = `${renderStars(entry.rating, true)}<span class="rating-number">${Number(entry.rating || 0).toFixed(1)} / 5</span>`;

    if (shelf) {
      return `
        <article class="entry-card entry-card-shelf">
          <button class="card-click" type="button" data-action="open-entry" data-id="${escapeAttr(entry.id)}" aria-label="查看 ${escapeAttr(entry.title)}">
            <div class="cover shelf-cover">
              ${coverMarkup(entry)}
              <span class="badge shelf-badge">${label}</span>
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
            <div class="card-meta"><span class="badge">${label}</span></div>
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

  function renderHomeResults() {
    const query = state.searchQuery.trim();
    const container = document.querySelector("#home-results");
    const categoryArea = document.querySelector("#home-category-entry");
    if (!container) return;
    if (categoryArea) categoryArea.hidden = Boolean(query);
    if (query) {
      const results = sortEntries(state.entries.filter((entry) => entryMatchesSearch(entry, query)));
      container.innerHTML = `
        <div class="section-heading"><div><h2>搜索结果</h2><p>只搜索作品名称，共 ${results.length} 条</p></div></div>
        ${results.length ? renderEntryGrid(results, true) : `<div class="empty-state"><strong>没有找到相关作品</strong><span>换一个作品名称试试。</span></div>`}
      `;
    } else {
      const recent = sortEntries(state.entries).slice(0, 6);
      container.innerHTML = `
        <div class="section-heading"><div><h2>最近更新</h2><p>你的私人记录，按最近更新排列</p></div><button class="button subtle" type="button" data-action="go-new">${icon("plus")} 新建条目</button></div>
        ${renderEntryGrid(recent)}
      `;
    }
    hydrateIcons(container);
  }

  function renderHome() {
    return `
      <section class="hero">
        <p class="eyebrow">PERSONAL ARCHIVE / 01</p>
        <h1>把看过的作品，留在自己的节奏里。</h1>
        <p>电影、电视剧、动漫与小说，都可以在这里留下评分、短评和完整感受。数据只保存在你的设备上。</p>
      </section>

      <div id="home-category-entry">${homeCategoryMarkup()}</div>

      <div class="search-panel">
        <span class="search-icon" data-icon="search"></span>
        <input id="home-search" type="search" autocomplete="off" placeholder="搜索作品名称" value="${escapeAttr(state.searchQuery)}" aria-label="搜索作品名称">
        ${state.searchQuery ? `<button class="clear-search" type="button" data-action="clear-search" aria-label="清空搜索">${icon("close")}</button>` : ""}
      </div>

      <div id="home-results"></div>
    `;
  }

  function renderCategoryPage(categoryId) {
    const category = CATEGORY_MAP[categoryId] || CATEGORY_MAP.movie;
    const allEntries = state.entries.filter((entry) => entry.category === category.id);
    let filtered = allEntries;
    if (state.categoryFilter === "uncategorized") filtered = allEntries.filter((entry) => !entry.subcategory);
    else if (state.categoryFilter !== "all") filtered = allEntries.filter((entry) => entry.subcategory === state.categoryFilter);
    filtered = sortEntries(filtered);
    const subcategories = state.subcategories.filter((item) => item.category === category.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt));

    return `
      <section class="page-header">
        <div>
          <p class="eyebrow">ARCHIVE / ${category.index}</p>
          <h1>${escapeHtml(category.name)}</h1>
          <p>管理子分类，或直接记录一部${escapeHtml(category.name)}。</p>
        </div>
        <div class="toolbar-right">
          <button class="button" type="button" data-action="manage-categories" data-category="${category.id}">${icon("folder")} 管理分类</button>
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
            <option value="updated-desc" ${state.sortBy === "updated-desc" ? "selected" : ""}>最近更新</option>
            <option value="rating-desc" ${state.sortBy === "rating-desc" ? "selected" : ""}>评分从高到低</option>
            <option value="rating-asc" ${state.sortBy === "rating-asc" ? "selected" : ""}>评分从低到高</option>
            <option value="updated-asc" ${state.sortBy === "updated-asc" ? "selected" : ""}>最早更新</option>
          </select>
        </div>
      </div>

      ${filtered.length ? renderEntryGrid(filtered, false, "shelf") : `<div class="empty-state"><strong>${state.categoryFilter === "all" ? "这个分类还没有作品" : "这个筛选下还没有作品"}</strong><span>可以先新建一条记录，或换一个子分类看看。</span></div>`}
    `;
  }

  function renderDetail(entry) {
    const category = CATEGORY_MAP[entry.category] || CATEGORY_MAP.movie;
    return `
      <div class="detail-wrap">
        <button class="button subtle" type="button" data-action="go-back">${icon("arrowLeft")} 返回</button>
        <section class="detail-hero">
          <div class="detail-cover">${coverMarkup(entry, true)}</div>
          <div class="detail-info">
            <div class="detail-meta"><span class="badge">${escapeHtml(category.name)}</span><span class="badge">${escapeHtml(subcategoryLabel(entry.subcategory))}</span></div>
            <h1>${escapeHtml(entry.title || "未命名作品")}</h1>
            <div class="rating-row">${renderStars(entry.rating)}<span class="rating-number">${Number(entry.rating || 0).toFixed(1)} / 5</span></div>
            <p class="detail-summary">${escapeHtml(entry.summary || "还没有写一段话总结。")}</p>
            <div class="detail-actions">
              <button class="button primary" type="button" data-action="edit-entry" data-id="${escapeAttr(entry.id)}">${icon("edit")} 编辑</button>
              <button class="button danger" type="button" data-action="delete-entry" data-id="${escapeAttr(entry.id)}">${icon("trash")} 删除</button>
            </div>
          </div>
        </section>
        <section class="detail-content">
          <h2>详细评价</h2>
          <div class="rich-content">${entry.detailHtml ? reviewHtmlForView(entry.detailHtml) : `<p style="color:var(--muted)">还没有写详细评价。</p>`}</div>
        </section>
      </div>
    `;
  }

  function ratingPicker(value) {
    const current = clamp(value, 0, 5);
    return `
      <div class="rating-picker" id="rating-picker" data-rating="${current}">
        ${Array.from({ length: 5 }, (_, index) => {
          const starValue = index + 1;
          const fill = clamp((current - index) * 100, 0, 100);
          return `<button class="star-button" type="button" data-action="set-rating" data-value="${starValue}" aria-label="${starValue} 星"><span>★</span><span class="fill" style="width:${fill}%">★</span></button>`;
        }).join("")}
        <span class="rating-value" id="rating-value">${current.toFixed(1)} / 5</span>
      </div>
    `;
  }

  function renderEntryForm(entry = null, defaultCategory = "movie") {
    const isEdit = Boolean(entry);
    const category = entry?.category && CATEGORY_MAP[entry.category] ? entry.category : defaultCategory;
    const subcategories = state.subcategories.filter((item) => item.category === category).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const selectedSubcategory = entry?.subcategory || "";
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
              <select class="select" id="entry-category" required>${CATEGORY_IDS.map((id) => `<option value="${id}" ${id === category ? "selected" : ""}>${escapeHtml(categoryLabel(id))}</option>`).join("")}</select>
            </div>
            <div class="field">
              <label for="entry-subcategory">子分类 <span class="hint">可选</span></label>
              <select class="select" id="entry-subcategory"><option value="">未分类</option>${subcategories.map((item) => `<option value="${escapeAttr(item.id)}" ${selectedSubcategory === item.id ? "selected" : ""}>${escapeHtml(item.name)}</option>`).join("")}</select>
            </div>
            <div class="field full">
              <label for="entry-title">标题</label>
              <input class="input" id="entry-title" type="text" maxlength="160" required placeholder="例如：海边的曼彻斯特" value="${escapeAttr(entry?.title || "")}">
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
            <div class="field full"><label>评分</label>${ratingPicker(entry?.rating || 0)}</div>
            <div class="field full">
              <label for="entry-summary">一段话总结 <span class="hint">会显示在卡片上</span></label>
              <textarea class="textarea" id="entry-summary" maxlength="180" placeholder="用一句话记录它留给你的感觉">${escapeHtml(entry?.summary || "")}</textarea>
            </div>
            <div class="field full">
              <label for="detail-editor">详细评价 <span class="hint">支持文字、加粗、列表和插入图片</span></label>
              <div class="editor-toolbar">
                <button type="button" data-editor-command="bold"><strong>B</strong></button>
                <button type="button" data-editor-command="italic"><em>I</em></button>
                <button type="button" data-editor-command="insertUnorderedList">列表</button>
                <button type="button" data-editor-command="formatBlock" data-editor-value="h2">小标题</button>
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
    const used = formatBytes(estimate.usage);
    const quota = estimate.quota ? formatBytes(estimate.quota) : "浏览器未提供";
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
            <h2>隐私与存储</h2>
            <p>所有内容默认只保存在当前设备。持久化授权可以降低浏览器自动清理数据的概率。</p>
            <div class="status-row"><span class="status-label">持久化存储授权</span><span class="status-value ${state.storagePersisted ? "good" : "warn"}">${state.storagePersisted ? "已获得" : "尚未获得"}</span></div>
            <div class="status-row"><span class="status-label">当前存储用量</span><span class="status-value">${used} / ${quota}</span></div>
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
    } else if (state.route.name === "new") app.innerHTML = renderEntryForm(null, state.newEntryCategory || state.route.category || "movie");
    else if (state.route.name === "edit") {
      const entry = state.entries.find((item) => item.id === state.route.id);
      app.innerHTML = entry ? renderEntryForm(entry, entry.category) : `<div class="empty-state"><strong>找不到这条记录</strong><button class="button primary" type="button" data-action="go-home">返回首页</button></div>`;
    } else if (state.route.name === "settings") app.innerHTML = renderSettings();
    else app.innerHTML = renderHome();

    hydrateIcons(app);
    bindRouteEvents();
    if (state.route.name === "home") {
      renderHomeResults();
      bindHomeSearch();
    }
    window.scrollTo({ top: 0, behavior: "auto" });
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
  }

  function updateSubcategoryOptions(category, selected = "") {
    const select = document.querySelector("#entry-subcategory");
    if (!select) return;
    const options = state.subcategories.filter((item) => item.category === category).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    select.innerHTML = `<option value="">未分类</option>${options.map((item) => `<option value="${escapeAttr(item.id)}" ${selected === item.id ? "selected" : ""}>${escapeHtml(item.name)}</option>`).join("")}`;
  }

  function bindEntryForm(form) {
    const categorySelect = document.querySelector("#entry-category");
    const coverInput = document.querySelector("#cover-file");
    const reviewInput = document.querySelector("#review-image-file");
    const editor = document.querySelector("#detail-editor");

    categorySelect?.addEventListener("change", () => updateSubcategoryOptions(categorySelect.value));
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
        const asset = await compressImage(file, 1400);
        state.formAssets.set(asset.id, asset);
        state.assetsById.set(asset.id, asset);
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
      for (const file of files) {
        try {
          const asset = await compressImage(file, 1600);
          state.formAssets.set(asset.id, asset);
          state.assetsById.set(asset.id, asset);
          editor?.focus();
          document.execCommand("insertHTML", false, `<img data-cinebook-image="${escapeAttr(asset.id)}" src="${escapeAttr(assetUrl(asset.id))}" alt="${escapeAttr(file.name || "评价图片")}">`);
        } catch (error) {
          showToast(error.message || "图片插入失败", "error");
        }
      }
      reviewInput.value = "";
    });

    document.querySelectorAll("[data-editor-command]").forEach((button) => {
      button.addEventListener("click", () => {
        editor?.focus();
        document.execCommand(button.dataset.editorCommand, false, button.dataset.editorValue || null);
      });
    });

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      await saveEntryForm(form);
    });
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
    const id = uid("asset");
    return { id, blob, mimeType, filename: `${id}.${extension}`, originalName: file.name || "", createdAt: new Date().toISOString() };
  }

  function formRating() {
    return clamp(Number(document.querySelector("#rating-picker")?.dataset.rating || 0), 0, 5);
  }

  function editorEntryHtml() {
    const editor = document.querySelector("#detail-editor");
    if (!editor) return { detailHtml: "", reviewImageIds: [] };
    const clone = editor.cloneNode(true);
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
    const category = document.querySelector("#entry-category").value;
    const subcategory = document.querySelector("#entry-subcategory").value || null;
    const summary = document.querySelector("#entry-summary").value.trim();
    const { detailHtml, reviewImageIds } = editorEntryHtml();
    let coverImageId = form.dataset.coverAssetId || original?.coverImageId || null;
    if (form.dataset.removeCover === "1") coverImageId = null;
    const now = new Date().toISOString();
    const entry = {
      id: original?.id || uid("entry"),
      category,
      subcategory,
      title,
      coverImageId,
      rating: formRating(),
      summary,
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
      const referenced = new Set(state.entries.flatMap((item) => collectAssetIds(item)));
      await DB.deleteAssets(oldIds.filter((id) => !referenced.has(id)));
      state.formAssets.clear();
      showToast(original ? "条目已更新" : "条目已保存", "success");
      go(`entry/${entry.id}`);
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

  function openCategoryManager(categoryId) {
    const category = CATEGORY_MAP[categoryId] || CATEGORY_MAP.movie;
    const items = state.subcategories.filter((item) => item.category === category.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    openModal(`
      <h2>管理 ${escapeHtml(category.name)} 分类</h2>
      <p>子分类由你自己维护。删除子分类时，可以先把条目迁移到其他子分类或“未分类”。</p>
      <div class="field">
        <label for="new-subcategory-name">新建子分类</label>
        <div style="display:flex;gap:8px"><input class="input" id="new-subcategory-name" maxlength="40" placeholder="例如：悬疑"><button class="button primary" type="button" data-action="add-subcategory" data-category="${category.id}">添加</button></div>
      </div>
      <div class="backup-list">
        ${items.length ? items.map((item) => `
          <div class="backup-item"><strong>${escapeHtml(item.name)}</strong><span style="display:flex;gap:5px;flex:0 0 auto"><button class="button subtle" type="button" data-action="rename-subcategory" data-id="${escapeAttr(item.id)}">重命名</button><button class="button danger" type="button" data-action="delete-subcategory" data-id="${escapeAttr(item.id)}">删除</button></span></div>
        `).join("") : `<div class="empty-state" style="padding:22px 12px">还没有自建子分类。</div>`}
      </div>
      <div class="modal-actions"><button class="button" type="button" data-action="close-modal">完成</button></div>
    `);
  }

  function openMigrationModal(item) {
    const others = state.subcategories.filter((candidate) => candidate.category === item.category && candidate.id !== item.id);
    state.pendingDeleteSubcategory = item;
    openModal(`
      <h2>删除“${escapeHtml(item.name)}”？</h2>
      <p>删除子分类不会删除条目。请先选择这些条目要去的地方。</p>
      <div class="field"><label for="migration-target">迁移条目到</label><select class="select" id="migration-target"><option value="">未分类</option>${others.map((candidate) => `<option value="${escapeAttr(candidate.id)}">${escapeHtml(candidate.name)}</option>`).join("")}</select></div>
      <div class="modal-actions"><button class="button" type="button" data-action="close-modal">取消</button><button class="button danger" type="button" data-action="confirm-delete-subcategory">${icon("trash")} 删除并迁移</button></div>
    `);
  }

  async function addSubcategory(category, name) {
    const cleanName = String(name || "").trim();
    if (!cleanName) return;
    if (state.subcategories.some((item) => item.category === category && item.name.toLowerCase() === cleanName.toLowerCase())) {
      showToast("这个子分类已经存在", "error");
      return;
    }
    await DB.put(DB.STORES.subcategories, { id: uid("sub"), category, name: cleanName, createdAt: new Date().toISOString() });
    await loadData();
    openCategoryManager(category);
    showToast("子分类已添加", "success");
  }

  async function renameSubcategory(item, name) {
    const cleanName = String(name || "").trim();
    if (!cleanName) return;
    item.name = cleanName;
    await DB.put(DB.STORES.subcategories, item);
    await loadData();
    openCategoryManager(item.category);
    showToast("子分类已重命名", "success");
  }

  async function deleteSubcategoryAndMigrate(item, targetId) {
    const target = targetId || null;
    const entries = state.entries.filter((entry) => entry.subcategory === item.id);
    for (const entry of entries) {
      entry.subcategory = target;
      entry.updatedAt = new Date().toISOString();
      await DB.put(DB.STORES.entries, entry);
    }
    await DB.remove(DB.STORES.subcategories, item.id);
    await loadData();
    state.categoryFilter = "all";
    openCategoryManager(item.category);
    showToast(`已删除子分类，并迁移 ${entries.length} 条记录`, "success");
  }

  function buildExportData() {
    const assetPathById = new Map();
    const images = [];
    const referencedIds = new Set();
    state.entries.forEach((entry) => collectAssetIds(entry).forEach((id) => referencedIds.add(id)));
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
      subcategory: entry.subcategory || null,
      title: entry.title || "",
      coverImage: entry.coverImageId ? (assetPathById.get(entry.coverImageId) || null) : null,
      rating: clamp(entry.rating, 0, 5),
      summary: entry.summary || "",
      detailHtml: exportDetailHtml(entry, assetPathById),
      reviewImages: Array.from(new Set(collectAssetIds(entry).map((id) => assetPathById.get(id)).filter(Boolean))),
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt
    }));

    return {
      app: "CineBook",
      version: 1,
      exportedAt: new Date().toISOString(),
      categories: CATEGORY_IDS,
      subcategories: state.subcategories.map((item) => ({ ...item })),
      images,
      entries
    };
  }

  async function exportBackup() {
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
    }
  }

  async function importBackup(file) {
    if (!file) return;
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
        const id = uid("asset");
        const blob = new Blob([entry.data], { type: metadata?.mimeType || "application/octet-stream" });
        assetIdByPath.set(normalized, id);
        assets.push({ id, blob, mimeType: metadata?.mimeType || blob.type || "application/octet-stream", filename: metadata?.filename || filename, originalName: filename, createdAt: new Date().toISOString() });
      }

      const subcategories = Array.isArray(data.subcategories) ? data.subcategories.map((item) => ({
        id: String(item.id || uid("sub")),
        category: CATEGORY_MAP[item.category] ? item.category : "movie",
        name: String(item.name || "未命名子分类"),
        createdAt: item.createdAt || new Date().toISOString()
      })) : [];

      const entries = data.entries.map((item) => {
        const detail = importedDetailHtml(item.detailHtml || "", assetIdByPath);
        return {
          id: String(item.id || uid("entry")),
          category: CATEGORY_MAP[item.category] ? item.category : "movie",
          subcategory: item.subcategory || null,
          title: String(item.title || "未命名作品"),
          coverImageId: item.coverImage ? (assetIdByPath.get(String(item.coverImage).replace(/^\.\//, "")) || null) : null,
          rating: clamp(item.rating, 0, 5),
          summary: String(item.summary || ""),
          detailHtml: detail.html,
          reviewImageIds: detail.usedIds,
          createdAt: item.createdAt || new Date().toISOString(),
          updatedAt: item.updatedAt || item.createdAt || new Date().toISOString()
        };
      });

      await DB.replaceAllData({ entries, subcategories, assets });
      await loadData();
      state.categoryFilter = "all";
      state.searchQuery = "";
      showToast(`已恢复 ${entries.length} 条记录`, "success");
      go("home");
    } catch (error) {
      console.error(error);
      showToast(error.message || "导入失败，请确认选择的是 CineBook 备份 zip", "error");
    }
  }

  function setRating(value) {
    const picker = document.querySelector("#rating-picker");
    if (!picker) return;
    const rating = clamp(value, 0, 5);
    picker.dataset.rating = rating;
    picker.querySelectorAll(".star-button").forEach((button, index) => {
      const fill = clamp((rating - index) * 100, 0, 100);
      const fillElement = button.querySelector(".fill");
      if (fillElement) fillElement.style.width = `${fill}%`;
    });
    const label = document.querySelector("#rating-value");
    if (label) label.textContent = `${rating.toFixed(1)} / 5`;
  }

  function bindGlobalEvents() {
    document.addEventListener("click", async (event) => {
      const goButton = event.target.closest("[data-go]");
      if (goButton) {
        event.preventDefault();
        if (goButton.dataset.go === "new") state.newEntryCategory = state.route.name === "category" ? state.route.category : "movie";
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
        return;
      }
      const action = actionElement.dataset.action;

      if (action === "close-lightbox") {
        document.querySelector("#lightbox-root").innerHTML = "";
        return;
      }
      if (action === "go-home") return go("home");
      if (action === "go-back") return history.length > 1 ? history.back() : go("home");
      if (action === "go-new") {
        state.newEntryCategory = actionElement.dataset.category || "movie";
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
          const deletedAssetIds = collectAssetIds(entry);
          await DB.remove(DB.STORES.entries, entry.id);
          await loadData();
          const referenced = new Set(state.entries.flatMap((item) => collectAssetIds(item)));
          await DB.deleteAssets(deletedAssetIds.filter((id) => !referenced.has(id)));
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
      if (action === "manage-categories") return openCategoryManager(actionElement.dataset.category);
      if (action === "add-subcategory") {
        await addSubcategory(actionElement.dataset.category, document.querySelector("#new-subcategory-name")?.value);
        return;
      }
      if (action === "rename-subcategory") {
        const item = state.subcategories.find((candidate) => candidate.id === actionElement.dataset.id);
        if (item) openNameModal("重命名子分类", item.name, (name) => renameSubcategory(item, name));
        return;
      }
      if (action === "delete-subcategory") {
        const item = state.subcategories.find((candidate) => candidate.id === actionElement.dataset.id);
        if (item) openMigrationModal(item);
        return;
      }
      if (action === "confirm-delete-subcategory") {
        const item = state.pendingDeleteSubcategory;
        const target = document.querySelector("#migration-target")?.value || null;
        if (item) await deleteSubcategoryAndMigrate(item, target);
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
        const value = Number(actionElement.dataset.value);
        const rect = actionElement.getBoundingClientRect();
        const half = event.clientX ? event.clientX - rect.left < rect.width / 2 : false;
        setRating(half ? value - .5 : value);
        return;
      }
      if (action === "cancel-form") {
        if (state.route.name === "edit") return go(`entry/${state.route.id}`);
        return go(state.newEntryCategory ? `category/${state.newEntryCategory}` : "home");
      }
      if (action === "export-backup") return exportBackup();
      if (action === "choose-import") return document.querySelector("#import-file")?.click();
      if (action === "open-manual") return window.open("使用手册.md", "_blank");
    });

    document.addEventListener("change", async (event) => {
      if (event.target.id === "import-file") {
        await importBackup(event.target.files?.[0]);
        event.target.value = "";
      }
    });

    document.addEventListener("click", (event) => {
      const image = event.target.closest(".rich-content img, .editor img");
      if (image && image.src) openLightbox(image.src);
    });

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        closeActionMenu();
        if (document.querySelector("#lightbox-root").innerHTML) document.querySelector("#lightbox-root").innerHTML = "";
        else if (document.querySelector("#modal-root").innerHTML) closeModal();
      }
    });

    window.addEventListener("hashchange", renderRoute);
    window.addEventListener("resize", closeActionMenu);
    window.addEventListener("scroll", closeActionMenu, { passive: true });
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
      await loadMeta();
      await refreshStorageStatus();
      bindGlobalEvents();
      renderRoute();
      registerServiceWorker();
    } catch (error) {
      console.error(error);
      document.querySelector("#app").innerHTML = `<div class="empty-state"><strong>本地数据初始化失败</strong><span>${escapeHtml(error.message || "请刷新页面重试。")}</span></div>`;
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();





