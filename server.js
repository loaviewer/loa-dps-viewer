// server.js
// 로아 API 프록시 서버
// - 클라이언트(사이트)는 이 서버에만 요청을 보내고,
// - 이 서버가 대신 로스트아크 공식 API에 키를 붙여서 호출한 뒤 결과를 돌려줌
// - API 키는 절대 이 파일에 직접 쓰지 않고, 클라우드타입 "환경변수"에만 저장함
//
// 2026-12-23 패치 반영:
// - 경매장 API 삭제 → 보석은 거래소 CategoryCode 210000 사용
// - 보석 이름: 겁화/작열 → 광휘의 보석(1~10), 성휘의 보석(11~12)
// - 성장 재료 카테고리: 50010(슬롯) + 51100(무기 진화) + 230000(아크 그리드)

const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
const app = express();

const API_KEYS = (process.env.LOSTARK_API_KEYS || "")
  .split(",")
  .map((key) => key.trim())
  .filter(Boolean);

const LOSTARK_BASE_URL = "https://developer-lostark.game.onstove.com";

let keyIndex = 0;
function getNextApiKey() {
  if (API_KEYS.length === 0) return null;
  const key = API_KEYS[keyIndex % API_KEYS.length];
  keyIndex++;
  return key;
}

const ALLOWED_ORIGINS = [
  "https://loaviewer.github.io",
  "http://127.0.0.1:5500",
  "http://localhost:5500",
];

app.use(cors({ origin: ALLOWED_ORIGINS }));

app.get("/", (req, res) => {
  res.send("LOA proxy server is running");
});

async function callLostArkNews(path, res) {
  const key = getNextApiKey();
  if (!key) {
    return res.status(500).json({ error: "서버에 API 키가 설정되지 않았습니다." });
  }
  try {
    const response = await fetch(`${LOSTARK_BASE_URL}${path}`, {
      headers: {
        accept: "application/json",
        authorization: `bearer ${key}`,
      },
    });
    const text = await response.text();
    let data;
    try { data = JSON.parse(text); }
    catch {
      return res.status(502).json({
        error: "공식 API 응답이 JSON이 아닙니다.",
        status: response.status,
        body: text.slice(0, 200),
      });
    }
    return res.status(response.status).json(data);
  } catch (err) {
    console.error("news proxy error:", path, err.message);
    return res.status(502).json({ error: "뉴스 API 프록시 중 오류", detail: err.message });
  }
}

app.get("/news/events", async (req, res) => {
  return callLostArkNews("/news/events", res);
});

app.get("/news/notices", async (req, res) => {
  const type = req.query.type ? `?type=${encodeURIComponent(req.query.type)}` : "";
  return callLostArkNews(`/news/notices${type}`, res);
});


// 카테고리 코드 확인용 디버그 라우트
app.get("/debug/categories", async (req, res) => {
  const key = getNextApiKey();
  if (!key) {
    return res.status(500).json({ error: "서버에 API 키가 설정되지 않았습니다." });
  }
  try {
    const response = await fetch(`${LOSTARK_BASE_URL}/markets/options`, {
      headers: {
        accept: "application/json",
        authorization: `bearer ${key}`,
      },
    });
    const data = await response.json();
    res.status(response.status).json(data);
  } catch (err) {
    res.status(502).json({ error: "카테고리 조회 실패: " + err.message });
  }
});

// ===== 공통 함수 =====
async function callLostArk(apiPath, res) {
  const currentKey = getNextApiKey();
  if (!currentKey) {
    return res.status(500).json({ error: "서버에 API 키가 설정되지 않았습니다." });
  }
  try {
    const response = await fetch(`${LOSTARK_BASE_URL}${apiPath}`, {
      headers: {
        accept: "application/json",
        authorization: `bearer ${currentKey}`,
      },
    });
    const text = await response.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      console.error(`로스트아크 API 응답이 JSON 아님: ${apiPath} / HTTP ${response.status} / ${text.slice(0, 80)}`);
      return res.status(502).json({ error: "로스트아크 API 호출 중 오류가 발생했습니다." });
    }
    res.status(response.status).json(data);
  } catch (err) {
    console.error(`로스트아크 API 호출 실패: ${apiPath}`, err.message);
    res.status(502).json({ error: "로스트아크 API 호출 중 오류가 발생했습니다." });
  }
}

