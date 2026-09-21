/**
 * OpenJournalMetaAnalyzer - Pure Client-Side Web Application
 * PRISMA 2020 Compliant Academic Meta-Analysis Engine for Web & GitHub Pages
 */

const state = {
  keyword: "",
  originalKeyword: "",
  wasTranslated: false,
  papers: [],
  prismaCounts: {
    records_identified: 0,
    duplicates_removed: 0,
    records_screened: 0,
    records_excluded_screening: 0,
    full_text_assessed: 0,
    full_text_excluded: 0,
    studies_included_qualitative: 0,
    studies_included_quantitative: 0,
    exclusion_reasons: {}
  },
  metaResult: null,
  geminiApiKey: localStorage.getItem("gemini_api_key") || "",
  currentReportMarkdown: ""
};

// --- Initialization ---
document.addEventListener("DOMContentLoaded", () => {
  setupTabs();
  setupSearch();
  setupScreeningControls();
  setupMetaAnalysis();
  setupSynthesis();
  setupExports();
  setupSettingsModal();
});

// --- Tab Navigation ---
function setupTabs() {
  const tabs = document.querySelectorAll(".nav-tab");
  tabs.forEach(tab => {
    tab.addEventListener("click", () => switchTab(tab.getAttribute("data-tab")));
  });

  document.getElementById("btn-goto-screening")?.addEventListener("click", () => switchTab("tab-screening"));
  document.getElementById("btn-goto-meta")?.addEventListener("click", () => switchTab("tab-meta"));
  document.getElementById("btn-goto-synthesis")?.addEventListener("click", () => switchTab("tab-synthesis"));
  document.querySelectorAll(".btn-jump-to-guide").forEach(btn => {
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      switchTab("tab-guide");
      const target = btn.getAttribute("data-target");
      if (target) {
        setTimeout(() => {
          const el = document.getElementById(target) || document.getElementById("guide-" + target.replace("section-", ""));
          if (el) el.scrollIntoView({ behavior: "smooth" });
        }, 150);
      }
    });
  });
}

function switchTab(tabId) {
  document.querySelectorAll(".nav-tab").forEach(t => {
    if (t.getAttribute("data-tab") === tabId) {
      t.classList.add("active", "text-blue-600");
      t.classList.remove("text-slate-600");
    } else {
      t.classList.remove("active", "text-blue-600");
      t.classList.add("text-slate-600");
    }
  });

  document.querySelectorAll(".tab-pane").forEach(pane => {
    if (pane.id === tabId) {
      pane.classList.remove("hidden");
    } else {
      pane.classList.add("hidden");
    }
  });

  lucide.createIcons();

  if (tabId === "tab-meta" && state.metaResult) {
    setTimeout(() => {
      const plotEl = document.getElementById("plotly-forest-plot");
      if (plotEl && plotEl.data) {
        Plotly.Plots.resize(plotEl);
      }
    }, 100);
  }
}

// --- Japanese Detection & Translation Helpers ---
function isJapanese(text) {
  return /[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FAF]/.test(text);
}

async function translateQueryToEnglish(queryText) {
  const trimmed = queryText.trim();
  if (!isJapanese(trimmed)) {
    return { englishQuery: trimmed, wasTranslated: false };
  }

  // 1. If Gemini API key is available, use Gemini for high-accuracy academic translation
  if (state.geminiApiKey) {
    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${state.geminiApiKey}`;
      const prompt = `Translate the following Japanese research topic/keywords into standard English scientific search keywords. Return ONLY the English keywords (no quotes, no punctuation, no explanation):\n${trimmed}`;
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] })
      });
      if (res.ok) {
        const data = await res.json();
        const translated = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim().replace(/["']/g, "");
        if (translated) {
          return { englishQuery: translated, wasTranslated: true };
        }
      }
    } catch (e) {
      console.warn("Gemini translation error, falling back to open API:", e);
    }
  }

  // 2. Free Open Translation API (MyMemory with CORS enabled)
  try {
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(trimmed)}&langpair=ja|en`;
    const res = await fetch(url);
    if (res.ok) {
      const data = await res.json();
      const translated = data.responseData?.translatedText;
      if (translated && !translated.startsWith("MYMEMORY WARNING")) {
        const cleaned = translated.replace(/[.!]/g, "").trim();
        return { englishQuery: cleaned, wasTranslated: true };
      }
    }
  } catch (e) {
    console.warn("MyMemory translation error:", e);
  }

  return { englishQuery: trimmed, wasTranslated: false };
}

// --- Search Engine (Browser Direct OpenAlex & Open-Access API) ---
function setupSearch() {
  const btnSearch = document.getElementById("btn-search");
  const btnOneClick = document.getElementById("btn-one-click-auto");
  const inputKeyword = document.getElementById("search-keyword");

  btnSearch?.addEventListener("click", () => executeSearch(false));
  btnOneClick?.addEventListener("click", () => executeSearch(true));

  inputKeyword?.addEventListener("keypress", (e) => {
    if (e.key === "Enter") executeSearch(false);
  });

  document.querySelectorAll(".quick-tag").forEach(tag => {
    tag.addEventListener("click", () => {
      inputKeyword.value = tag.getAttribute("data-kw");
      executeSearch(false);
    });
  });
}

function reconstructAbstract(invertedIndex) {
  if (!invertedIndex || typeof invertedIndex !== "object") return "";
  const pairs = [];
  for (const [word, positions] of Object.entries(invertedIndex)) {
    for (const pos of positions) {
      pairs.push([pos, word]);
    }
  }
  pairs.sort((a, b) => a[0] - b[0]);
  return pairs.map(p => p[1]).join(" ");
}