// 거래소 페이지네이션 전체 순회
async function fetchMarketPages(categoryCode, apiKey) {
  const baseBody = {
    Sort: "CURRENT_MIN_PRICE",
    CategoryCode: categoryCode,
    ItemTier: null,
    ItemGrade: "",
    ItemName: "",
    SortCondition: "ASC",
  };

  const firstRes = await fetch(`${LOSTARK_BASE_URL}/markets/items`, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      authorization: `bearer ${apiKey}`,
    },
    body: JSON.stringify({ ...baseBody, PageNo: 1 }),
  });

  const firstData = await firstRes.json();
  if (!firstRes.ok) return [];

  const allItems = Array.isArray(firstData.Items) ? [...firstData.Items] : [];
  const totalPages = Math.ceil((firstData.TotalCount || 0) / (firstData.PageSize || 10));

  if (totalPages > 1) {
    const pagePromises = [];
    for (let page = 2; page <= totalPages; page++) {
      const pageApiKey = getNextApiKey() || apiKey;
      pagePromises.push(
        fetch(`${LOSTARK_BASE_URL}/markets/items`, {
          method: "POST",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
            authorization: `bearer ${pageApiKey}`,
          },
          body: JSON.stringify({ ...baseBody, PageNo: page }),
        }).then(async (res) => (res.ok ? (await res.json()).Items || [] : []))
      );
    }
    const pageResults = await Promise.all(pagePromises);
    pageResults.forEach((items) => allItems.push(...items));
  }

  return allItems;
}

// ===== 캐릭터 통합 조회 =====
const CHARACTER_CACHE_TTL = 60 * 1000;
const characterCache = new Map();
const CHARACTER_CACHE_MAX = 100;

app.get("/character/:name/all", async (req, res) => {
  const rawName = req.params.name;
  const cacheKey = rawName.trim().toLowerCase();
  const now = Date.now();

  const cached = characterCache.get(cacheKey);
  if (cached && now - cached.timestamp < CHARACTER_CACHE_TTL) {
    return res.json({ ...cached.data, Cached: true });
  }

  const currentKey = getNextApiKey();
  if (!currentKey) {
    return res.status(500).json({ error: "서버에 API 키가 설정되지 않았습니다." });
  }

  try {
    const encoded = encodeURIComponent(rawName);
    const response = await fetch(`${LOSTARK_BASE_URL}/armories/characters/${encoded}`, {
      headers: {
        accept: "application/json",
        authorization: `bearer ${currentKey}`,
      },
    });
    const data = await response.json();

    if (response.ok) {
      characterCache.delete(cacheKey);
      while (characterCache.size >= CHARACTER_CACHE_MAX) {
        characterCache.delete(characterCache.keys().next().value);
      }
      characterCache.set(cacheKey, { data, timestamp: now });
    }
    res.status(response.status).json({ ...data, Cached: false });
  } catch (err) {
    console.error("캐릭터 통합 조회 실패:", err.message);
    res.status(502).json({ error: "캐릭터 정보를 불러오는 중 오류가 발생했습니다." });
  }
});

setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of characterCache.entries()) {
    if (now - entry.timestamp > CHARACTER_CACHE_TTL * 5) {
      characterCache.delete(key);
    }
  }
}, 10 * 60 * 1000);

// ===== 원정대(같은 계정 캐릭터 목록) 조회 =====
const SIBLINGS_CACHE_TTL = 60 * 1000;
const siblingsCache = new Map();
const SIBLINGS_CACHE_MAX = 100;

app.get("/character/:name/siblings", async (req, res) => {
  const rawName = req.params.name;
  const cacheKey = rawName.trim().toLowerCase();
  const now = Date.now();

  const cached = siblingsCache.get(cacheKey);
  if (cached && now - cached.timestamp < SIBLINGS_CACHE_TTL) {
    return res.json({ ...cached.data, Cached: true });
  }

  const currentKey = getNextApiKey();
  if (!currentKey) {
    return res.status(500).json({ error: "서버에 API 키가 설정되지 않았습니다." });
  }

  try {
    const encoded = encodeURIComponent(rawName);
    const response = await fetch(`${LOSTARK_BASE_URL}/characters/${encoded}/siblings`, {
      headers: {
        accept: "application/json",
        authorization: `bearer ${currentKey}`,
      },
    });
    const data = await response.json();

    if (response.ok) {
      const payload = { Siblings: data };
      siblingsCache.delete(cacheKey);
      while (siblingsCache.size >= SIBLINGS_CACHE_MAX) {
        siblingsCache.delete(siblingsCache.keys().next().value);
      }
      siblingsCache.set(cacheKey, { data: payload, timestamp: now });
      return res.status(response.status).json({ ...payload, Cached: false });
    }
    res.status(response.status).json({ error: "원정대 정보를 불러오지 못했습니다.", detail: data });
  } catch (err) {
    console.error("원정대 조회 실패:", err.message);
    res.status(502).json({ error: "원정대 정보를 불러오는 중 오류가 발생했습니다." });
  }
});

setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of siblingsCache.entries()) {
    if (now - entry.timestamp > SIBLINGS_CACHE_TTL * 5) {
      siblingsCache.delete(key);
    }
  }
}, 10 * 60 * 1000);

// 하위 호환
app.get("/character/:name", (req, res) =>
  callLostArk(`/armories/characters/${encodeURIComponent(req.params.name)}/profiles`, res)
);
app.get("/character/:name/arkpassive", (req, res) =>
  callLostArk(`/armories/characters/${encodeURIComponent(req.params.name)}/arkpassive`, res)
);
// API 11.0.0에서 캘린더 API 삭제
app.get("/gamecontents/calendar", (req, res) =>
  res.status(410).json({ error: "캘린더 API가 삭제되었습니다." })
);
app.get("/news/events", (req, res) => callLostArk("/news/events", res));
app.get("/news/notices", (req, res) => callLostArk("/news/notices", res));

// =================================================================
// ===== 시세/경매 캐시 매니저 (상태 제어 추가) =====
// =================================================================
const IDLE_LIMIT_MS = 10000;

const CACHE = {
  enhance:           { data: null, updatedAt: null, lastSuccessAt: null, lastAttemptAt: null, apiStatus: "OFFLINE", intervalMs: 15000, lastRequestedAt: 0, isFetching: false, refreshPromise: null },
  engravings:        { data: null, updatedAt: null, lastSuccessAt: null, lastAttemptAt: null, apiStatus: "OFFLINE", intervalMs: 10000, lastRequestedAt: 0, isFetching: false, refreshPromise: null },
  auctionEngravings: { data: null, updatedAt: null, lastSuccessAt: null, lastAttemptAt: null, apiStatus: "OFFLINE", intervalMs: 10000, lastRequestedAt: 0, isFetching: false, refreshPromise: null },
  gems:              { data: null, updatedAt: null, lastSuccessAt: null, lastAttemptAt: null, apiStatus: "OFFLINE", intervalMs: 8000,  lastRequestedAt: 0, isFetching: false, refreshPromise: null },
  life:              { data: null, updatedAt: null, lastSuccessAt: null, lastAttemptAt: null, apiStatus: "OFFLINE", intervalMs: 25000, lastRequestedAt: 0, isFetching: false, refreshPromise: null },
  battleItems:       { data: null, updatedAt: null, lastSuccessAt: null, lastAttemptAt: null, apiStatus: "OFFLINE", intervalMs: 15000, lastRequestedAt: 0, isFetching: false, refreshPromise: null },
  esther:            { data: null, updatedAt: null, lastSuccessAt: null, lastAttemptAt: null, apiStatus: "OFFLINE", intervalMs: 20000, lastRequestedAt: 0, isFetching: false, refreshPromise: null },
};

// 2부 성장 재료 카테고리
// 50010: 슬롯 성장 재료 / 51100: 무기 진화 재료 / 230000: 아크 그리드 재료
async function refreshEnhanceCache() {
  const key = getNextApiKey();
  if (!key) { CACHE.enhance.apiStatus = "OFFLINE"; return; }
  try {
    const [slotItems, weaponItems, arcItems] = await Promise.all([
      fetchMarketPages(50010, key),
      fetchMarketPages(51100, getNextApiKey() || key),
      fetchMarketPages(230000, getNextApiKey() || key),
    ]);
    const items = [...slotItems, ...weaponItems, ...arcItems];
    if (items.length > 0) {
      CACHE.enhance.data = { TotalCount: items.length, Items: items };
      CACHE.enhance.updatedAt = Date.now();
      CACHE.enhance.lastSuccessAt = Date.now();
      CACHE.enhance.apiStatus = "ONLINE";
    } else {
      CACHE.enhance.apiStatus = "OFFLINE";
    }
  } catch (err) {
    console.error("[cache] enhance 갱신 실패:", err.message);
    CACHE.enhance.apiStatus = "OFFLINE";
  }
}

async function refreshEngravingsCache() {
  const key = getNextApiKey();
  if (!key) { CACHE.engravings.apiStatus = "OFFLINE"; return; }
  try {
    const items = await fetchMarketPages(40000, key);
    if (items.length > 0) {
      CACHE.engravings.data = { TotalCount: items.length, Items: items };
      CACHE.engravings.updatedAt = Date.now();
      CACHE.engravings.lastSuccessAt = Date.now();
      CACHE.engravings.apiStatus = "ONLINE";

      const sampleRelic = items.find((it) => it.Grade === "유물");
      if (sampleRelic) {
        console.log("[debug] 유물 각인서 샘플 아이템:", {
          Id: sampleRelic.Id,
          Name: sampleRelic.Name,
          Grade: sampleRelic.Grade,
        });
      }
    } else {
      CACHE.engravings.apiStatus = "OFFLINE";
    }
  } catch (err) {
    console.error("[cache] engravings 갱신 실패:", err.message);
    CACHE.engravings.apiStatus = "OFFLINE";
  }
}

async function refreshLifeCache() {
  const key = getNextApiKey();
  if (!key) { CACHE.life.apiStatus = "OFFLINE"; return; }
  try {
    const items = await fetchMarketPages(90000, key);
    if (items.length > 0) {
      CACHE.life.data = { TotalCount: items.length, Items: items };
      CACHE.life.updatedAt = Date.now();
      CACHE.life.lastSuccessAt = Date.now();
      CACHE.life.apiStatus = "ONLINE";
    } else {
      CACHE.life.apiStatus = "OFFLINE";
    }
  } catch (err) {
    console.error("[cache] life 갱신 실패:", err.message);
    CACHE.life.apiStatus = "OFFLINE";
  }
}

// =================================================================
// ===== 배틀 아이템(전투 용품) =====
// 카테고리: 전투 용품(60000) 하위 4개 - 회복형/공격형/기능성/버프형
// =================================================================
const BATTLE_ITEM_SUBCATS = {
  60200: "heal",
  60300: "attack",
  60400: "utility",
  60500: "buff",
};