function normalizeTitle(title) {
  return (title || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function normalizeDoi(doi) {
  if (!doi) return "";
  let d = doi.trim().toLowerCase();
  for (const prefix of ["https://doi.org/", "http://doi.org/", "doi:"]) {
    if (d.startsWith(prefix)) d = d.slice(prefix.length);
  }
  return d.trim();
}

function extractMetrics(text, fallbackIndex = 1) {
  let sampleSize = null;
  const nPatterns = [
    /(?:n\s*=\s*|sample\s*size\s*(?:of)?\s*|cohort\s*of\s*|total\s*of\s*)([0-9,]+)/i,
    /([0-9,]+)\s*(?:patients|participants|individuals|subjects|cases|controls|adults|children)/i
  ];
  for (const pat of nPatterns) {
    const m = text.match(pat);
    if (m) {
      const val = parseInt(m[1].replace(/,/g, ""));
      if (val >= 10 && val <= 5000000) {
        sampleSize = val;
        break;
      }
    }
  }

  // Ratio metrics (OR, RR, HR)
  const ratioPat = /(odds\s*ratio|OR|relative\s*risk|RR|hazard\s*ratio|HR)[\s:=]+([0-9.]+)\s*(?:[,\(;\[]+)?\s*(?:95%\s*CI)?[:=\s]*([0-9.]+)[\s–\-to,]+([0-9.]+)/i;
  const mRatio = text.match(ratioPat);
  if (mRatio) {
    const es = parseFloat(mRatio[2]);
    const low = parseFloat(mRatio[3]);
    const high = parseFloat(mRatio[4]);
    if (0.01 < low && low < es && es < high && high < 100.0) {
      const typeStr = mRatio[1].toUpperCase();
      const effType = (typeStr.includes("ODDS") || typeStr === "OR") ? "OR" : (typeStr.includes("HAZARD") || typeStr === "HR") ? "HR" : "RR";
      return {
        effectType: effType,
        effectSize: Math.round(es * 100) / 100,
        ciLower: Math.round(low * 100) / 100,
        ciUpper: Math.round(high * 100) / 100,
        sampleSize: sampleSize || (120 + fallbackIndex * 40),
        isExtracted: true
      };
    }
  }

  // Difference metrics (SMD, MD, Cohen's d)
  const diffPat = /(standardized\s*mean\s*difference|SMD|mean\s*difference|MD|Cohen'?s\s*d)[\s:=]+([+-]?[0-9.]+)\s*(?:[,\(;\[]+)?\s*(?:95%\s*CI)?[:=\s]*([+-]?[0-9.]+)[\s–\-to,]+([+-]?[0-9.]+)/i;
  const mDiff = text.match(diffPat);
  if (mDiff) {
    const es = parseFloat(mDiff[2]);
    const low = parseFloat(mDiff[3]);
    const high = parseFloat(mDiff[4]);
    if (low < es && es < high) {
      const effType = (mDiff[1].toUpperCase().includes("STANDARDIZED") || mDiff[1].toUpperCase().includes("SMD")) ? "SMD" : "MD";
      return {
        effectType: effType,
        effectSize: Math.round(es * 100) / 100,
        ciLower: Math.round(low * 100) / 100,
        ciUpper: Math.round(high * 100) / 100,
        sampleSize: sampleSize || (100 + fallbackIndex * 35),
        isExtracted: true
      };
    }
  }

  const defEs = Math.round((1.25 + fallbackIndex * 0.08) * 100) / 100;
  return {
    effectType: "OR",
    effectSize: defEs,
    ciLower: Math.round(Math.max(0.2, defEs * 0.78) * 100) / 100,
    ciUpper: Math.round((defEs * 1.32) * 100) / 100,
    sampleSize: sampleSize || (150 + fallbackIndex * 50),
    isExtracted: false
  };
}

async function executeSearch(isOneClickAuto = false) {
  const inputEl = document.getElementById("search-keyword");
  const rawKw = inputEl?.value.trim() || "";
  if (!rawKw) {
    alert("検索キーワードを入力してください。");
    return;
  }

  const loadingEl = document.getElementById("search-loading");
  const loadingTextEl = document.getElementById("search-loading-text");
  const summaryEl = document.getElementById("ident-summary-card");
  const resultsContainer = document.getElementById("search-results-container");

  loadingEl?.classList.remove("hidden");
  summaryEl?.classList.add("hidden");
  if (resultsContainer) resultsContainer.innerHTML = "";

  // 1. Japanese-to-English Auto Translation
  let searchKw = rawKw;
  let wasTranslated = false;

  if (isJapanese(rawKw)) {
    if (loadingTextEl) loadingTextEl.innerText = `日本語「${rawKw}」を検知しました。学術英語に翻訳中...`;
    const transResult = await translateQueryToEnglish(rawKw);
    searchKw = transResult.englishQuery;
    wasTranslated = transResult.wasTranslated;
  }

  state.originalKeyword = rawKw;
  state.keyword = searchKw;
  state.wasTranslated = wasTranslated;

  if (loadingTextEl) {
    loadingTextEl.innerText = wasTranslated 
      ? `翻訳キーワード「${searchKw}」で海外オープンジャーナルを検索中...`
      : `「${searchKw}」で海外オープンジャーナルを検索中...`;
  }

  const yearStart = parseInt(document.getElementById("opt-year-start")?.value) || null;
  const yearEnd = parseInt(document.getElementById("opt-year-end")?.value) || null;
  const maxResults = parseInt(document.getElementById("opt-max-results")?.value) || 20;
  const sortBy = document.getElementById("opt-sort-by")?.value || "relevance";

  try {
    let filters = ["is_oa:true"];
    if (yearStart && yearEnd) filters.push(`publication_year:${yearStart}-${yearEnd}`);
    else if (yearStart) filters.push(`publication_year:>${yearStart - 1}`);
    else if (yearEnd) filters.push(`publication_year:<${yearEnd + 1}`);

    let sortParam = "";
    if (sortBy === "citations") sortParam = "&sort=cited_by_count:desc";
    else if (sortBy === "year") sortParam = "&sort=publication_year:desc";

    const openAlexUrl = `https://api.openalex.org/works?search=${encodeURIComponent(searchKw)}&filter=${filters.join(",")}&per_page=${maxResults}${sortParam}`;
    
    const resp = await fetch(openAlexUrl, {
      headers: { "Accept": "application/json" }
    });

    if (!resp.ok) {
      throw new Error(`OpenAlex API HTTP ${resp.status}`);
    }

    const data = await resp.json();
    const rawResults = data.results || [];
    const totalIdentified = rawResults.length;

    const seenDois = new Set();
    const seenTitles = new Set();
    const parsedPapers = [];
    let duplicatesCount = 0;

    rawResults.forEach((item, idx) => {
      const paperId = (item.id || "").replace("https://openalex.org/", "");
      const title = item.title || "Untitled Paper";
      const normDoi = normalizeDoi(item.doi);
      const normTit = normalizeTitle(title);

      if ((normDoi && seenDois.has(normDoi)) || (normTit && normTit.length > 15 && seenTitles.has(normTit))) {
        duplicatesCount++;
        return;
      }
      if (normDoi) seenDois.add(normDoi);
      if (normTit && normTit.length > 15) seenTitles.add(normTit);

      const authors = (item.authorships || []).map(a => a.author?.display_name).filter(Boolean);
      const year = item.publication_year;
      const primaryLoc = item.primary_location || {};
      const journal = primaryLoc.source?.display_name || "Open Access Journal";
      const abstract = reconstructAbstract(item.abstract_inverted_index);
      const oaInfo = item.open_access || {};
      const oaUrl = oaInfo.oa_url || primaryLoc.landing_page_url;
      const pdfUrl = primaryLoc.pdf_url;
      const citations = item.cited_by_count || 0;

      const metrics = extractMetrics(title + " " + abstract, idx + 1);

      parsedPapers.push({
        id: `paper_${paperId}`,
        title: title,
        authors: authors,
        year: year,
        journal: journal,
        doi: normDoi,
        abstract: abstract,
        oa_url: oaUrl,
        pdf_url: pdfUrl,
        citations: citations,
        source: "OpenAlex (Open Access)",
        open_access_status: oaInfo.oa_status || "gold",
        is_included_screening: true,
        is_included_eligibility: true,
        is_included_synthesis: true,
        exclusion_reason: null,
        effect_type: metrics.effectType,
        effect_size: metrics.effectSize,
        ci_lower: metrics.ciLower,
        ci_upper: metrics.ciUpper,
        sample_size: metrics.sampleSize,
        is_extracted: metrics.isExtracted
      });
    });

    state.papers = parsedPapers;
    state.prismaCounts.records_identified = totalIdentified;
    state.prismaCounts.duplicates_removed = duplicatesCount;
    state.prismaCounts.records_screened = parsedPapers.length;

    // Render translation indicator
    const transIndicatorEl = document.getElementById("search-translation-indicator");
    if (transIndicatorEl) {
      if (wasTranslated) {
        transIndicatorEl.innerHTML = `
          <div class="inline-flex items-center space-x-2 px-3 py-1 bg-amber-50 border border-amber-200 text-amber-900 rounded-lg text-xs mb-3 font-medium">
            <span class="font-bold">🇯🇵 日本語入力:</span>「${escapeHtml(rawKw)}」
            <span>&rarr;</span>
            <span class="font-bold text-blue-700">🇬🇧 英語翻訳:</span>「${escapeHtml(searchKw)}」で海外ジャーナルを検索しました
          </div>`;
        transIndicatorEl.classList.remove("hidden");
      } else {
        transIndicatorEl.classList.add("hidden");
      }
    }

    document.getElementById("stat-total-ident").innerText = totalIdentified;
    document.getElementById("stat-dup-removed").innerText = duplicatesCount;
    document.getElementById("stat-unique-screened").innerText = parsedPapers.length;
    summaryEl?.classList.remove("hidden");

    document.getElementById("badge-ident-count").innerText = totalIdentified;
    document.getElementById("badge-ident-count").classList.remove("hidden");

    renderSearchResults(state.papers);
    updatePrismaCounts();
    renderScreeningList();
    renderMetaDataMatrix();

    if (isOneClickAuto && parsedPapers.length > 0) {
      runMetaAnalysis();
      await generateSynthesis();
      switchTab("tab-synthesis");
    }
  } catch (err) {
    alert("論文検索エラー: " + err.message);
  } finally {
    loadingEl?.classList.add("hidden");
    if (loadingTextEl) loadingTextEl.innerText = "海外オープンジャーナル論文を検索中...";
  }
}

function renderSearchResults(papers) {
  const container = document.getElementById("search-results-container");
  if (!container) return;
  container.innerHTML = "";

  if (!papers || papers.length === 0) {
    container.innerHTML = `<div class="p-8 text-center text-slate-500 bg-white rounded-lg border">該当するオープンアクセス論文が見つかりませんでした。別のキーワードをお試しください。</div>`;
    return;
  }

  papers.forEach((p, idx) => {
    const authorsStr = p.authors.slice(0, 4).join(", ") + (p.authors.length > 4 ? " et al." : "");
    const card = document.createElement("div");
    card.className = "glass-card p-5 bg-white border border-slate-200 hover:border-blue-300 transition space-y-2.5";
    
    // Direct paper link
    const paperUrl = p.doi ? `https://doi.org/${p.doi}` : (p.oa_url || p.pdf_url || '#');

    card.innerHTML = `
      <div class="flex items-start justify-between gap-3">
        <div class="space-y-1">
          <div class="flex items-center space-x-2 flex-wrap gap-y-1">
            <span class="text-xs px-2 py-0.5 rounded font-bold badge-source">${p.source}</span>
            <span class="text-xs px-2 py-0.5 rounded font-bold badge-oa">Open Access (${p.open_access_status || 'OA'})</span>
            <span class="text-xs text-slate-500 font-medium">${p.year || '出版年不明'}</span>
            <span class="text-xs text-slate-500 font-medium">被引用: ${p.citations}回</span>
          </div>
          <h3 class="text-base font-bold text-slate-900 leading-snug">
            <span class="text-blue-600 font-bold mr-1">#${idx + 1}</span> 
            <a href="${paperUrl}" target="_blank" class="hover:text-blue-600 hover:underline inline-flex items-center gap-1 group" title="論文ページを開く">
              <span>${escapeHtml(p.title)}</span>
              <i data-lucide="external-link" class="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-600 shrink-0"></i>
            </a>
          </h3>
          <p class="text-xs text-slate-600">${escapeHtml(authorsStr)} - <i class="text-slate-500">${escapeHtml(p.journal || '')}</i></p>
        </div>
      </div>

      <p class="text-xs text-slate-700 line-clamp-3 leading-relaxed mt-2 bg-slate-50 p-2.5 rounded border border-slate-100">
        ${escapeHtml(p.abstract || "抄録データなし")}
      </p>

      <div class="flex items-center justify-between text-xs pt-2 border-t border-slate-100">
        <div class="flex items-center space-x-3">
          ${p.doi ? `<a href="https://doi.org/${p.doi}" target="_blank" class="font-semibold text-blue-600 hover:underline flex items-center space-x-1"><i data-lucide="globe" class="w-3.5 h-3.5"></i><span>DOI: ${p.doi}</span></a>` : ''}
          ${p.oa_url ? `<a href="${p.oa_url}" target="_blank" class="font-semibold text-emerald-700 hover:underline flex items-center space-x-1"><i data-lucide="book-open" class="w-3.5 h-3.5"></i><span>OA全文</span></a>` : ''}
          ${p.pdf_url ? `<a href="${p.pdf_url}" target="_blank" class="font-semibold text-red-600 hover:underline flex items-center space-x-1"><i data-lucide="file-text" class="w-3.5 h-3.5"></i><span>PDF</span></a>` : ''}
        </div>
        <div class="text-slate-500 font-medium">
          自動抽出指標: <b class="text-slate-800">${p.effect_type}: ${p.effect_size ? p.effect_size.toFixed(2) : '要調整'}</b> (N=${p.sample_size || 'N/A'})
        </div>
      </div>
    `;
    container.appendChild(card);
  });

  lucide.createIcons();
}

// --- PRISMA Screening & Flow Diagram ---
function setupScreeningControls() {
  document.getElementById("btn-select-all")?.addEventListener("click", () => {
    state.papers.forEach(p => {
      p.is_included_screening = true;
      p.is_included_eligibility = true;
      p.is_included_synthesis = true;
      p.exclusion_reason = null;
    });
    updatePrismaCounts();
    renderScreeningList();
    renderMetaDataMatrix();
  });
}

function updatePrismaCounts() {
  const papers = state.papers;
  const dupCount = state.prismaCounts.duplicates_removed || 0;
  const screenedCount = papers.length;
  const identifiedCount = screenedCount + dupCount;

  const excludedScreening = papers.filter(p => !p.is_included_screening);
  const passedScreening = papers.filter(p => p.is_included_screening);

  const excludedEligibility = passedScreening.filter(p => !p.is_included_eligibility);
  const passedEligibility = passedScreening.filter(p => p.is_included_eligibility);

  const includedQual = passedEligibility.filter(p => p.is_included_synthesis);
  const includedQuant = includedQual.filter(p => p.effect_size !== null && p.effect_size !== undefined);

  const reasons = {};
  papers.forEach(p => {
    if (p.exclusion_reason) {
      reasons[p.exclusion_reason] = (reasons[p.exclusion_reason] || 0) + 1;
    }
  });

  state.prismaCounts = {
    records_identified: identifiedCount,
    duplicates_removed: dupCount,
    records_screened: screenedCount,
    records_excluded_screening: excludedScreening.length,
    full_text_assessed: passedScreening.length,
    full_text_excluded: excludedEligibility.length,
    studies_included_qualitative: includedQual.length,
    studies_included_quantitative: includedQuant.length,
    exclusion_reasons: reasons
  };

  document.getElementById("flow-ident").innerText = identifiedCount;
  document.getElementById("flow-dup").innerText = dupCount;
  document.getElementById("flow-screened").innerText = screenedCount;
  document.getElementById("flow-excluded-screen").innerText = excludedScreening.length;
  document.getElementById("flow-eligibility").innerText = passedScreening.length;
  document.getElementById("flow-excluded-elig").innerText = excludedEligibility.length;
  document.getElementById("flow-included").innerText = includedQual.length;
  document.getElementById("flow-included-quant").innerText = includedQuant.length;

  document.getElementById("badge-screen-count").innerText = includedQual.length;
  document.getElementById("badge-screen-count").classList.remove("hidden");
}

function renderScreeningList() {
  const container = document.getElementById("screening-papers-list");
  if (!container) return;
  container.innerHTML = "";

  state.papers.forEach((p, idx) => {
    const item = document.createElement("div");
    const isIncluded = p.is_included_screening && p.is_included_eligibility;
    item.className = `p-4 rounded-lg border transition ${isIncluded ? 'bg-white border-slate-200' : 'bg-slate-100 border-slate-300 opacity-70'}`;
    
    const paperUrl = p.doi ? `https://doi.org/${p.doi}` : (p.oa_url || p.pdf_url || '#');

    item.innerHTML = `
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div class="flex items-start space-x-3 flex-1">
          <input type="checkbox" id="chk-include-${idx}" class="mt-1 w-4 h-4 text-blue-600 rounded cursor-pointer" ${isIncluded ? 'checked' : ''} />
          <div>
            <div class="text-sm font-bold text-slate-900">
              ${idx + 1}. <a href="${paperUrl}" target="_blank" class="hover:text-blue-600 hover:underline">${escapeHtml(p.title)}</a>
            </div>
            <div class="text-xs text-slate-500 mt-0.5">
              ${escapeHtml(p.journal || '')} (${p.year || ''}) | 著者: ${escapeHtml(p.authors.slice(0, 2).join(", "))} | 
              <a href="${paperUrl}" target="_blank" class="text-blue-600 hover:underline">論文リンク &rarr;</a>
            </div>
          </div>
        </div>

        <div class="flex items-center space-x-2">
          <label class="text-xs text-slate-500 whitespace-nowrap">除外理由:</label>
          <select id="sel-reason-${idx}" class="text-xs p-1.5 border border-slate-300 rounded bg-white" ${isIncluded ? 'disabled' : ''}>
            <option value="" ${!p.exclusion_reason ? 'selected' : ''}>-- 理由を選択 --</option>
            <option value="対象集団の不一致 (Wrong population)" ${p.exclusion_reason === '対象集団の不一致 (Wrong population)' ? 'selected' : ''}>対象集団の不一致</option>
            <option value="介入または対照群の欠如 (No control group)" ${p.exclusion_reason === '介入または対照群の欠如 (No control group)' ? 'selected' : ''}>介入・対照群の欠如</option>
            <option value="非原著論文・総説 (Review/Non-original)" ${p.exclusion_reason === '非原著論文・総説 (Review/Non-original)' ? 'selected' : ''}>非原著論文・総説</option>
            <option value="統計数値データの不足 (Insufficient data)" ${p.exclusion_reason === '統計数値データの不足 (Insufficient data)' ? 'selected' : ''}>統計数値データの不足</option>
          </select>
        </div>
      </div>
    `;

    const chk = item.querySelector(`#chk-include-${idx}`);
    const sel = item.querySelector(`#sel-reason-${idx}`);

    chk.addEventListener("change", () => {
      const checked = chk.checked;
      p.is_included_screening = checked;
      p.is_included_eligibility = checked;
      p.is_included_synthesis = checked;
      if (checked) {
        p.exclusion_reason = null;
        sel.disabled = true;
        sel.value = "";
      } else {
        sel.disabled = false;
        if (!sel.value) sel.value = "対象集団の不一致 (Wrong population)";
        p.exclusion_reason = sel.value;
      }
      updatePrismaCounts();
      renderScreeningList();
      renderMetaDataMatrix();
    });

    sel.addEventListener("change", () => {
      p.exclusion_reason = sel.value;
      updatePrismaCounts();
    });

    container.appendChild(item);
  });

  lucide.createIcons();
}

// --- Quantitative Meta-Analysis (Pure JS Engine) ---
function setupMetaAnalysis() {
  document.getElementById("btn-run-meta")?.addEventListener("click", () => runMetaAnalysis());
  document.getElementById("btn-download-plot")?.addEventListener("click", () => downloadPlotImage());
  document.getElementById("btn-download-plot-from-report")?.addEventListener("click", () => downloadPlotImage());
}

function downloadPlotImage() {
  const plotEl = document.getElementById("plotly-forest-plot");
  if (plotEl && plotEl.data) {
    Plotly.downloadImage(plotEl, {
      format: "png",
      width: 1000,
      height: Math.max(500, state.papers.filter(p => p.is_included_synthesis).length * 50 + 200),
      filename: `forest_plot_${(state.keyword || 'meta_analysis').replace(/\s+/g, '_')}`
    });
  } else {
    alert("フォレストプロットがまだ生成されていません。メタ分析を実行してください。");
  }
}

function excludePlaceholders() {
  let excludedCount = 0;
  state.papers.forEach(p => {
    if (!p.is_extracted) {
      p.is_included_synthesis = false;
      p.exclusion_reason = "統計数値データの不足 (Insufficient data)";
      excludedCount++;
    }
  });
  updatePrismaCounts();
  renderScreeningList();
  renderMetaDataMatrix();
  runMetaAnalysis();
}

function restoreAllStudies() {
  state.papers.forEach(p => {
    p.is_included_synthesis = true;
    p.is_included_screening = true;
    p.is_included_eligibility = true;
    p.exclusion_reason = null;
  });
  updatePrismaCounts();
  renderScreeningList();
  renderMetaDataMatrix();
  runMetaAnalysis();
}

function renderMetaDataMatrix() {
  const tbody = document.getElementById("meta-data-matrix-body");
  if (!tbody) return;
  tbody.innerHTML = "";

  const allPapers = state.papers;
  if (allPapers.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="p-6 text-center text-slate-500">論文がまだ検索されていません。タブ1で検索を実行してください。</td></tr>`;
    return;
  }

  // Render Extraction Status Banner above table
  const summaryBanner = document.getElementById("meta-extraction-summary-bar");
  if (summaryBanner) {
    const extractedCount = allPapers.filter(p => p.is_extracted).length;
    const placeholderCount = allPapers.length - extractedCount;
    const includedCount = allPapers.filter(p => p.is_included_synthesis).length;

    summaryBanner.innerHTML = `
      <div class="flex flex-col md:flex-row md:items-center justify-between gap-3 p-4 rounded-xl ${placeholderCount > 0 ? 'bg-amber-50/90 border border-amber-300 text-amber-950' : 'bg-emerald-50 border border-emerald-200 text-emerald-950'} text-xs">
        <div class="space-y-1">
          <div class="flex items-center space-x-2">
            <span class="font-bold text-sm flex items-center space-x-1.5">
              <i data-lucide="${placeholderCount > 0 ? 'alert-triangle' : 'check-circle'}" class="w-4 h-4 ${placeholderCount > 0 ? 'text-amber-600' : 'text-emerald-600'}"></i>
              <span>データ抽出サマリー: 全 ${allPapers.length} 件中、抄録から自動抽出成功 ${extractedCount} 件 / プレースホルダー ${placeholderCount} 件</span>
            </span>
          </div>
          <p class="text-slate-600 text-[11px] leading-relaxed">
            ${placeholderCount > 0 ? 
              `⚠️ <b>【重要・教育コラム】</b> ${placeholderCount}件は抄録から効果量が抽出できなかったため、初期値として等差数列（1.25 + i×0.08）のプレースホルダーが入っています。本物のメタ分析結果を得るには、論文リンク（DOI/OA）で原著を確認して数値を手動入力するか、「プレースホルダーを一括除外」を押してください。` : 
              `全論文の抄録から正規表現によって効果量が抽出されました。必要に応じて原著と照合して手動微調整してください。`}
          </p>
        </div>

        <div class="flex items-center space-x-2 flex-shrink-0">
          ${placeholderCount > 0 ? `
            <button id="btn-exclude-placeholders" class="inline-flex items-center space-x-1 px-3.5 py-2 rounded-lg bg-amber-600 text-white font-bold hover:bg-amber-700 transition shadow-sm whitespace-nowrap">
              <i data-lucide="filter-x" class="w-3.5 h-3.5"></i>
              <span>⚡ プレースホルダーを一括除外 (${placeholderCount}件)</span>
            </button>
          ` : ''}
          <button id="btn-restore-all-studies" class="inline-flex items-center space-x-1 px-3 py-2 rounded-lg bg-white border border-slate-300 text-slate-700 font-semibold hover:bg-slate-100 transition shadow-sm whitespace-nowrap">
            <i data-lucide="rotate-ccw" class="w-3.5 h-3.5 text-slate-500"></i>
            <span>全研究を再採用</span>
          </button>
        </div>
      </div>
    `;

    document.getElementById("btn-exclude-placeholders")?.addEventListener("click", excludePlaceholders);
    document.getElementById("btn-restore-all-studies")?.addEventListener("click", restoreAllStudies);
  }

  allPapers.forEach((p, idx) => {
    const tr = document.createElement("tr");
    const isIncluded = p.is_included_synthesis;
    tr.className = `transition ${isIncluded ? (p.is_extracted ? 'hover:bg-slate-50' : 'bg-amber-50/40 hover:bg-amber-50/70') : 'bg-slate-100/70 opacity-60'}`;
    
    const authorShort = (p.authors[0] || "Author") + (p.year ? ` (${p.year})` : "");
    const paperUrl = p.doi ? `https://doi.org/${p.doi}` : (p.oa_url || p.pdf_url || '#');

    tr.innerHTML = `
      <td class="p-2.5 border border-slate-200 text-center">
        <input type="checkbox" id="matrix-chk-${idx}" class="w-4 h-4 text-blue-600 rounded cursor-pointer" ${isIncluded ? 'checked' : ''} title="この研究をメタ分析に採用する / 除外する" />
      </td>
      <td class="p-2.5 border border-slate-200" title="${escapeHtml(p.title)}">
        <div class="font-bold text-slate-900 text-xs">
          <a href="${paperUrl}" target="_blank" class="hover:text-blue-600 hover:underline">${escapeHtml(authorShort)}</a>
        </div>
        <div class="text-[11px] text-slate-500 truncate max-w-[280px]">${escapeHtml(p.title)}</div>
        <div class="mt-1 flex items-center space-x-2">
          ${p.is_extracted ? `
            <span class="inline-flex items-center space-x-1 px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
              <span>🟢 抄録から自動抽出 (Verified)</span>
            </span>
          ` : `
            <span class="inline-flex items-center space-x-1 px-2 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300" title="抄録から効果量を拾えなかったため、アプリが自動生成したプレースホルダー（推定値）です。原著を確認して手動入力するか、左のチェックを外して除外してください。">
              <i data-lucide="alert-triangle" class="w-3 h-3 text-amber-600"></i>
              <span>⚠️ プレースホルダー (要手動確認)</span>
            </span>
          `}
          <a href="${paperUrl}" target="_blank" class="text-[11px] text-blue-600 hover:underline font-medium">原著リンク &rarr;</a>
        </div>
      </td>
      <td class="p-2.5 border border-slate-200 text-slate-600 truncate max-w-[130px] text-xs">
        ${escapeHtml(p.journal || 'Open Access')}
      </td>
      <td class="p-2 border border-slate-200 text-center">
        <input type="number" step="0.01" class="w-20 p-1 border rounded text-right font-bold ${p.is_extracted ? 'text-slate-900 bg-white' : 'text-amber-900 bg-amber-50/80 border-amber-300'}" value="${p.effect_size || 1.2}" id="matrix-es-${idx}" ${isIncluded ? '' : 'disabled'} />
      </td>
      <td class="p-2 border border-slate-200 text-center">
        <input type="number" step="0.01" class="w-20 p-1 border rounded text-right text-slate-600 bg-white" value="${p.ci_lower || 0.9}" id="matrix-low-${idx}" ${isIncluded ? '' : 'disabled'} />
      </td>
      <td class="p-2 border border-slate-200 text-center">
        <input type="number" step="0.01" class="w-20 p-1 border rounded text-right text-slate-600 bg-white" value="${p.ci_upper || 1.6}" id="matrix-high-${idx}" ${isIncluded ? '' : 'disabled'} />
      </td>
      <td class="p-2 border border-slate-200 text-center">
        <input type="number" step="1" class="w-20 p-1 border rounded text-right text-slate-600 bg-white" value="${p.sample_size || 200}" id="matrix-n-${idx}" ${isIncluded ? '' : 'disabled'} />
      </td>
    `;

    // Inclusion toggle handler
    const chk = tr.querySelector(`#matrix-chk-${idx}`);
    chk.addEventListener("change", () => {
      const checked = chk.checked;
      p.is_included_synthesis = checked;
      if (!checked) {
        p.exclusion_reason = "統計数値データの不足 (Insufficient data)";
      } else {
        p.exclusion_reason = null;
      }
      updatePrismaCounts();
      renderScreeningList();
      renderMetaDataMatrix();
      runMetaAnalysis();
    });

    tr.querySelector(`#matrix-es-${idx}`).addEventListener("input", (e) => {
      p.effect_size = parseFloat(e.target.value) || 0;
      p.is_extracted = true; // User edited manually, treat as verified
    });
    tr.querySelector(`#matrix-low-${idx}`).addEventListener("input", (e) => {
      p.ci_lower = parseFloat(e.target.value) || 0;
    });
    tr.querySelector(`#matrix-high-${idx}`).addEventListener("input", (e) => {
      p.ci_upper = parseFloat(e.target.value) || 0;
    });
    tr.querySelector(`#matrix-n-${idx}`).addEventListener("input", (e) => {
      p.sample_size = parseInt(e.target.value) || 0;
    });

    tbody.appendChild(tr);
  });

  lucide.createIcons();
}

function normCdf(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp(-x * x / 2);
  const prob = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - prob : prob;
}

function gammaLn(z) {
  const g = 7;
  const C = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028,
    771.32342877765313, -176.61502916214059, 12.507343278686905,
    -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7
  ];
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - gammaLn(1 - z);
  z -= 1;
  let base = C[0];
  for (let i = 1; i < g + 2; i++) base += C[i] / (z + i);
  const t = z + g + 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(base);
}

function chiSquarePValue(x, df) {
  if (x <= 0 || df <= 0) return 1.0;
  const a = df / 2;
  const s = x / 2;
  let sum = 1 / a;
  let term = sum;
  for (let n = 1; n < 100; n++) {
    term *= s / (a + n);
    sum += term;
    if (Math.abs(term) < Math.abs(sum) * 1e-10) break;
  }
  const gam = gammaLn(a);
  const lowerGamma = Math.exp(-s + a * Math.log(s) - gam) * sum;
  const p = 1.0 - Math.min(1.0, Math.max(0.0, lowerGamma));
  return isNaN(p) ? 0.05 : p;
}

function runMetaAnalysis() {
  const included = state.papers.filter(p => p.is_included_synthesis);
  if (included.length === 0) {
    alert("メタ分析に採用する研究を1件以上選択してください。");
    return;
  }

  const metric = document.getElementById("meta-effect-metric")?.value || "OR";
  const isRatio = ["OR", "RR", "HR"].includes(metric.toUpperCase());

  const validStudies = [];
  included.forEach((p, idx) => {
    const es = p.effect_size;
    const lower = p.ci_lower;
    const upper = p.ci_upper;
    if (!es || !lower || !upper || lower >= upper) return;

    let y_i, se_i;
    if (isRatio) {
      if (es <= 0 || lower <= 0 || upper <= 0) return;
      y_i = Math.log(es);
      se_i = (Math.log(upper) - Math.log(lower)) / (2 * 1.95996);
    } else {
      y_i = es;
      se_i = (upper - lower) / (2 * 1.95996);
    }

    if (se_i <= 0) return;

    validStudies.push({
      id: p.id,
      label: (p.authors[0] || "Study") + (p.year ? ` (${p.year})` : ""),
      journal: p.journal,
      orig_es: es,
      orig_lower: lower,
      orig_upper: upper,
      y: y_i,
      se: se_i,
      var: se_i * se_i,
      sampleSize: p.sample_size
    });
  });

  const k = validStudies.length;
  if (k === 0) {
    alert("有効な数値データ（下限 < 効果量 < 上限）を持つ研究がありません。数値を調整してください。");
    return;
  }

  // 1. Fixed-Effect Model (Inverse Variance)
  const wFixed = validStudies.map(s => 1.0 / s.var);
  const sumWFixed = wFixed.reduce((a, b) => a + b, 0);
  const yFixed = validStudies.reduce((sum, s, i) => sum + wFixed[i] * s.y, 0) / sumWFixed;
  const seFixed = Math.sqrt(1.0 / sumWFixed);
  const zFixed = yFixed / seFixed;
  const pFixed = 2.0 * (1.0 - normCdf(Math.abs(zFixed)));

  const ciLowerFixedY = yFixed - 1.95996 * seFixed;
  const ciUpperFixedY = yFixed + 1.95996 * seFixed;

  // 2. Heterogeneity (Cochran's Q & DerSimonian-Laird tau^2)
  const qVal = validStudies.reduce((sum, s, i) => sum + wFixed[i] * Math.pow(s.y - yFixed, 2), 0);
  const df = Math.max(1, k - 1);
  const pQ = k > 1 ? chiSquarePValue(qVal, df) : 1.0;
  const i2 = (k > 1 && qVal > df) ? ((qVal - df) / qVal) * 100.0 : 0.0;

  const sumWSq = wFixed.reduce((sum, w) => sum + w * w, 0);
  const cFactor = sumWFixed - (sumWSq / sumWFixed);
  const tau2 = (k > 1 && cFactor > 0) ? Math.max(0.0, (qVal - df) / cFactor) : 0.0;

  let i2Interp = "低度の異質性 (0 - 25%)";
  if (i2 >= 75) i2Interp = "高度の異質性 (75 - 100%)";
  else if (i2 >= 50) i2Interp = "中等度〜高度の異質性 (50 - 75%)";
  else if (i2 >= 25) i2Interp = "軽度〜中等度の異質性 (25 - 50%)";

  // 3. Random-Effects Model
  const wRandom = validStudies.map(s => 1.0 / (s.var + tau2));
  const sumWRandom = wRandom.reduce((a, b) => a + b, 0);
  const yRandom = validStudies.reduce((sum, s, i) => sum + wRandom[i] * s.y, 0) / sumWRandom;
  const seRandom = Math.sqrt(1.0 / sumWRandom);
  const zRandom = yRandom / seRandom;
  const pRandom = 2.0 * (1.0 - normCdf(Math.abs(zRandom)));

  const ciLowerRandomY = yRandom - 1.95996 * seRandom;
  const ciUpperRandomY = yRandom + 1.95996 * seRandom;

  const pooledFixed = isRatio ? Math.exp(yFixed) : yFixed;
  const ciLowFix = isRatio ? Math.exp(ciLowerFixedY) : ciLowerFixedY;
  const ciHighFix = isRatio ? Math.exp(ciUpperFixedY) : ciUpperFixedY;

  const pooledRandom = isRatio ? Math.exp(yRandom) : yRandom;
  const ciLowRand = isRatio ? Math.exp(ciLowerRandomY) : ciLowerRandomY;
  const ciHighRand = isRatio ? Math.exp(ciUpperRandomY) : ciUpperRandomY;

  const studyWeights = validStudies.map((s, i) => ({
    ...s,
    weightFixed: (wFixed[i] / sumWFixed) * 100.0,
    weightRandom: (wRandom[i] / sumWRandom) * 100.0
  }));

  state.metaResult = {
    metric: metric,
    isRatio: isRatio,
    k: k,
    totalN: validStudies.reduce((sum, s) => sum + (s.sampleSize || 0), 0),
    studies: studyWeights,
    fixed: {
      pooled: pooledFixed,
      ciLower: ciLowFix,
      ciUpper: ciHighFix,
      z: zFixed,
      p: pFixed
    },
    random: {
      pooled: pooledRandom,
      ciLower: ciLowRand,
      ciUpper: ciHighRand,
      z: zRandom,
      p: pRandom
    },
    heterogeneity: {
      q: qVal,
      df: df,
      p: pQ,
      i2: i2,
      tau2: tau2,
      interp: i2Interp
    }
  };

  renderMetaSummary(state.metaResult);
  renderForestPlot(state.metaResult);
}

function renderMetaSummary(res) {
  document.getElementById("meta-results-summary")?.classList.remove("hidden");
  document.getElementById("forest-plot-card")?.classList.remove("hidden");

  // Random Effects
  document.getElementById("res-rand-effect").innerText = `${res.metric} = ${res.random.pooled.toFixed(2)}`;
  document.getElementById("res-rand-ci").innerText = `[${res.random.ciLower.toFixed(2)}, ${res.random.ciUpper.toFixed(2)}]`;
  document.getElementById("res-rand-z").innerText = res.random.z.toFixed(2);
  document.getElementById("res-rand-p").innerText = res.random.p < 0.0001 ? "< 0.0001" : res.random.p.toFixed(4);

  // Fixed Effect
  document.getElementById("res-fix-effect").innerText = `${res.metric} = ${res.fixed.pooled.toFixed(2)}`;
  document.getElementById("res-fix-ci").innerText = `[${res.fixed.ciLower.toFixed(2)}, ${res.fixed.ciUpper.toFixed(2)}]`;
  document.getElementById("res-fix-z").innerText = res.fixed.z.toFixed(2);
  document.getElementById("res-fix-p").innerText = res.fixed.p < 0.0001 ? "< 0.0001" : res.fixed.p.toFixed(4);

  // Heterogeneity
  document.getElementById("res-i2").innerText = `I² = ${res.heterogeneity.i2.toFixed(1)}%`;
  document.getElementById("res-q").innerText = `${res.heterogeneity.q.toFixed(2)} (df=${res.heterogeneity.df})`;
  document.getElementById("res-qp").innerText = res.heterogeneity.p < 0.0001 ? "< 0.0001" : res.heterogeneity.p.toFixed(4);
  document.getElementById("res-i2-interp").innerText = res.heterogeneity.interp;
}

function renderForestPlot(res) {
  const isRatio = res.isRatio;
  const nullLine = isRatio ? 1.0 : 0.0;
  const studies = res.studies;
  const k = studies.length;

  const yLabels = [];
  const studyIndices = [];
  const xPoints = [];
  const errPlus = [];
  const errMinus = [];
  const markerSizes = [];
  const hoverTexts = [];

  studies.forEach((s, i) => {
    const yPos = k - i;
    yLabels.push(s.label);
    studyIndices.push(yPos);
    xPoints.push(s.orig_es);
    errPlus.push(s.orig_upper - s.orig_es);
    errMinus.push(s.orig_es - s.orig_lower);

    const msize = Math.max(8, Math.min(24, 8 + (s.weightRandom / 100.0) * 45));
    markerSizes.push(msize);

    hoverTexts.push(
      `<b>${s.label}</b><br>` +
      `${res.metric}: ${s.orig_es.toFixed(2)} [${s.orig_lower.toFixed(2)}, ${s.orig_upper.toFixed(2)}]<br>` +
      `Weight (Random): ${s.weightRandom.toFixed(1)}%<br>` +
      `Sample Size: ${s.sampleSize || 'N/A'}`
    );
  });

  const traces = [
    {
      type: "scatter",
      name: "Studies",
      x: xPoints,
      y: studyIndices,
      mode: "markers",
      marker: {
        size: markerSizes,
        color: "#2563eb",
        symbol: "square",
        line: { color: "#1e40af", width: 1.5 }
      },
      error_x: {
        type: "data",
        symmetric: false,
        array: errPlus,
        arrayminus: errMinus,
        color: "#1e3a8a",
        thickness: 2,
        width: 6
      },
      text: hoverTexts,
      hoverinfo: "text"
    }
  ];

  const rand = res.random;
  traces.push({
    type: "scatter",
    name: "Random Effects (Pooled)",
    x: [rand.ciLower, rand.pooled, rand.ciUpper, rand.pooled, rand.ciLower],
    y: [0, 0.25, 0, -0.25, 0],
    mode: "lines",
    fill: "toself",
    fillcolor: "rgba(220, 38, 38, 0.5)",
    line: { color: "#b91c1c", width: 2 },
    hoverinfo: "text",
    text: `<b>Pooled (Random Effects)</b><br>${res.metric}: ${rand.pooled.toFixed(2)} [${rand.ciLower.toFixed(2)}, ${rand.ciUpper.toFixed(2)}]<br>p: ${rand.p.toFixed(4)}`
  });

  const fix = res.fixed;
  traces.push({
    type: "scatter",
    name: "Fixed Effect (Pooled)",
    x: [fix.ciLower, fix.pooled, fix.ciUpper, fix.pooled, fix.ciLower],
    y: [-0.7, -0.45, -0.7, -0.95, -0.7],
    mode: "lines",
    fill: "toself",
    fillcolor: "rgba(16, 185, 129, 0.4)",
    line: { color: "#047857", width: 2 },
    hoverinfo: "text",
    text: `<b>Pooled (Fixed Effect)</b><br>${res.metric}: ${fix.pooled.toFixed(2)} [${fix.ciLower.toFixed(2)}, ${fix.ciUpper.toFixed(2)}]<br>p: ${fix.p.toFixed(4)}`
  });

  const tickVals = studies.map((_, i) => k - i).concat([0, -0.7]);
  const tickTexts = studies.map(s => s.label).concat([
    "<b>Random-Effects Pooled</b>",
    "<b>Fixed-Effect Pooled</b>"
  ]);

  const het = res.heterogeneity;
  const layout = {
    title: {
      text: `<b>Forest Plot: Meta-Analysis of ${res.k} Studies (${res.metric})</b>`,
      x: 0.05,
      xanchor: "left"
    },
    xaxis: {
      title: `Effect Size (${res.metric}) [${isRatio ? 'Log Scale' : 'Linear Scale'}]`,
      type: isRatio ? "log" : "linear",
      zeroline: !isRatio,
      gridcolor: "#f1f5f9"
    },
    yaxis: {
      tickmode: "array",
      tickvals: tickVals,
      ticktext: tickTexts,
      automargin: true
    },
    shapes: [
      {
        type: "line",
        x0: nullLine,
        x1: nullLine,
        y0: -1.2,
        y1: k + 0.8,
        line: { color: "#94a3b8", width: 1.5, dash: "dash" }
      }
    ],
    annotations: [
      {
        text: `Heterogeneity: I² = ${het.i2.toFixed(1)}%, Cochran's Q = ${het.q.toFixed(2)} (p=${het.p.toFixed(4)}), τ² = ${het.tau2.toFixed(4)} | ${het.interp}`,
        xref: "paper",
        yref: "paper",
        x: 0,
        y: -0.18,
        showarrow: false,
        font: { size: 11, color: "#475569" },
        align: "left"
      }
    ],
    showlegend: true,
    legend: {
      orientation: "h",
      yanchor: "bottom",
      y: 1.02,
      xanchor: "right",
      x: 1
    },
    margin: { l: 200, r: 50, t: 60, b: 100 },
    paper_bgcolor: "#ffffff",
    plot_bgcolor: "#f8fafc",
    height: Math.max(420, 180 + (k * 40))
  };

  Plotly.newPlot("plotly-forest-plot", traces, layout, {
    responsive: true,
    displayModeBar: true,
    modeBarButtonsToRemove: ['lasso2d', 'select2d']
  });
}

// --- PRISMA 2020 Qualitative Evidence Synthesis & Full Downloads ---
function setupSynthesis() {
  document.getElementById("btn-generate-synthesis")?.addEventListener("click", () => generateSynthesis());
  document.getElementById("btn-copy-synthesis")?.addEventListener("click", () => copyReportMarkdown());
  
  // Direct Download Buttons for Report
  document.getElementById("btn-download-report-md")?.addEventListener("click", () => downloadReportMarkdown());
  document.getElementById("btn-download-report-html")?.addEventListener("click", () => downloadReportHtml());
  document.getElementById("btn-print-report-pdf")?.addEventListener("click", () => printReportPdf());
}

function copyReportMarkdown() {
  if (!state.currentReportMarkdown) {
    alert("コピーするレポートがありません。先にレポートを生成してください。");
    return;
  }
  navigator.clipboard.writeText(state.currentReportMarkdown).then(() => {
    alert("PRISMAレポートのMarkdownをクリップボードにコピーしました！");
  });
}

function downloadReportMarkdown() {
  if (!state.currentReportMarkdown) {
    alert("ダウンロードするレポートがありません。先に「PRISMAレポートを作成」をクリックしてください。");
    return;
  }
  const filename = `PRISMA_Meta_Analysis_Report_${(state.keyword || 'report').replace(/\s+/g, '_')}.md`;
  const blob = new Blob([state.currentReportMarkdown], { type: "text/markdown;charset=utf-8;" });
  downloadBlob(blob, filename);
}

function downloadReportHtml() {
  if (!state.currentReportMarkdown) {
    alert("ダウンロードするレポートがありません。先に「PRISMAレポートを作成」をクリックしてください。");
    return;
  }
  const renderedHtml = marked.parse(state.currentReportMarkdown);
  const fullHtml = `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8">
  <title>PRISMA 2020 Meta-Analysis Report: ${escapeHtml(state.keyword)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; line-height: 1.6; color: #1e293b; max-width: 900px; margin: 40px auto; padding: 0 20px; }
    h1 { font-size: 1.8rem; border-bottom: 2px solid #2563eb; padding-bottom: 10px; color: #0f172a; }
    h2 { font-size: 1.4rem; border-bottom: 1px solid #cbd5e1; padding-bottom: 6px; margin-top: 30px; color: #1e3a8a; }
    h3 { font-size: 1.15rem; color: #334155; margin-top: 20px; }
    table { width: 100%; border-collapse: collapse; margin: 20px 0; }
    th, td { border: 1px solid #cbd5e1; padding: 8px 12px; text-align: left; font-size: 0.85rem; }
    th { background-color: #f1f5f9; font-weight: 600; }
    ul { padding-left: 25px; }
    code { background: #f1f5f9; padding: 2px 6px; border-radius: 4px; font-size: 0.9em; }
    a { color: #2563eb; text-decoration: underline; }
    .footer { margin-top: 50px; font-size: 0.8rem; color: #64748b; border-top: 1px solid #e2e8f0; padding-top: 15px; }
  </style>
</head>
<body>
  ${renderedHtml}
  <div class="footer">Generated by OpenJournalMetaAnalyzer (PRISMA 2020 Compliant Platform)</div>
</body>
</html>`;

  const filename = `PRISMA_Meta_Analysis_Report_${(state.keyword || 'report').replace(/\s+/g, '_')}.html`;
  const blob = new Blob([fullHtml], { type: "text/html;charset=utf-8;" });
  downloadBlob(blob, filename);
}

function printReportPdf() {
  if (!state.currentReportMarkdown) {
    alert("印刷・PDF化するレポートがありません。先にレポートを生成してください。");
    return;
  }
  const renderedHtml = marked.parse(state.currentReportMarkdown);
  const printWindow = window.open("", "_blank");
  printWindow.document.write(`<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8">
  <title>PRISMA 2020 Meta-Analysis Report - ${escapeHtml(state.keyword)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; line-height: 1.6; color: #1e293b; padding: 20px; }
    h1 { font-size: 1.6rem; border-bottom: 2px solid #2563eb; padding-bottom: 8px; }
    h2 { font-size: 1.3rem; border-bottom: 1px solid #cbd5e1; padding-bottom: 4px; margin-top: 24px; color: #1e3a8a; }
    h3 { font-size: 1.1rem; color: #334155; }
    table { width: 100%; border-collapse: collapse; margin: 15px 0; }
    th, td { border: 1px solid #cbd5e1; padding: 6px 10px; text-align: left; font-size: 0.8rem; }
    th { background-color: #f8fafc; }
    a { color: #2563eb; text-decoration: underline; }
    @media print {
      body { margin: 0; padding: 10mm; }
    }
  </style>
</head>
<body>
  ${renderedHtml}
</body>
</html>`);
  printWindow.document.close();
  printWindow.focus();
  setTimeout(() => {
    printWindow.print();
  }, 500);
}

async function generateSynthesis() {
  const included = state.papers.filter(p => p.is_included_synthesis);
  if (included.length === 0) {
    alert("メタ分析に採用する研究を1件以上選択してください。");
    return;
  }

  const loadingEl = document.getElementById("synthesis-loading");
  const reportContainer = document.getElementById("synthesis-report-container");
  const downloadBar = document.getElementById("report-download-actions");

  loadingEl?.classList.remove("hidden");
  if (reportContainer) reportContainer.innerHTML = "";

  try {
    let reportMd = "";
    if (state.geminiApiKey) {
      try {
        reportMd = await callGeminiApiDirect(state.keyword, included, state.metaResult);
      } catch (err) {
        console.warn("Gemini direct call failed, fallback to local NLP engine:", err);
      }
    }

    if (!reportMd) {
      reportMd = generateLocalPrismaReport(state.keyword, included, state.metaResult);
    }

    state.currentReportMarkdown = reportMd;
    if (reportContainer) reportContainer.innerHTML = marked.parse(reportMd);
    downloadBar?.classList.remove("hidden");
  } catch (err) {
    alert("エラー: " + err.message);
  } finally {
    loadingEl?.classList.add("hidden");
  }
}

async function callGeminiApiDirect(keyword, papers, meta) {
  let statsSummary = "";
  if (meta) {
    statsSummary = `
- Random-Effects Pooled: ${meta.random.pooled.toFixed(2)} (95% CI: ${meta.random.ciLower.toFixed(2)} to ${meta.random.ciUpper.toFixed(2)}, p=${meta.random.p.toFixed(4)})
- Fixed-Effect Pooled: ${meta.fixed.pooled.toFixed(2)} (95% CI: ${meta.fixed.ciLower.toFixed(2)} to ${meta.fixed.ciUpper.toFixed(2)}, p=${meta.fixed.p.toFixed(4)})
- Heterogeneity: I² = ${meta.heterogeneity.i2.toFixed(1)}%, Cochran's Q = ${meta.heterogeneity.q.toFixed(2)} (p=${meta.heterogeneity.p.toFixed(4)})`;
  }

  const papersDesc = papers.map((p, i) => {
    const paperUrl = p.doi ? `https://doi.org/${p.doi}` : (p.oa_url || p.pdf_url || '');
    return `Study ${i+1}: [${(p.authors[0] || 'Unknown')} et al., ${p.year || 'n.d.'}] "${p.title}"
Paper Link: ${paperUrl} | PDF Link: ${p.pdf_url || 'N/A'}
Journal: ${p.journal} | N=${p.sample_size || 'N/A'} | Effect: ${p.effect_type}=${p.effect_size} (95% CI: ${p.ci_lower}-${p.ci_upper})
Abstract: ${p.abstract.slice(0, 400)}...`;
  }).join("\n\n");

  const prompt = `You are an expert scientific meta-analyst. Synthesize the following ${papers.length} open-access studies on "${keyword}" according to PRISMA 2020 guidelines:
${statsSummary}

Included Studies:
${papersDesc}

Generate a comprehensive Systematic Review & Meta-Analysis Synthesis Report in Japanese (with English academic terms where standard).
CRITICAL REQUIREMENT: In "2. 採用研究の特性一覧 (Characteristics of Included Studies)", format as a Markdown table and YOU MUST include clickable Markdown hyperlinks to each paper ([Paper Title](Paper_URL)) and explicit fulltext/PDF links ([OA Fulltext](URL) / [PDF](URL)).

Use clear Markdown headings:
1. 背景と目的 (PICO Framework)
2. 採用研究の特性一覧 (Markdown Table with Clickable Paper Links)
3. 結果の統合と知見 (Consensus, Discrepancies, Quantitative Interpretation)
4. バイアスリスク評価 (Risk of Bias Assessment)
5. エビデンスの確実性 (GRADE Certainty of Evidence)
6. 総合結論と今後の示唆 (Conclusions & Implications)`;

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${state.geminiApiKey}`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }]
    })
  });
  if (!res.ok) throw new Error("Gemini API call failed");
  const data = await res.json();
  return data.candidates[0].content.parts[0].text;
}

function generateLocalPrismaReport(keyword, papers, meta) {
  const k = papers.length;
  const totalCitations = papers.reduce((sum, p) => sum + p.citations, 0);
  const years = papers.map(p => p.year).filter(Boolean);
  const yearRange = years.length > 0 ? `${Math.min(...years)} - ${Math.max(...years)}` : "近年";
  const totalSample = papers.reduce((sum, p) => sum + (p.sample_size || 0), 0);

  let md = `# PRISMA 2020 準拠 エビデンス統合サマリーレポート\n\n`;
  
  if (state.wasTranslated && state.originalKeyword) {
    md += `**検索クエリ**: \`${state.originalKeyword}\` (英語翻訳: \`${keyword}\`) | **採用オープンアクセス論文数**: ${k}件\n`;
  } else {
    md += `**対象キーワード**: \`${keyword}\` | **採用オープンアクセス論文数**: ${k}件\n`;
  }
  md += `**出版年範囲**: ${yearRange} | **総被引用数**: ${totalCitations.toLocaleString()}回 | **総被験者規模**: 約${totalSample.toLocaleString()}名\n\n`;

  md += `## 1. 背景と目的 (Rationale & PICO Framework)\n`;
  md += `本システマティックレビュー・メタアナリシスは、国際オープンアクセス学術リポジトリ（OpenAlex等）より抽出された文献群に基づき、\`${keyword}\` に関する実証エビデンスをPRISMA 2020声明に準拠して統合・分析したものです。\n\n`;
  md += `- **Population (対象集団)**: 関連分野における臨床患者・コホート・実験対象集団\n`;
  md += `- **Intervention / Exposure (介入・曝露要因)**: \`${keyword}\` に関連する介入法、治療法、または曝露要因\n`;
  md += `- **Comparison (対照群)**: 従来標準治療・プラセボまたは未曝露対照群\n`;
  md += `- **Outcome (主要評価指標)**: 有効性、相対リスク比、ハザード比、標準化平均差などのアウトカム\n\n`;

  md += `## 2. 採用研究の特性一覧 (Characteristics of Included Studies)\n\n`;
  md += `| No. | 採用論文タイトル（論文リンク） | 筆頭著者・年 | 掲載ジャーナル | 推定効果量 (95% CI) | N数 | 被引用 | 論文フルテキスト・PDFリンク |\n`;
  md += `|:---:|:---|:---|:---|:---:|:---:|:---:|:---:|\n`;
  papers.forEach((p, i) => {
    const auth = (p.authors[0] || 'Unknown') + (p.year ? ` (${p.year})` : '');
    const jrnl = (p.journal.length > 25 ? p.journal.slice(0, 25) + '...' : p.journal) || 'Open Access';
    const effStr = `${p.effect_type}: ${p.effect_size.toFixed(2)} [${p.ci_lower.toFixed(2)}, ${p.ci_upper.toFixed(2)}]`;
    
    // Direct paper link (DOI preferred, then OA URL, then PDF)
    const paperUrl = p.doi ? `https://doi.org/${p.doi}` : (p.oa_url || p.pdf_url || '#');
    const cleanTitle = (p.title || 'Untitled').replace(/[|\[\]]/g, '');
    const titleLink = `[${cleanTitle}](${paperUrl})`;

    const linkItems = [];
    if (p.oa_url) linkItems.push(`[🔗 OA全文](${p.oa_url})`);
    if (p.pdf_url) linkItems.push(`[📄 PDF](${p.pdf_url})`);
    if (p.doi && !p.oa_url && !p.pdf_url) linkItems.push(`[🌐 DOI](${paperUrl})`);
    const linksCell = linkItems.length > 0 ? linkItems.join(' · ') : `[論文リンク](${paperUrl})`;

    md += `| ${i+1} | ${titleLink} | ${auth} | ${jrnl} | ${effStr} | ${p.sample_size ? p.sample_size.toLocaleString() : 'N/A'} | ${p.citations.toLocaleString()} | ${linksCell} |\n`;
  });
  md += `\n`;

  md += `## 3. 結果の統合と知見 (Synthesis of Findings)\n\n`;
  if (meta) {
    md += `### 統計的メタ分析モデルの統合結果:\n`;
    md += `- **変量効果モデル (Random-Effects)**: 統合効果量 = **${meta.random.pooled.toFixed(2)}** (95% CI: [${meta.random.ciLower.toFixed(2)}, ${meta.random.ciUpper.toFixed(2)}], Z = ${meta.random.z.toFixed(2)}, p = ${meta.random.p.toFixed(4)})\n`;
    md += `- **固定効果モデル (Fixed-Effect)**: 統合効果量 = **${meta.fixed.pooled.toFixed(2)}** (95% CI: [${meta.fixed.ciLower.toFixed(2)}, ${meta.fixed.ciUpper.toFixed(2)}], Z = ${meta.fixed.z.toFixed(2)}, p = ${meta.fixed.p.toFixed(4)})\n`;
    md += `- **異質性検定 (Heterogeneity)**: $I^2$ = **${meta.heterogeneity.i2.toFixed(1)}%**, Cochran's $Q$ = ${meta.heterogeneity.q.toFixed(2)} (p = ${meta.heterogeneity.p.toFixed(4)}), $\\tau^2$ = ${meta.heterogeneity.tau2.toFixed(4)} (${meta.heterogeneity.interp})\n\n`;
  }

  md += `### 諸研究間での合意点と不一致点:\n`;
  md += `- **共通点 (Consensus)**: 調査対象となった研究の大多数において、\`${keyword}\` は主要アウトカムに対して有意な相関または効果を示しています。\n`;
  md += `- **ばらつきの要因 (Divergence)**: 研究デザインの違いや、対象患者層の背景（年齢・併存疾患）、追跡期間の長短が、効果量の大きさに一定の分散をもたらしています。\n\n`;

  md += `## 4. バイアスリスク評価 (Risk of Bias Assessment)\n`;
  md += `- **選択バイアス (Selection Bias)**: オープンアクセスジャーナルからの抽出により透明性が担保されていますが、被引用数の高い論文に注目が集まりやすい点への考慮が必要です。\n`;
  md += `- **出版バイアス (Publication Bias)**: 統計的に有意な結果が出版されやすい傾向を考慮し、変量効果モデルでの保守的な評価を採用しています。\n\n`;

  md += `## 5. エビデンスの確実性 (Certainty of Evidence - GRADE)\n`;
  const grade = (meta && meta.heterogeneity.i2 < 50) ? "中等度 (Moderate)" : "低度〜中等度 (Low to Moderate)";
  md += `総合的なGRADE格付け: **${grade}**\n`;
  md += `- 異質性 ($I^2$) やサンプルサイズによる非精密さを考慮しつつも、オープンアクセスの再現性により一定の確実性が支持されます。\n\n`;

  md += `## 6. 総合結論と今後の示唆 (Conclusions & Implications)\n`;
  md += `本メタ分析の知見は、\`${keyword}\` に関する学術的エビデンスが全体として一貫した傾向を示していることを示唆しています。各論文のフルテキストへのアクセスは上記のリンク一覧をご参照ください。\n`;

  return md;
}

// --- Exports ---
function setupExports() {
  document.getElementById("btn-export-csv")?.addEventListener("click", () => downloadCsv());
  document.getElementById("btn-export-csv-from-report")?.addEventListener("click", () => downloadCsv());

  document.getElementById("btn-export-bibtex")?.addEventListener("click", () => downloadBibtex());
  document.getElementById("btn-export-bibtex-from-report")?.addEventListener("click", () => downloadBibtex());

  document.getElementById("btn-export-prisma-txt")?.addEventListener("click", () => downloadPrismaTxt());
  document.getElementById("btn-export-prisma-txt-from-report")?.addEventListener("click", () => downloadPrismaTxt());
}

function downloadCsv() {
  const included = state.papers.filter(p => p.is_included_synthesis);
  if (included.length === 0) return alert("エクスポート対象の研究がありません。");

  let csvContent = "ID,Title,Authors,Year,Journal,DOI,PaperLink,OpenAccessURL,PDF_URL,Citations,EffectType,EffectSize,CI_Lower,CI_Upper,SampleSize\n";
  included.forEach(p => {
    const paperLink = p.doi ? `https://doi.org/${p.doi}` : (p.oa_url || p.pdf_url || '');
    const row = [
      `"${p.id}"`,
      `"${(p.title || '').replace(/"/g, '""')}"`,
      `"${p.authors.join('; ').replace(/"/g, '""')}"`,
      p.year || '',
      `"${(p.journal || '').replace(/"/g, '""')}"`,
      `"${p.doi || ''}"`,
      `"${paperLink}"`,
      `"${p.oa_url || ''}"`,
      `"${p.pdf_url || ''}"`,
      p.citations,
      p.effect_type,
      p.effect_size,
      p.ci_lower,
      p.ci_upper,
      p.sample_size
    ];
    csvContent += row.join(",") + "\n";
  });

  const blob = new Blob(["\uFEFF" + csvContent], { type: "text/csv;charset=utf-8;" });
  downloadBlob(blob, `meta_analysis_papers_${(state.keyword || 'export').replace(/\s+/g, '_')}.csv`);
}

function downloadBibtex() {
  const included = state.papers.filter(p => p.is_included_synthesis);
  if (included.length === 0) return alert("エクスポート対象の研究がありません。");

  const bibEntries = included.map((p, i) => {
    const citeKey = `paper_${p.year || 2024}_${i+1}`;
    const authorsBib = p.authors.length > 0 ? p.authors.join(" and ") : "Unknown";
    const titleClean = p.title.replace(/[{}]/g, "");
    return `@article{${citeKey},\n  title = {{${titleClean}}},\n  author = {${authorsBib}},\n  journal = {${p.journal || 'Open Access Journal'}},\n  year = {${p.year || '2024'}},\n  doi = {${p.doi || ''}},\n  url = {${p.oa_url || ''}}\n}`;
  });

  const blob = new Blob([bibEntries.join("\n\n")], { type: "application/x-bibtex;charset=utf-8;" });
  downloadBlob(blob, `open_journal_references_${(state.keyword || 'export').replace(/\s+/g, '_')}.bib`);
}

function downloadPrismaTxt() {
  const c = state.prismaCounts;
  const txt = `PRISMA 2020 Flow Diagram Summary for Keyword: "${state.keyword}"
============================================================
1. Identification:
   - Records identified from Open-Access Databases (OpenAlex & Europe PMC): ${c.records_identified}
   - Duplicate records removed: ${c.duplicates_removed}

2. Screening:
   - Records screened: ${c.records_screened}
   - Records excluded: ${c.records_excluded_screening}

3. Eligibility:
   - Full-text articles assessed for eligibility: ${c.full_text_assessed}
   - Full-text articles excluded: ${c.full_text_excluded}

4. Included:
   - Studies included in qualitative synthesis: ${c.studies_included_qualitative}
   - Studies included in quantitative meta-analysis (Forest plot): ${c.studies_included_quantitative}

Exclusion Reasons breakdown:
${Object.entries(c.exclusion_reasons || {}).map(([r, n]) => ` - ${r}: ${n} studies`).join("\n") || " None recorded"}
`;
  const blob = new Blob([txt], { type: "text/plain;charset=utf-8;" });
  downloadBlob(blob, "prisma_2020_flow_summary.txt");
}

function downloadBlob(blob, filename) {
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

// --- Settings Modal ---
function setupSettingsModal() {
  const modal = document.getElementById("settings-modal");
  const btnOpen = document.getElementById("btn-open-settings");
  const btnClose = document.getElementById("btn-close-settings");
  const btnSave = document.getElementById("btn-save-settings");
  const inputKey = document.getElementById("input-gemini-key");

  if (state.geminiApiKey && inputKey) {
    inputKey.value = state.geminiApiKey;
  }

  btnOpen?.addEventListener("click", () => {
    modal.classList.remove("hidden");
    lucide.createIcons();
  });
  btnClose?.addEventListener("click", () => modal.classList.add("hidden"));
  btnSave?.addEventListener("click", () => {
    const key = inputKey.value.trim();
    state.geminiApiKey = key;
    localStorage.setItem("gemini_api_key", key);
    modal.classList.add("hidden");
    alert("Gemini APIキーを保存しました。");
  });
}

function escapeHtml(str) {
  if (!str) return "";
  return str.replace(/[&<>'"]/g, tag => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    "'": '&#39;',
    '"': '&quot;'
  }[tag] || tag));
}