async function refreshBattleItemsCache() {
  const key = getNextApiKey();
  if (!key) { CACHE.battleItems.apiStatus = "OFFLINE"; return; }
  try {
    const codes = Object.keys(BATTLE_ITEM_SUBCATS).map(Number);
    const results = await Promise.all(
      codes.map((code) =>
        fetchMarketPages(code, getNextApiKey() || key).then((items) =>
          items.map((it) => ({ ...it, SubCat: BATTLE_ITEM_SUBCATS[code] }))
        )
      )
    );
    const items = results.flat();
    if (items.length > 0) {
      CACHE.battleItems.data = { TotalCount: items.length, Items: items };
      CACHE.battleItems.updatedAt = Date.now();
      CACHE.battleItems.lastSuccessAt = Date.now();
      CACHE.battleItems.apiStatus = "ONLINE";
    } else {
      CACHE.battleItems.apiStatus = "OFFLINE";
    }
  } catch (err) {
    console.error("[cache] battleItems 갱신 실패:", err.message);
    CACHE.battleItems.apiStatus = "OFFLINE";
  }
}

// =================================================================
// ===== 에스더의 기운 =====
// =================================================================
const ESTHER_CANDIDATE_CATEGORIES = [51100, 51000, 50000, 230000, 90800, 170000];

async function trySearchEsther(key, categoryCode) {
  const response = await fetch(`${LOSTARK_BASE_URL}/markets/items`, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      authorization: `bearer ${key}`,
    },
    body: JSON.stringify({
      Sort: "CURRENT_MIN_PRICE",
      CategoryCode: categoryCode,
      ItemName: "에스더의 기운",
      PageNo: 1,
      SortCondition: "ASC",
    }),
  });

  if (!response.ok) return [];
  const data = await response.json();
  return data.Items || [];
}

async function refreshEstherCache() {
  const key = getNextApiKey();
  if (!key) { CACHE.esther.apiStatus = "OFFLINE"; return; }
  try {
    let items = [];

    for (const categoryCode of ESTHER_CANDIDATE_CATEGORIES) {
      items = await trySearchEsther(getNextApiKey() || key, categoryCode);
      if (items.length > 0) {
        console.log(`[esther] CategoryCode=${categoryCode} 에서 발견됨:`, items[0].Name);
        break;
      }
    }

    if (items.length > 0) {
      CACHE.esther.data = { TotalCount: items.length, Items: items };
      CACHE.esther.updatedAt = Date.now();
      CACHE.esther.lastSuccessAt = Date.now();
      CACHE.esther.apiStatus = "ONLINE";
    } else {
      console.log("[esther] 모든 후보 카테고리에서 못 찾음");
      CACHE.esther.apiStatus = "OFFLINE";
    }
  } catch (err) {
    console.error("[cache] esther 갱신 실패:", err.message);
    CACHE.esther.apiStatus = "OFFLINE";
  }
}

// =================================================================
// ===== 보석 자체 히스토리 (30분마다 기록 → 전일 평균으로 변동 계산) =====
// 2026-12-23: 경매장 삭제 → 거래소(CategoryCode 210000) 최저가 기록
// 보석: 광휘의 보석 1~10, 성휘의 보석 11~12
// =================================================================
const GEM_NAMES = [];
for (let lv = 1; lv <= 10; lv++) {
  GEM_NAMES.push(`${lv}레벨 광휘의 보석`);
}
for (let lv = 11; lv <= 12; lv++) {
  GEM_NAMES.push(`${lv}레벨 성휘의 보석`);
}

const GEM_HISTORY = new Map();
const GEM_HISTORY_MAX_DAYS = 30;
const GEM_SAMPLE_INTERVAL_MS = 30 * 60 * 1000; // 30분

const GEM_HISTORY_DIR = process.env.DATA_DIR || __dirname;
const GEM_HISTORY_FILE = path.join(GEM_HISTORY_DIR, "gem_history.json");

const UPSTASH_URL = (process.env.UPSTASH_REDIS_REST_URL || "").replace(/\/+$/, "");
const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || "";
const USE_REDIS = Boolean(UPSTASH_URL && UPSTASH_TOKEN);
const GEM_HISTORY_REDIS_KEY = "loaviewer:gem_history";

async function redisCommand(args) {
  const res = await fetch(UPSTASH_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${UPSTASH_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify(args),
  });
  const data = await res.json();
  if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);
  return data.result;
}

// 같은 날짜면 필드 병합, 날짜 기준으로 정렬 (짧은 기록이 긴 기록을 덮어쓰지 않도록)
function mergeHistoryLists(a = [], b = []) {
  const byDate = new Map();
  for (const e of [...a, ...b]) {
    if (!e || !e.date) continue;
    if (!byDate.has(e.date)) {
      byDate.set(e.date, { ...e });
      continue;
    }
    const prev = byDate.get(e.date);
    const sum = (prev.sum || 0) + (e.sum || 0);
    const n = (prev.n || 0) + (e.n || 0);
    const minCandidates = [prev.min, e.min].filter((v) => v > 0);
    const maxCandidates = [prev.max, e.max].filter((v) => v > 0);
    byDate.set(e.date, {
      date: e.date,
      sum,
      n,
      avgPrice: n > 0 ? Math.round(sum / n) : prev.avgPrice || e.avgPrice || 0,
      min: minCandidates.length ? Math.min(...minCandidates) : 0,
      max: maxCandidates.length ? Math.max(...maxCandidates) : 0,
      tradeCount: Math.max(prev.tradeCount || 0, e.tradeCount || 0),
    });
  }
  return [...byDate.values()].sort((x, y) => String(x.date).localeCompare(String(y.date)));
}

function applyLoadedHistory(obj) {
  let totalDays = 0;
  Object.keys(obj).forEach((gemName) => {
    const incoming = obj[gemName] || [];
    const existing = GEM_HISTORY.get(gemName) || [];
    const merged = mergeHistoryLists(existing, incoming);
    GEM_HISTORY.set(gemName, merged);
    totalDays += merged.length;
  });
  console.log(
    "[gem-history] 기존 히스토리 불러옴:",
    Object.keys(obj).length,
    "개 보석 / 총",
    totalDays,
    "일 /",
    USE_REDIS ? "Upstash Redis" : GEM_HISTORY_FILE
  );
  // 광휘 7~10 일수 로그 (마이그레이션 확인용)
  for (const lv of [7, 8, 9, 10]) {
    const name = `${lv}레벨 광휘의 보석`;
    const days = (GEM_HISTORY.get(name) || []).length;
    console.log(`[gem-history]   ${name}: ${days}일`);
  }
}

async function loadGemHistory() {
  try {
    if (USE_REDIS) {
      const raw = await redisCommand(["GET", GEM_HISTORY_REDIS_KEY]);
      if (raw) applyLoadedHistory(typeof raw === "string" ? JSON.parse(raw) : raw);
      else console.log("[gem-history] Redis에 기존 히스토리 없음 (새로 시작)");
    } else if (fs.existsSync(GEM_HISTORY_FILE)) {
      applyLoadedHistory(JSON.parse(fs.readFileSync(GEM_HISTORY_FILE, "utf-8")));
    } else {
      console.log("[gem-history] 기존 히스토리 파일 없음 (새로 시작):", GEM_HISTORY_FILE);
    }
  } catch (err) {
    console.error("[gem-history] 불러오기 실패 (무시하고 새로 시작함):", err.message);
  }
}

async function saveGemHistory() {
  try {
    // 저장 전에 Redis/파일의 최신본과 한 번 더 병합 → 짧은 메모리가 긴 히스토리를 지우지 않음
    if (USE_REDIS) {
      try {
        const raw = await redisCommand(["GET", GEM_HISTORY_REDIS_KEY]);
        if (raw) {
          const remote = typeof raw === "string" ? JSON.parse(raw) : raw;
          Object.keys(remote || {}).forEach((gemName) => {
            const merged = mergeHistoryLists(GEM_HISTORY.get(gemName) || [], remote[gemName] || []);
            GEM_HISTORY.set(gemName, merged);
          });
        }
      } catch (e) {
        console.error("[gem-history] 저장 전 원격 병합 실패(계속 진행):", e.message);
      }
    }

    const obj = {};
    GEM_HISTORY.forEach((history, gemName) => {
      obj[gemName] = history;
    });
    const json = JSON.stringify(obj);

    if (USE_REDIS) {
      await redisCommand(["SET", GEM_HISTORY_REDIS_KEY, json]);
    } else {
      fs.mkdirSync(GEM_HISTORY_DIR, { recursive: true });
      const tmp = GEM_HISTORY_FILE + ".tmp";
      fs.writeFileSync(tmp, json, "utf-8");
      fs.renameSync(tmp, GEM_HISTORY_FILE);
    }
  } catch (err) {
    console.error("[gem-history] 저장 실패:", err.message);
  }
}

const gemHistoryReady = loadGemHistory();

function getKstDateString(date = new Date()) {
  const kst = new Date(date.getTime() + 9 * 60 * 60 * 1000);
  return kst.toISOString().slice(0, 10);
}

function recordGemSample(gemName, price, listingCount) {
  if (!(price > 0)) return;
  const today = getKstDateString();

  let history = GEM_HISTORY.get(gemName);
  if (!history) {
    history = [];
    GEM_HISTORY.set(gemName, history);
  }

  let last = history[history.length - 1];
  if (!last || last.date !== today) {
    last = { date: today, avgPrice: 0, tradeCount: 0, sum: 0, n: 0 };
    history.push(last);
    while (history.length > GEM_HISTORY_MAX_DAYS) history.shift();
  }

  if (last.n === undefined) {
    last.sum = last.avgPrice || 0;
    last.n = last.avgPrice ? 1 : 0;
  }

  last.sum += price;
  last.n += 1;
  last.avgPrice = Math.round(last.sum / last.n);
  last.min = last.min > 0 ? Math.min(last.min, price) : price;
  last.max = last.max > 0 ? Math.max(last.max, price) : price;
  last.tradeCount = listingCount;
}

function getGemTodayRange(gemName, currentPrice) {
  const history = GEM_HISTORY.get(gemName);
  const today = getKstDateString();
  const entry = history && history.find((e) => e.date === today);
  const lo = entry && entry.min > 0 ? Math.min(entry.min, currentPrice || entry.min) : currentPrice;
  const hi = entry && entry.max > 0 ? Math.max(entry.max, currentPrice || entry.max) : currentPrice;
  return { min: lo || 0, max: hi || 0 };
}

function getGemYesterdayAvg(gemName) {
  const history = GEM_HISTORY.get(gemName);
  if (!history) return 0;
  const yesterday = getKstDateString(new Date(Date.now() - 24 * 60 * 60 * 1000));
  const entry = history.find((e) => e.date === yesterday);
  if (!entry) return 0;
  return entry.n ? Math.round(entry.sum / entry.n) : entry.avgPrice || 0;
}

// 2026-12-23: 거래소 보석(CategoryCode 210000)으로 시세 수집
async function refreshGemsCache() {
  const key = getNextApiKey();
  if (!key) {
    CACHE.gems.apiStatus = "OFFLINE";
    return;
  }

  try {
    const raw = await fetchMarketPages(210000, key);

    // 광휘/성휘만 필터 + 히스토리용 필드 보강
    const items = (raw || [])
      .filter((it) => {
        const name = it.Name || "";
        return name.includes("광휘의 보석") || name.includes("성휘의 보석");
      })
      .map((it) => {
        const name = it.Name || "";
        const min = Number(it.CurrentMinPrice) || 0;
        const yday = getGemYesterdayAvg(name);
        const range = getGemTodayRange(name, min);

        // 히스토리 스냅샷 (매 갱신마다 기록하지 않고, 30분 간격은 아래 타이머가 담당)
        // 여기서는 응답에 어제 평균/오늘 범위를 주입만 함
        return {
          ...it,
          // 프론트가 기대하는 필드명 유지
          CurrentMinPrice: min,
          RecentPrice: Number(it.RecentPrice) || min,
          YDayAvgPrice: yday || Number(it.YDayAvgPrice) || 0,
          DayMinPrice: range.min,
          DayMaxPrice: range.max,
        };
      })
      .sort((a, b) => {
        const la = parseInt(String(a.Name || "").match(/(\d+)레벨/)?.[1] || "0", 10);
        const lb = parseInt(String(b.Name || "").match(/(\d+)레벨/)?.[1] || "0", 10);
        return lb - la;
      });

    if (items.length > 0) {
      CACHE.gems.data = { TotalCount: items.length, Items: items };
      CACHE.gems.updatedAt = Date.now();
      CACHE.gems.lastSuccessAt = Date.now();
      CACHE.gems.apiStatus = "ONLINE";
      console.log(`[gems] 캐시 갱신 완료: ${items.length}개`);
    } else {
      console.log("[gems] 거래소에서 광휘/성휘 보석을 찾지 못함");
      CACHE.gems.apiStatus = "OFFLINE";
    }
  } catch (err) {
    console.error("[cache] gems 갱신 실패:", err.message);
    CACHE.gems.apiStatus = "OFFLINE";
  }
}

// 30분마다 보석 최저가 스냅샷 기록 + 저장
async function sampleGemPrices() {
  try {
    await gemHistoryReady;
    // 최신 캐시가 있으면 그걸 쓰고, 없으면 한 번 갱신
    if (!CACHE.gems.data || CACHE.gems.apiStatus !== "ONLINE") {
      await startRefresh("gems");
    }
    const items = CACHE.gems.data?.Items || [];
    for (const it of items) {
      const name = it.Name || "";
      const price = Number(it.CurrentMinPrice) || 0;
      if (GEM_NAMES.includes(name) && price > 0) {
        recordGemSample(name, price, it.TradeCount || 0);
      }
    }
    await saveGemHistory();
    console.log("[gem-history] 30분 스냅샷 저장 완료:", items.length, "개");
  } catch (err) {
    console.error("[gem-history] 스냅샷 실패:", err.message);
  }
}

// 서버 기동 후 히스토리 로드가 끝나면 첫 샘플 + 30분 주기
gemHistoryReady.then(() => {
  sampleGemPrices();
  setInterval(sampleGemPrices, GEM_SAMPLE_INTERVAL_MS);
});

async function refreshAuctionEngravingsCache() {
  const key = getNextApiKey();
  if (!key) { CACHE.auctionEngravings.apiStatus = "OFFLINE"; return; }
  try {
    const baseBody = {
      Sort: "CURRENT_MIN_PRICE",
      CategoryCode: 40000,
      CharacterClass: null,
      ItemTier: null,
      ItemGrade: "유물",
      ItemName: "",
      SortCondition: "ASC",
    };

    const firstResponse = await fetch(`${LOSTARK_BASE_URL}/markets/items`, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        authorization: `bearer ${key}`,
      },
      body: JSON.stringify({ ...baseBody, PageNo: 1 }),
    });
    const firstData = await firstResponse.json();
    if (!firstResponse.ok) {
      CACHE.auctionEngravings.apiStatus = "OFFLINE";
      return;
    }

    const allItems = Array.isArray(firstData.Items) ? [...firstData.Items] : [];
    const totalPages = Math.ceil((firstData.TotalCount || 0) / (firstData.PageSize || 10));

    if (totalPages > 1) {
      const pagePromises = [];
      for (let page = 2; page <= totalPages; page++) {
        const pageKey = getNextApiKey() || key;
        pagePromises.push(
          fetch(`${LOSTARK_BASE_URL}/markets/items`, {
            method: "POST",
            headers: {
              accept: "application/json",
              "content-type": "application/json",
              authorization: `bearer ${pageKey}`,
            },
            body: JSON.stringify({ ...baseBody, PageNo: page }),
          }).then(async (res) => (res.ok ? (await res.json()).Items || [] : []))
        );
      }
      const pageResults = await Promise.all(pagePromises);
      pageResults.forEach((items) => allItems.push(...items));
    }

    if (allItems.length > 0) {
      CACHE.auctionEngravings.data = {
        PageNo: 1,
        PageSize: allItems.length,
        TotalCount: allItems.length,
        Items: allItems,
      };
      CACHE.auctionEngravings.updatedAt = Date.now();
      CACHE.auctionEngravings.lastSuccessAt = Date.now();
      CACHE.auctionEngravings.apiStatus = "ONLINE";
    } else {
      CACHE.auctionEngravings.apiStatus = "OFFLINE";
    }
  } catch (err) {
    console.error("[cache] auctionEngravings 갱신 실패:", err.message);
    CACHE.auctionEngravings.apiStatus = "OFFLINE";
  }
}

const REFRESHERS = {
  enhance: refreshEnhanceCache,
  engravings: refreshEngravingsCache,
  auctionEngravings: refreshAuctionEngravingsCache,
  gems: refreshGemsCache,
  life: refreshLifeCache,
  battleItems: refreshBattleItemsCache,
  esther: refreshEstherCache,
};

function startRefresh(name) {
  const entry = CACHE[name];
  if (entry.refreshPromise) return entry.refreshPromise;
  entry.isFetching = true;
  entry.lastAttemptAt = Date.now();
  entry.refreshPromise = Promise.resolve()
    .then(() => REFRESHERS[name]())
    .catch((err) => console.error(`[cache] ${name} 갱신 실패:`, err.message))
    .finally(() => {
      entry.isFetching = false;
      entry.refreshPromise = null;
    });
  return entry.refreshPromise;
}

async function warmUpCaches() {
  console.log("[cache] 서버 시작 - 캐시 워밍업 시작");
  for (const name of Object.keys(REFRESHERS)) {
    try {
      await startRefresh(name);
      console.log(`[cache] ${name} 워밍업 완료`);
    } catch (err) {
      console.error(`[cache] ${name} 워밍업 실패:`, err.message);
    }
  }
  console.log("[cache] 캐시 워밍업 전체 완료");
}
warmUpCaches();

Object.keys(CACHE).forEach((name) => {
  setInterval(() => {
    const entry = CACHE[name];
    const now = Date.now();

    if (entry.isFetching) return;

    const someoneIsHere = now - entry.lastRequestedAt < IDLE_LIMIT_MS;
    if (!someoneIsHere) return;

    const dueForRefresh = !entry.lastAttemptAt || now - entry.lastAttemptAt >= entry.intervalMs;
    if (!dueForRefresh) return;

    startRefresh(name);
  }, 1000);
});

const STALE_WAIT_MS = 30 * 1000;
const WAIT_TIMEOUT_MS = 3000;

async function sendCache(name, res) {
  try {
    const entry = CACHE[name];
    const now = Date.now();
    entry.lastRequestedAt = now;

    const age = entry.updatedAt ? now - entry.updatedAt : Infinity;
    const canRetry = !entry.lastAttemptAt || now - entry.lastAttemptAt >= entry.intervalMs;

    let pending = entry.refreshPromise;
    if (!pending && age > STALE_WAIT_MS && canRetry) pending = startRefresh(name);

    if (pending && (entry.apiStatus === "ONLINE" || !entry.data)) {
      await Promise.race([pending, new Promise((r) => setTimeout(r, WAIT_TIMEOUT_MS))]);
    }

    const responseData = entry.data || { TotalCount: 0, Items: [] };
    res.json({
      ready: true,
      apiStatus: entry.apiStatus,
      lastSuccessAt: entry.lastSuccessAt,
      UpdatedAt: entry.updatedAt,
      ...responseData,
    });
  } catch (err) {
    console.error("sendCache 오류:", err.message);
    if (!res.headersSent) res.status(500).json({ error: "시세 조회 중 오류가 발생했습니다." });
  }
}

app.get("/markets/enhance", (req, res) => sendCache("enhance", res));
app.get("/markets/engravings", (req, res) => sendCache("engravings", res));
app.get("/markets/gems", (req, res) => sendCache("gems", res));
app.get("/markets/life", (req, res) => sendCache("life", res));
app.get("/markets/battleitems", (req, res) => sendCache("battleItems", res));
app.get("/markets/esther", (req, res) => sendCache("esther", res));
app.get("/auctions/items", (req, res) => sendCache("auctionEngravings", res));

// =================================================================
// ===== 아이템 상세 히스토리 (최근 10일 시세/거래량) =====
// =================================================================
const ITEM_STATS_CACHE = new Map();
const ITEM_STATS_TTL = 5 * 60 * 1000;

app.get("/markets/item/:itemId/stats", async (req, res) => {
  const { itemId } = req.params;
  const cached = ITEM_STATS_CACHE.get(itemId);
  const now = Date.now();

  if (cached && now - cached.timestamp < ITEM_STATS_TTL) {
    return res.json({ ...cached.data, cached: true });
  }

  const key = getNextApiKey();
  if (!key) {
    return res.status(500).json({ error: "서버에 API 키가 설정되지 않았습니다." });
  }

  try {
    const response = await fetch(`${LOSTARK_BASE_URL}/markets/items/${itemId}`, {
      headers: {
        accept: "application/json",
        authorization: `bearer ${key}`,
      },
    });

    if (!response.ok) {
      return res.status(response.status).json({ error: "아이템 히스토리를 불러오지 못했습니다." });
    }

    const data = await response.json();
    const itemDataArray = Array.isArray(data) ? data : [data];

    function sumTradeCount(entry) {
      return (entry?.Stats || []).reduce((sum, s) => sum + (Number(s.TradeCount) || 0), 0);
    }

    const itemData =
      itemDataArray.reduce((best, cur) => {
        if (!best) return cur;
        return sumTradeCount(cur) > sumTradeCount(best) ? cur : best;
      }, null) || itemDataArray[0];

    const rawStats = itemData?.Stats || [];

    if (rawStats.length > 0) {
      console.log(`[debug] itemId=${itemId} (${itemData?.Name}) 원본 Stats 전체(최대10일):`, rawStats.slice(0, 10));
    } else {
      console.log(`[debug] itemId=${itemId} 응답에 Stats 필드가 비어있음. 원본 응답:`, itemData);
    }

    const pick = (obj, keys) => {
      for (const k of keys) {
        if (obj[k] !== undefined && obj[k] !== null && obj[k] !== "") return obj[k];
      }
      return null;
    };

    const stats = rawStats
      .slice(0, 10)
      .reverse()
      .map((s) => ({
        date: pick(s, ["Date", "date"]),
        avgPrice: Number(pick(s, ["AvgPrice", "avgPrice"])) || 0,
        tradeCount: Number(pick(s, ["TradeCount", "tradeCount"])) || 0,
      }));

    const allZero = stats.length > 0 && stats.every((s) => s.avgPrice === 0 && s.tradeCount === 0);

    const payload = {
      name: itemData?.Name || null,
      bundleCount: itemData?.BundleCount || 1,
      stats,
      allZero,
    };

    ITEM_STATS_CACHE.set(itemId, { data: payload, timestamp: now });
    res.json({ ...payload, cached: false });
  } catch (err) {
    console.error("아이템 히스토리 조회 실패:", err.message);
    res.status(502).json({ error: "아이템 히스토리 조회 중 오류가 발생했습니다." });
  }
});

// =================================================================
// ===== 보석 자체 히스토리 조회 =====
// 예: GET /markets/gems/stats?level=10&type=광휘
// =================================================================
app.get("/markets/gems/stats", (req, res) => {
  const { level, type } = req.query;

  if (!level || !type) {
    return res.status(400).json({
      error: "level, type 쿼리 파라미터가 필요합니다. 예: ?level=10&type=광휘",
    });
  }
  if (!["광휘", "성휘"].includes(type)) {
    return res.status(400).json({ error: "type은 '광휘' 또는 '성휘'만 가능합니다." });
  }

  const gemName = `${level}레벨 ${type}의 보석`;
  if (!GEM_NAMES.includes(gemName)) {
    return res.status(404).json({ error: "지원하지 않는 보석입니다." });
  }

  const stats = GEM_HISTORY.get(gemName) || [];

  res.json({
    name: gemName,
    stats,
    note: "공식 API는 과거 시세를 제공하지 않아, 이 서버가 관측한 스냅샷을 누적한 데이터입니다. 서버가 켜져 있던 기간만큼만 쌓입니다.",
  });
});

// 오래된 아이템 히스토리 캐시 정리
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of ITEM_STATS_CACHE.entries()) {
    if (now - entry.timestamp > ITEM_STATS_TTL * 3) {
      ITEM_STATS_CACHE.delete(key);
    }
  }
}, 15 * 60 * 1000);

// 서버 시작
const PORT = process.env.PORT || 8080;
require("./skillcode-route")(app);
app.listen(PORT, () => {
  console.log(`프록시 서버 실행 중 (포트: ${PORT})`);
});
