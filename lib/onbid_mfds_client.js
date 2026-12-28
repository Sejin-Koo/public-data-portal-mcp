// public-data-portal-mcp / lib/onbid_mfds_client.js
//
// 한국자산관리공사 온비드(공매) 3종 + 식품의약품안전처 의약품·건강기능식품 4종 API 래퍼.
// 2026-08-23 추가. 오퍼레이션명·파라미터명은 전부 실제 호출로 확정한 값이다
// (data.go.kr 계열은 파라미터명을 틀려도 에러 없이 전체 데이터를 그대로 돌려주는
//  "조용한 실패"가 흔하므로, 이 파일의 파라미터명을 임의로 바꾸지 말 것).
//
// ── 확정된 오퍼레이션 (2026-08-23 실호출 검증) ──────────────────────────────
//  온비드 부동산 물건목록   B010003/OnbidRlstListSrvc2/getRlstCltrList2
//  온비드 부동산 물건상세   B010003/OnbidRlstDtlSrvc2/getRlstDtlInf2
//  온비드 물건상세 입찰정보 B010003/OnbidCltrBidDtlSrvc2/getCltrBidInf2
//  의약품개요(e약은요)      1471000/DrbEasyDrugInfoService/getDrbEasyDrugList
//  의약품 제품 허가정보     1471000/DrugPrdtPrmsnInfoService08/getDrugPrdtPrmsnDtlInq08
//  의약품 낱알식별          1471000/MdcinGrnIdntfcInfoService03/getMdcinGrnIdntfcInfoList03
//  건강기능식품정보         1471000/HtfsInfoService03/getHtfsItem01

import { SERVICE_KEY, qs, rawFetch, parseResponse } from "./pdp_client.js";
import { resolveBizNo } from "./bizno_resolver.js";

const ONBID_BASE = "https://apis.data.go.kr/B010003";
const MFDS_BASE = "https://apis.data.go.kr/1471000";

// 재산유형코드 전체. 물건목록 API는 prptDivCd가 필수이므로, 호출자가 지정하지 않으면
// 전체를 넣어 "재산유형 무관 검색"이 되게 한다.
export const PRPT_DIV_CODES = {
  "0002": "공유재산",
  "0003": "금융권담보재산",
  "0004": "불용품",
  "0005": "기타일반재산",
  "0006": "유입재산",
  "0007": "압류재산",
  "0008": "수탁재산",
  "0010": "국유재산",
  "0011": "공공개발재산",
  "0013": "파산재산",
};
export const ALL_PRPT_DIV = Object.keys(PRPT_DIV_CODES).join(",");

// ---------------------------------------------------------------------------
// 공통 호출·정규화
// ---------------------------------------------------------------------------

function asArray(v) {
  if (v === undefined || v === null) return [];
  return Array.isArray(v) ? v : [v];
}

/**
 * 공공데이터포털 응답에서 결과코드/메시지를 뽑는다.
 * 이 계열에서 관측된 형태는 셋이다:
 *   1) 정상/일반오류 : { header: { resultCode, resultMsg }, body: {...} }
 *   2) 필수파라미터   : { result: { resultCode: "11", resultMsg: "NO_MANDATORY..." } }
 *   3) 서비스 자체    : { OpenAPI_ServiceResponse: { cmmMsgHeader: { errMsg, returnReasonCode } } }
 * 표준 { response: { header, body } } 구조도 함께 지원한다.
 */
function readHeader(d) {
  if (!d || typeof d !== "object") return { code: undefined, msg: undefined };
  const svc = d.OpenAPI_ServiceResponse?.cmmMsgHeader;
  if (svc) {
    return {
      code: String(svc.returnReasonCode ?? "ERR"),
      msg: `${svc.errMsg ?? ""} ${svc.returnAuthMsg ?? ""}`.trim(),
    };
  }
  const h = d.header ?? d.result ?? d.response?.header;
  if (h) return { code: String(h.resultCode ?? ""), msg: String(h.resultMsg ?? "") };
  return { code: undefined, msg: undefined };
}

function readBody(d) {
  return d?.body ?? d?.response?.body ?? {};
}

/**
 * items를 항상 평평한 배열로 만든다.
 *   온비드      : body.items.item = [...]          (또는 단건이면 객체)
 *   e약은요/허가/낱알 : body.items = [...]
 *   건강기능식품 : body.items = [{ item: {...} }, ...]   ← 한 겹 더 감싸져 있음
 */
function readItems(d) {
  const body = readBody(d);
  let items = body.items;
  if (items && !Array.isArray(items) && typeof items === "object") {
    items = items.item !== undefined ? items.item : items;
  }
  return asArray(items).map((x) =>
    x && typeof x === "object" && x.item && Object.keys(x).length === 1 ? x.item : x
  );
}

// "03"(NODATA_ERROR)은 오류가 아니라 "조건에 맞는 데이터 없음"이다. 실패로 처리하면
// 호출자가 "조회 실패"로 오해하므로 totalCount 0 / items [] 로 정규화한다.
const NODATA_CODES = new Set(["03"]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// data.go.kr 게이트웨이는 간헐적으로 연결을 끊거나(ECONNRESET) WAF가 HTML 에러 페이지를
// 돌려준다. 실측에서 동일한 요청이 첫 호출만 실패하고 재시도하면 바로 성공하는 형태로
// 나타났으므로(2026-08-23 스모크테스트), 네트워크 실패·파싱 실패·5xx는 재시도한다.
// 재시도해도 안 되는 경우에만 ok:false로 정규화해서 돌려준다(예외를 던지지 않는다).
// 전체 시간 한도(deadline, 절대 시각 ms)를 주면 남은 시간 안에서만 기다리고 재시도한다.
// Vercel 함수 한도(60초)를 넘겨 응답 없이 끊기는 대신, 받은 만큼과 안내를 돌려주기 위함(2026-11-15).
export const DEADLINE_BUDGET_MS = Number(process.env.TOOL_DEADLINE_MS) || 48000;
// base로 원천을 가른다 — 온비드 조회에도 '식약처'와 제품명·성분 안내가 붙던 것(2026-12-28 search_onbid_realestate 점검)
export const timeLimitNote = (got, base) => {
  const onbid = base === ONBID_BASE;
  return `${onbid ? "온비드(한국자산관리공사) 공공데이터포털" : "식약처 공공데이터포털"}(원천 서버) 응답이 늦어 제한 시간(약 ${Math.round(DEADLINE_BUDGET_MS / 1000)}초) 안에 ` +
    (got ? `일부만 받았습니다(${got}). 아래 결과는 받은 범위까지이며 전체가 아닙니다. ` : "응답을 받지 못했습니다. ") +
    "원천 서버의 일시 지연일 수 있으니 같은 인자로 바로 되풀이하지 말고 잠시 뒤 다시 조회하거나, " +
    (onbid ? "조건(시군구·입찰기간·용도·금액)을 좁혀 다시 조회하세요." : "조건(제품명·업체명·성분)을 좁혀 다시 조회하세요.");
};

// deadline을 넘기지 않은 호출도 이 한도를 기본으로 쓴다 — 낱알식별·성분·건강기능식품·온비드 조회가 20초×3회를 기다리다
// 함수 한도(60초)에 끊겨 안내 없이 실패한 일(2026-12-15·12-21 search_pill_identification).
async function callOnce({ base, service, operation, params, timeoutMs = 20000, retries = 3, deadline = Date.now() + DEADLINE_BUDGET_MS }) {
  const url = `${base}/${service}/${operation}?serviceKey=${encodeURIComponent(SERVICE_KEY)}&${qs(params)}`;
  let status = 0;
  let text = "";
  let lastErr = null;
  let parsed = null;
  let timeLimited = false;
  for (let attempt = 1; attempt <= retries; attempt++) {
    const rem = deadline ? deadline - Date.now() : Infinity;
    if (rem < 2500) { timeLimited = true; lastErr = lastErr || "제한 시간 소진"; break; }
    try {
      ({ status, text } = await rawFetch(url, {}, Math.min(timeoutMs, rem - 500)));
      if (status >= 500) {
        lastErr = `HTTP ${status}`;
      } else {
        parsed = parseResponse(text);
        if (parsed.format !== "error") break;
        lastErr = "응답 파싱 실패";
      }
    } catch (e) {
      lastErr = e.message;
      parsed = null;
    }
    if (attempt < retries) {
      if (deadline && deadline - Date.now() < 600 * attempt + 3000) { timeLimited = true; break; }
      await sleep(600 * attempt);
    }
  }
  if (deadline && !parsed && deadline - Date.now() < 3000) timeLimited = true;
  if (!parsed || parsed.format === "error") {
    return {
      ok: false,
      httpStatus: status,
      resultCode: undefined,
      resultMsg: timeLimited ? timeLimitNote(0, base) : `조회 실패(${retries}회 재시도): ${lastErr}`,
      ...(timeLimited ? { timeLimited: true } : {}),
      raw: String(text).slice(0, 500),
      totalCount: 0,
      items: [],
      endpoint: `${base}/${service}/${operation}`,
    };
  }
  const d = parsed.data;
  const { code, msg } = readHeader(d);
  const body = readBody(d);
  const items = readItems(d);
  const nodata = NODATA_CODES.has(code);
  const ok = code === "00" || nodata;
  return {
    ok,
    httpStatus: status,
    resultCode: code,
    resultMsg: msg,
    noData: nodata,
    totalCount: nodata ? 0 : Number(body.totalCount ?? items.length) || 0,
    pageNo: Number(body.pageNo ?? params.pageNo ?? 1) || 1,
    numOfRows: Number(body.numOfRows ?? params.numOfRows ?? 0) || 0,
    items: nodata ? [] : items,
    endpoint: `${base}/${service}/${operation}`,
  };
}

// ── 서비스 판 번호가 바뀌었을 때 새 주소 찾기 ─────────────────────────────────
// 식약처는 항목을 추가할 때마다 서비스·오퍼레이션 이름 끝의 번호를 올리고 옛 주소를 90일 뒤 중지한다
// (공지 예: 2025-10-31 'NOTICE_4363'). 2026-12 실측: 허가정보 07판이 폐기돼 의약품 허가 도구 3개가
// NO_OPENAPI_SERVICE_ERROR(12)를 돌려줬다. 12가 오면 번호를 1~2 올린 주소를 찾아 쓰고, 찾은 주소를 기억한다.
const movedTo = new Map(); // "서비스/오퍼레이션" → { service, operation }
export function nextVersionCandidates(service, operation) {
  const ver = (n) => /^(.*?\D)(\d{1,2})$/.exec(n);
  const s = ver(service), o = ver(operation);
  if (!s || !o) return [];
  const up = (m, k) => m[1] + String(Math.max(1, Number(m[2]) + k)).padStart(m[2].length, "0");
  const out = [];
  for (const ks of [0, 1, 2]) {
    const sv = up(s, ks);
    // 오퍼레이션 번호는 서비스 번호와 따로 오른다(07판의 상세조회는 Inq06이었다)
    for (const ko of ks ? [ks, 0, 1, 2] : [1, -1, 2]) out.push(`${sv}/${up(o, ko)}`);
    out.push(`${sv}/${o[1]}${sv.slice(s[1].length)}`);
  }
  return [...new Set(out)].filter((x) => x !== `${service}/${operation}`).map((x) => { const [a, b] = x.split("/"); return { service: a, operation: b }; });
}
const isGone = (r) => !r.ok && String(r.resultCode) === "12";
async function callApi(opts) {
  const key = `${opts.service}/${opts.operation}`;
  const known = movedTo.get(key);
  const first = await callOnce({ ...opts, ...(known || {}) });
  if (!isGone(first)) return first;
  const cands = nextVersionCandidates(opts.service, opts.operation);
  if (!cands.length) return first;
  const deadline = opts.deadline || Date.now() + DEADLINE_BUDGET_MS;
  const probes = await Promise.all(cands.map((c) =>
    callOnce({ ...opts, ...c, retries: 1, timeoutMs: 12000, deadline }).then((r) => ({ c, r }))));
  const hit = probes.find(({ r }) => r.ok);
  if (hit) {
    movedTo.set(key, hit.c);
    console.log(`[moved] ${key} → ${hit.c.service}/${hit.c.operation}`);
    return hit.r;
  }
  return { ...first, resultMsg: `${first.resultMsg} — 제공기관이 서비스 주소를 바꿨거나 폐기했습니다. '검색 결과 없음'이 아니라 조회 실패입니다.` };
}

/** numOfRows 상한(온비드 100, 식약처 100)을 넘겨 여러 페이지를 모아온다. */
async function callPaged({ base, service, operation, params, want, perPage = 100, maxPages = 10, timeoutMs = 20000, deadline = Date.now() + DEADLINE_BUDGET_MS }) {
  const collected = [];
  let first = null;
  let pages = 0;
  const limit = Math.max(1, Math.min(maxPages, Math.ceil((want || perPage) / perPage)));
  const partial = () => ({
    ...first, items: collected, fetchedPages: pages, timeLimited: true,
    timeLimitNote: timeLimitNote(`전체 ${first.totalCount}건 중 ${collected.length}건, ${pages}쪽`, base),
  });
  for (let p = 1; p <= limit; p++) {
    if (deadline && first && deadline - Date.now() < 4000) return partial();
    const r = await callApi({
      base,
      service,
      operation,
      params: { ...params, pageNo: p, numOfRows: perPage },
      timeoutMs,
      deadline,
    });
    if (!first) first = r;
    if (!r.ok && r.timeLimited && collected.length) return partial();
    pages = p;
    if (!r.ok) return { ...r, items: collected, fetchedPages: pages };
    collected.push(...r.items);
    if (r.noData) break;
    if (collected.length >= (want || perPage)) break;
    if (collected.length >= r.totalCount) break;
  }
  return { ...first, items: collected.slice(0, want || collected.length), fetchedPages: pages };
}

// ---------------------------------------------------------------------------
// 온비드 (한국자산관리공사 공매)
// ---------------------------------------------------------------------------

// 온비드 소재지는 **법정동** 기준이라 "교문2동"·"수택3동" 같은 행정동명으로는 0건이 나온다.
// 사용자가 행정동을 넣었을 때 조용히 "없음"으로 끝나지 않도록, 끝의 숫자를 떼어 재시도하고
// 무엇을 바꿔 조회했는지 응답에 남긴다.
export function legalDongCandidates(emd) {
  if (!emd) return [];
  const raw = String(emd).trim();
  const out = [raw];
  const stripped = raw.replace(/(\D)\d+동$/, "$1동");
  if (stripped !== raw) out.push(stripped);
  return out;
}

// 온비드 시도 이름은 정식 이름의 앞부분만 맞는다(2026-12-27 실측: "경기"·"경기도" 됨, "충남"·"강원도"·"세종시"·"전라남도"·"광주광역시"는
// 오류 없이 0건). 짧은 이름·옛 이름을 지금 이름으로 바꾸고, 통합된 광주·전남은 시군구로 나눈다.
const ONBID_SIDO = {
  서울: ["서울특별시", "서울시"], 부산: ["부산광역시", "부산시"], 대구: ["대구광역시", "대구시"], 인천: ["인천광역시", "인천시"],
  대전: ["대전광역시", "대전시"], 울산: ["울산광역시", "울산시"], 세종: ["세종특별자치시", "세종시"], 경기: ["경기도"],
  강원: ["강원특별자치도", "강원도"], 충북: ["충청북도"], 충남: ["충청남도"], 전북: ["전북특별자치도", "전라북도"],
  경북: ["경상북도"], 경남: ["경상남도"], 제주: ["제주특별자치도", "제주도"],
  전남광주: ["전남광주통합특별시", "광주전남"], 광주: ["전남광주통합특별시", "광주광역시"], 전남: ["전남광주통합특별시", "전라남도"],
};
const GWANGJU_GU = ["동구", "서구", "남구", "북구", "광산구"];
export function onbidSido(input) {
  const s = String(input ?? "").trim().replace(/\s+/g, " ");
  if (!s) return {};
  const [head, ...rest] = s.split(" ");
  const key = Object.keys(ONBID_SIDO).find((k) => k === head) || Object.keys(ONBID_SIDO).find((k) => ONBID_SIDO[k].includes(head));
  if (!key) return { error: `sido='${input}'은(는) 알 수 없는 시도 이름이라 조회하지 않았습니다(0건이 아닙니다). 쓸 수 있는 이름: ${Object.keys(ONBID_SIDO).join(", ")} (정식 이름도 됩니다). 시군구는 sigungu에 넣으세요.` };
  return { name: ONBID_SIDO[key][0], side: ["광주", "전남"].includes(key) ? key : null, rest: rest.join(" ") };
}

// 목록 한 줄은 물건이 아니라 '입찰 회차'다(2026-12-27 실측: 세종 388줄 중 받은 300줄이 물건 54개, 한 물건이 12줄까지).
function onbidListInfo(items, totalCount) {
  const uniq = new Set(items.map((x) => x.cltrMngNo)).size;
  const cut = items.length < totalCount;
  return {
    목록단위: "한 줄 = 한 물건의 입찰 회차 하나. 같은 물건이 회차마다 되풀이되므로 totalCount를 물건 수로 쓰지 마세요.",
    받은줄: items.length,
    받은줄_물건수: uniq,
    잘림: cut,
    ...(cut ? { 잘림안내: `조건에 맞는 ${totalCount}줄 중 ${items.length}줄만 받았습니다. 물건 수(${uniq})도 받은 줄 기준이라 전체가 아닙니다. sigungu·bidStartFrom/To(한 회차 기간)·prptDivCd·금액으로 좁혀 다시 조회하세요.` } : {}),
  };
}

export async function searchOnbidRealEstate(opts = {}) {
  const region = onbidSido(opts.sido);
  if (region.error) return { ok: false, reason: region.error };
  const base = { ...opts, sido: region.name, sigungu: opts.sigungu || region.rest || undefined };
  const limit = opts.limit || 30;
  if (!region.side || base.sigungu) {
    const r = await searchOnbidOnce(base);
    return r.ok ? { ...onbidListInfo(r.items || [], r.totalCount), ...r } : r;
  }
  // 광주·전남은 '전남광주통합특별시' 하나로 실린다. 광주는 다섯 구를 따로 받아 합치고, 전남은 통합 전체에서 다섯 구를 뺀다.
  const gu = await Promise.all(GWANGJU_GU.map((g) => searchOnbidOnce({ ...base, sigungu: g, limit: region.side === "광주" ? limit : 10 })));
  const bad = gu.find((x) => !x.ok);
  if (bad) return bad;
  const guTotal = gu.reduce((a, x) => a + x.totalCount, 0);
  let items, totalCount, first;
  if (region.side === "광주") {
    first = gu.find((x) => x.totalCount) || gu[0];
    // 한 구가 목록을 다 차지하지 않게 구마다 한 줄씩 번갈아 담는다.
    items = [];
    for (let i = 0; items.length < limit && gu.some((x) => i < (x.items || []).length); i++)
      for (const x of gu) if (x.items?.[i] && items.length < limit) items.push(x.items[i]);
    totalCount = guTotal;
  } else {
    // 먼저 두 배만 받아 보고, 광주 물건이 많아 모자라면 더 받는다.
    for (const want of [Math.max(100, limit * 2), Math.min(1000, limit + guTotal)]) {
      first = await searchOnbidOnce({ ...base, limit: want, maxPages: 10 });
      if (!first.ok) return first;
      items = (first.items || []).filter((x) => !GWANGJU_GU.includes(x.lctnSggnm)).slice(0, limit);
      totalCount = first.totalCount - guTotal;
      if (items.length >= Math.min(limit, totalCount)) break;
    }
  }
  return {
    ...onbidListInfo(items, totalCount),
    ...first,
    totalCount,
    items,
    query: { ...first.query, lctnSggnm: region.side === "광주" ? GWANGJU_GU.join("·") : `${GWANGJU_GU.join("·")} 제외` },
    지역안내: `온비드는 광주·전남을 '전남광주통합특별시'로 합쳐 싣습니다. ${region.side}만 골랐습니다(통합 전체 중 광주 5개 구 ${guTotal}줄).`,
  };
}

async function searchOnbidOnce(opts = {}) {
  const {
    sido,
    sigungu,
    eupmyeondong,
    prptDivCd,
    pvctTrgtYn = "N",
    dspsMthodCd,
    bidDivCd,
    cptnMthodCd,
    usageLarge,
    usageMedium,
    usageSmall,
    minPrice,
    maxPrice,
    minAppraisal,
    maxAppraisal,
    minLandArea,
    maxLandArea,
    minBldArea,
    maxBldArea,
    minFailCount,
    maxFailCount,
    bidStartFrom,
    bidStartTo,
    updatedFrom,
    updatedTo,
    cltrName,
    orgName,
    shareOnly,
    limit = 30,
    maxPages = 5,
  } = opts;

  const baseParams = {
    resultType: "json",
    prptDivCd: prptDivCd && String(prptDivCd).trim() ? String(prptDivCd).trim() : ALL_PRPT_DIV,
    pvctTrgtYn,
    dspsMthodCd,
    bidDivCd,
    cptnMthodCd,
    cltrUsgLclsCtgrId: usageLarge,
    cltrUsgMclsCtgrId: usageMedium,
    cltrUsgSclsCtgrId: usageSmall,
    lctnSdnm: sido,
    lctnSggnm: sigungu,
    lowstBidPrcStart: minPrice,
    lowstBidPrcEnd: maxPrice,
    apslEvlAmtStart: minAppraisal,
    apslEvlAmtEnd: maxAppraisal,
    landSqmsStart: minLandArea,
    landSqmsEnd: maxLandArea,
    bldSqmsStart: minBldArea,
    bldSqmsEnd: maxBldArea,
    usbdNftStart: minFailCount,
    usbdNftEnd: maxFailCount,
    bidPrdYmdStart: bidStartFrom,
    bidPrdYmdEnd: bidStartTo,
    mdfcnYmdStart: updatedFrom,
    mdfcnYmdEnd: updatedTo,
    onbidCltrNm: cltrName,
    orgNm: orgName,
    alcYn: shareOnly,
  };

  const candidates = eupmyeondong ? legalDongCandidates(eupmyeondong) : [null];
  let last = null;
  const tried = [];
  const deadline = Date.now() + DEADLINE_BUDGET_MS; // 행정동→법정동 재시도까지 합쳐서
  for (const emd of candidates) {
    const r = await callPaged({
      base: ONBID_BASE,
      service: "OnbidRlstListSrvc2",
      operation: "getRlstCltrList2",
      params: { ...baseParams, lctnEmdNm: emd || undefined },
      want: limit,
      perPage: Math.min(100, Math.max(limit, 10)),
      maxPages,
      deadline,
    });
    tried.push({ lctnEmdNm: emd, totalCount: r.totalCount, resultCode: r.resultCode });
    last = r;
    if (r.ok && r.totalCount > 0) {
      return {
        ...r,
        query: { ...baseParams, lctnEmdNm: emd },
        dongResolution:
          emd && emd !== eupmyeondong
            ? `요청하신 '${eupmyeondong}'은(는) 행정동명입니다. 온비드 소재지는 법정동 기준이라 '${emd}'으로 조회했습니다. 결과에는 ${eupmyeondong} 외 같은 법정동 내 다른 행정동 물건도 포함될 수 있습니다.`
            : undefined,
        attempts: tried,
        note: "온비드는 법원경매(법원 경매정보)가 아니라 한국자산관리공사가 집행하는 공매(公賣)입니다. 또한 이 API는 현재 입찰중이거나 입찰예정인 물건만 제공하며, 이미 종료된 과거 물건은 조회되지 않습니다.",
      };
    }
  }
  return {
    ...last,
    query: baseParams,
    attempts: tried,
    note: "온비드는 법원경매가 아니라 한국자산관리공사 공매입니다. 입찰중·입찰예정 물건만 제공되며 종료된 물건은 조회되지 않습니다.",
  };
}

export async function getOnbidRealEstateDetail({ cltrMngNo, pbctCdtnNo } = {}) {
  return callApi({
    base: ONBID_BASE,
    service: "OnbidRlstDtlSrvc2",
    operation: "getRlstDtlInf2",
    params: { resultType: "json", pageNo: 1, numOfRows: 10, cltrMngNo, pbctCdtnNo },
    timeoutMs: 25000,
  });
}

export async function getOnbidBidInfo({ cltrMngNo, pbctCdtnNo } = {}) {
  return callApi({
    base: ONBID_BASE,
    service: "OnbidCltrBidDtlSrvc2",
    operation: "getCltrBidInf2",
    params: { resultType: "json", pageNo: 1, numOfRows: 10, cltrMngNo, pbctCdtnNo },
    timeoutMs: 25000,
  });
}

// ---------------------------------------------------------------------------
// 식품의약품안전처
// ---------------------------------------------------------------------------

/** 의약품개요정보(e약은요) — 일반인용 복약안내. 전체 약 중 일부 품목만 수록되어 있다. */
// ---------------------------------------------------------------------------
// 회사명 → 사업자등록번호 자동 해석 (식약처 공통)
// ---------------------------------------------------------------------------
//
// 식약처 계열은 업체명(entp_name/Entrps) 부분검색과 사업자등록번호(bizrno/Bizrno)
// 완전일치를 모두 지원한다. 부분검색은 그룹 접두어에서 계열사를 끌고 들어온다 —
// 실측(2026-08-26): entp_name="대웅" 567건 vs bizrno=1248601143(대웅제약) 244건.
//
// 그래서 companyName을 받으면 DART 인덱스로 사업자등록번호를 확보해 법인 단위로 좁힌다.
// 인덱스에 없는 회사(DART 미등록 비상장 제약사·수입사)는 해석이 불가능하므로 실패로
// 끝내지 않고 **업체명 부분검색으로 폴백**한다. 어느 경로를 탔는지는 resolution에 남긴다.
//
// bizrno를 직접 넣으면 companyName은 무시되고 기존과 100% 동일하게 동작한다.

async function resolveCompany({ companyName, bizrno, entpName }) {
  if (bizrno) {
    return { bizrno, entpName, resolution: { resolvedVia: "bizrno 직접 지정", bizNo: bizrno } };
  }
  if (!companyName) return { bizrno: undefined, entpName, resolution: null };

  const r = await resolveBizNo(companyName);
  if (r.ok) {
    return {
      bizrno: r.bizNo,
      entpName,
      resolution: {
        입력회사명: companyName,
        resolvedVia: r.resolvedVia,
        bizNo: r.bizNo,
        matchedCorpName: r.matchedCorpName,
        indexGeneratedAt: r.indexGeneratedAt,
        note:
          "회사명을 DART 인덱스로 사업자등록번호 10자리로 바꿔 법인 단위로 조회했습니다. " +
          "업체명 부분검색과 달리 계열사가 섞이지 않습니다.",
      },
    };
  }
  return {
    bizrno: undefined,
    entpName: entpName || companyName,
    resolution: {
      입력회사명: companyName,
      resolvedVia: "업체명 부분검색(폴백)",
      bizNo: null,
      indexGeneratedAt: r.indexGeneratedAt,
      해석실패사유: r.reason,
      note:
        "사업자등록번호 해석에 실패해 업체명 부분검색으로 조회했습니다. 이름이 비슷한 " +
        "계열사·동명 업체가 섞일 수 있으니 결과의 ENTP_NAME을 확인하세요. " +
        "해석 실패는 '그 회사가 없다'는 뜻이 아닙니다.",
    },
  };
}

export async function searchDrugEasyInfo({ itemName, entpName, itemSeq, limit = 10 } = {}) {
  const r = await callPaged({
    base: MFDS_BASE,
    service: "DrbEasyDrugInfoService",
    operation: "getDrbEasyDrugList",
    params: { type: "json", itemName, entpName, itemSeq },
    want: limit,
    perPage: Math.min(100, Math.max(limit, 10)),
    maxPages: 3,
  });
  return {
    ...r,
    note:
      "e약은요는 성분(주성분)으로 검색할 수 없고 제품명·업체명·품목기준코드로만 검색됩니다. " +
      "성분으로 찾으려면 search_drug_permission(주성분 검색)을 사용하세요. " +
      "또한 이 DB는 전체 허가 의약품의 일부만 수록합니다.",
  };
}

// 허가정보는 한 건에 효능효과·용법용량·주의사항 XML 원문(EE/UD/NB/PN_DOC_DATA)이 함께 들어와
// 응답이 매우 커진다. 기본은 제외하고, 필요할 때만 verbose로 받게 한다.
const PERMISSION_HEAVY_FIELDS = ["EE_DOC_DATA", "UD_DOC_DATA", "NB_DOC_DATA", "PN_DOC_DATA"];

/**
 * ★ 한글 성분명 표기 요동 대응 (2026-08-23 실측으로 발견한 오답 원인).
 *
 * 의약품 허가정보의 한글 주성분명은 외래어 표기가 데이터마다 갈린다. 실측 예:
 *   main_item_ingr=콘드로이친 →   3건
 *   main_item_ingr=콘드로이틴 → 178건   ← 의약품 쪽 표준 표기
 *   main_item_ingr=콘드로이   → 181건   ← 어간으로 자르면 둘 다 잡힘
 * 반대로 건강기능식품 제품명은 '콘드로이친'이 293건이고 '콘드로이틴'은 0건이다.
 * 즉 두 데이터셋의 한글 표기가 서로 반대라, 사용자가 말한 그대로 한 번만 조회하면
 * 규모를 수십 배 과소평가한다(실제로 "콘드로이친 함유 의약품 3건"으로 오답한 적 있음).
 *
 * 그래서 성분명이 5자 이상이면 끝 한 글자를 뗀 어간으로도 조회해, 어간 쪽이 더 많이
 * 잡히면 그 결과를 쓰고 무엇을 바꿔 조회했는지 ingredientResolution으로 알린다.
 * (4자 이하는 어간이 지나치게 짧아 과매칭 위험이 커서 적용하지 않는다.)
 */
export function ingredientStem(name) {
  const s = String(name || "").trim();
  if (s.length < 5) return null;
  if (!/[가-힣]$/.test(s)) return null; // 한글로 끝나는 경우에만
  return s.slice(0, -1);
}

async function permissionDetailPage({ params, limit, deadline }) {
  return callPaged({
    base: MFDS_BASE,
    service: "DrugPrdtPrmsnInfoService08",
    operation: "getDrugPrdtPrmsnDtlInq08",
    params: { type: "json", ...params },
    want: limit,
    perPage: Math.min(100, Math.max(limit, 10)),
    maxPages: 3,
    timeoutMs: 30000,
    deadline,
  });
}

export async function searchDrugPermission({
  itemName,
  entpName,
  companyName,
  bizrno,
  mainIngredient,
  itemSeq,
  ediCode,
  verbose = false,
  limit = 10,
} = {}) {
  // ★ bizrno는 이 오퍼레이션(getDrugPrdtPrmsnDtlInq08)의 공식 파라미터 목록에 없지만 실제로
  //   동작한다(실측 2026-08-26: item_name=우루사 단독 10건 → bizrno=1248601143 추가 시 9건,
  //   대웅바이오의 알파우루사연질캡슐이 빠짐). 미문서화 파라미터이므로 어느 날 필터가 통째로
  //   무시되고 건수가 원래대로 돌아오면 이 점을 먼저 의심할 것.
  const resolved = await resolveCompany({ companyName, bizrno, entpName });
  bizrno = resolved.bizrno;
  entpName = resolved.entpName;

  const base = {
    item_name: itemName,
    entp_name: entpName,
    bizrno,
    main_item_ingr: mainIngredient,
    item_seq: itemSeq,
    edi_code: ediCode,
  };
  // 전체 시간 한도 — 본 조회와 어간 재조회를 함께(병렬로) 돌려 시간을 아낀다(2026-11-15)
  const deadline = Date.now() + DEADLINE_BUDGET_MS;
  const stem = mainIngredient ? ingredientStem(mainIngredient) : null;
  const [r0, alt] = await Promise.all([
    permissionDetailPage({ params: base, limit, deadline }),
    stem ? permissionDetailPage({ params: { ...base, main_item_ingr: stem }, limit, deadline }) : null,
  ]);
  let r = r0;
  let resolution;
  if (!r.ok && alt && alt.ok) {
    r = alt;
    resolution = `'${mainIngredient}' 조회가 실패해(${r0.resultMsg}) 어간 '${stem}' 조회 결과를 반환합니다. 정확한 표기는 반환된 MAIN_ITEM_INGR을 확인하세요.`;
  }
  if (alt) {
    if (alt.ok && alt.totalCount > r.totalCount) {
      resolution =
        `'${mainIngredient}'로는 ${r.totalCount}건뿐이었는데 어간 '${stem}'으로 조회하니 ${alt.totalCount}건이 나와 ` +
        `그 결과를 반환합니다. 한글 성분명 표기가 데이터마다 갈리기 때문입니다` +
        `(예: 의약품은 '콘드로이틴', 건강기능식품은 '콘드로이친'). 정확한 표기는 반환된 MAIN_ITEM_INGR을 확인하세요.`;
      r = alt;
    }
  }

  const items = verbose
    ? r.items
    : r.items.map((it) => {
        const o = { ...it };
        for (const f of PERMISSION_HEAVY_FIELDS) delete o[f];
        return o;
      });
  return {
    ...r,
    items,
    resolution: resolved.resolution,
    ingredientResolution: resolution,
    ...(alt && !alt.ok && alt.timeLimited ? { ingredientRetryNote: `어간 '${stem}' 재조회는 원천 서버 지연으로 제한 시간 안에 끝나지 않아 반영하지 못했습니다. 건수가 적어 보이면 잠시 뒤 다시 조회하거나 search_drug_permission_list(영문 성분명)로 확인하세요.` } : {}),
    note:
      "MAIN_ITEM_INGR은 주성분, INGR_NAME은 첨가제입니다. main_item_ingr는 한글 성분명 부분일치로 동작하며 " +
      "표기 요동이 있으므로, 건수가 예상보다 적으면 영문 성분명으로 search_drug_permission_list를 함께 조회하세요. " +
      (verbose
        ? "효능효과(EE_DOC_DATA)·용법용량(UD_DOC_DATA)·주의사항(NB_DOC_DATA) XML 원문 포함."
        : "효능효과·용법용량·주의사항 XML 원문은 응답 크기 때문에 제외했습니다. 필요하면 verbose=true로 다시 호출하세요."),
  };
}

/**
 * 의약품 제품 허가 **목록** (getDrugPrdtPrmsnInq08).
 * 상세조회보다 가볍고, 상세에는 없는 **영문 주성분명 검색(item_ingr_name)** 과
 * 전문/일반 구분·업종 필터를 제공한다. 영문 성분명은 한글 표기 요동을 우회하는
 * 가장 확실한 경로다(실측: Chondroitin 181건 = 한글 '콘드로이' 181건).
 * ★ item_ingr_name은 대소문자를 구분한다 — 'Chondroitin'은 181건, 'chondroitin'은 0건.
 */
export async function searchDrugPermissionList({
  itemName,
  entpName,
  companyName,
  ingredientEnglish,
  otcType,
  induty,
  ediCode,
  stdCode,
  permitNo,
  bizrno,
  limit = 10,
} = {}) {
  const resolved = await resolveCompany({ companyName, bizrno, entpName });
  bizrno = resolved.bizrno;
  entpName = resolved.entpName;
  const r = await callPaged({
    base: MFDS_BASE,
    service: "DrugPrdtPrmsnInfoService08",
    operation: "getDrugPrdtPrmsnInq08",
    params: {
      type: "json",
      item_name: itemName,
      entp_name: entpName,
      item_ingr_name: ingredientEnglish,
      spclty_pblc: otcType,
      induty,
      edi_code: ediCode,
      prdlst_Stdr_code: stdCode,
      prduct_prmisn_no: permitNo,
      bizrno,
    },
    want: limit,
    perPage: Math.min(100, Math.max(limit, 10)),
    maxPages: 3,
    timeoutMs: 30000,
  });
  return {
    ...r,
    ...(resolved.resolution ? { resolution: resolved.resolution } : {}),
    note:
      "ITEM_INGR_NAME은 영문 주성분명(여러 성분은 '/'로 구분), ITEM_INGR_CNT는 성분 수, " +
      "PRDUCT_TYPE은 약효분류, CANCEL_NAME은 허가 상태(정상/취소)입니다. " +
      "ingredientEnglish는 대소문자를 구분하므로 첫 글자를 대문자로 넣으세요('Chondroitin'). " +
      "성분별 배합량이 필요하면 search_drug_ingredients를 사용하세요.",
  };
}

/**
 * 의약품 제품 **주성분 상세** (getDrugPrdtMcpnDtlInq08).
 * 한 제품의 성분이 성분마다 한 행으로 분리되어 나오므로, 배합량·단위까지 확인할 수 있다.
 * ★ 성분명으로는 검색되지 않는다 — 제품명·업체명·사업자등록번호로만 좁힌 뒤 성분을 읽는 구조다.
 *   파라미터 표기는 첫 글자만 대문자(Prduct·Entrps·Bizrno)여야 하고, 다른 표기는 무시된다.
 */
export async function searchDrugIngredients({
  productName,
  entpName,
  companyName,
  bizrno,
  entpPermitNo,
  limit = 20,
} = {}) {
  const resolved = await resolveCompany({ companyName, bizrno, entpName });
  bizrno = resolved.bizrno;
  entpName = resolved.entpName;
  const deadline = Date.now() + DEADLINE_BUDGET_MS;
  const ask = (name) => callPaged({
    base: MFDS_BASE,
    service: "DrugPrdtPrmsnInfoService08",
    operation: "getDrugPrdtMcpnDtlInq08",
    params: {
      type: "json",
      Prduct: name,
      Entrps: entpName,
      Bizrno: bizrno,
      Entrps_prmisn_no: entpPermitNo,
    },
    want: limit,
    perPage: Math.min(100, Math.max(limit, 10)),
    maxPages: 3,
    timeoutMs: 30000,
    deadline,
  });
  let r = await ask(productName);
  // ★ 08판은 제품명(Prduct)이 전체 이름과 정확히 같아야 나온다(2026-12-26 실측: '우루사'·'타이레놀' 0건, 전체 이름은 1건).
  //   일부 이름이면 허가 목록(부분일치)에서 전체 이름을 찾아 하나씩 다시 조회한다.
  let nameResolution;
  if (productName && r.ok && !r.totalCount) {
    const list = await callPaged({
      base: MFDS_BASE,
      service: "DrugPrdtPrmsnInfoService08",
      operation: "getDrugPrdtPrmsnInq08",
      params: { type: "json", item_name: productName, entp_name: entpName, bizrno },
      want: 100,
      perPage: 100,
      maxPages: 1,
      timeoutMs: 20000,
      deadline,
    });
    const names = [...new Set((list.items || []).map((x) => x.ITEM_NAME).filter(Boolean))];
    const use = names.slice(0, 10);
    if (use.length) {
      const got = [];
      for (let i = 0; i < use.length; i += 5) got.push(...(await Promise.all(use.slice(i, i + 5).map(ask))));
      const items = got.flatMap((g) => g.items || []);
      const failed = use.filter((_, i) => !got[i].ok);
      if (items.length) r = { ...got.find((g) => g.items?.length), totalCount: got.reduce((n, g) => n + (g.totalCount || 0), 0), items: items.slice(0, Math.max(limit, use.length)) };
      nameResolution =
        `이 조회는 제품 전체 이름만 받으므로 '${productName}'이(가) 든 허가 제품 ${list.totalCount}개 중 ${use.length}개를 전체 이름으로 다시 조회했습니다: ${use.join(", ")}` +
        (list.totalCount > use.length ? " — 나머지 제품은 조회하지 않았으니 업체명을 넣어 좁히세요." : "") +
        (failed.length ? ` (조회 실패: ${failed.join(", ")})` : "");
    }
  }
  return {
    ...r,
    ...(nameResolution ? { productNameResolution: nameResolution } : {}),
    ...(resolved.resolution ? { resolution: resolved.resolution } : {}),
    note:
      "한 제품의 성분이 성분마다 한 행으로 나옵니다 — MTRAL_NM(성분명 한글)·QNT(분량)·" +
      "INGD_UNIT_CD(단위)·MTRAL_CODE(성분코드)·MAIN_INGR_ENG(제품 전체 영문 성분명)을 함께 보세요. " +
      "성분명으로는 검색할 수 없으므로, 특정 성분이 든 제품을 찾으려면 " +
      "search_drug_permission(한글) 또는 search_drug_permission_list(영문)로 제품을 먼저 찾은 뒤 " +
      "그 제품명으로 이 도구를 호출하세요.",
  };
}

/**
 * 의약품 낱알식별.
 *
 * ★ 겉모양으로는 검색할 수 없다 — 이건 표기를 잘못 쓴 것이 아니라 **애초에 제공되지 않는
 *   기능**이다. 2026-08-23 공공데이터포털 공식 Swagger 명세로 확정한 요청 파라미터는
 *   serviceKey / pageNo / numOfRows / type / item_name / entp_name / item_seq /
 *   img_regist_ts / edi_code / bizrno 뿐이고, 각인(PRINT_FRONT)·모양(DRUG_SHAPE)·
 *   색상(COLOR_CLASS1)은 **응답 필드로만 존재**한다. 표기 변형을 더 시도하지 말 것.
 *
 * ★ 반대로 chart(성상)·form_code_name(제형)은 공식 명세에 없는데 실제로는 필터로 동작한다
 *   (실측: chart=흰색 9,766건 / form_code_name=나정 3,766건). 미문서화 파라미터이므로
 *   예고 없이 막힐 수 있다 — 결과가 갑자기 전체 건수로 돌아오면 이 둘부터 의심할 것.
 */
export async function searchPillIdentification({
  itemName,
  entpName,
  companyName,
  itemSeq,
  ediCode,
  bizrno,
  imgRegistTs,
  chart,
  formCodeName,
  limit = 10,
} = {}) {
  const resolved = await resolveCompany({ companyName, bizrno, entpName });
  bizrno = resolved.bizrno;
  entpName = resolved.entpName;
  const r = await callPaged({
    base: MFDS_BASE,
    service: "MdcinGrnIdntfcInfoService03",
    operation: "getMdcinGrnIdntfcInfoList03",
    params: {
      type: "json",
      item_name: itemName,
      entp_name: entpName,
      item_seq: itemSeq,
      edi_code: ediCode,
      bizrno,
      img_regist_ts: imgRegistTs,
      chart,
      form_code_name: formCodeName,
    },
    want: limit,
    perPage: Math.min(100, Math.max(limit, 10)),
    maxPages: 3,
  });
  return {
    ...r,
    ...(resolved.resolution ? { resolution: resolved.resolution } : {}),
    note:
      "공식 검색 조건은 제품명·업체명·품목기준코드·보험코드·사업자등록번호·이미지생성일이고, " +
      "성상(chart)·제형(formCodeName)은 미문서화 파라미터이나 동작이 확인되었습니다. " +
      "각인(PRINT_FRONT)·모양(DRUG_SHAPE)·색상(COLOR_CLASS1)은 공식 명세상 요청 파라미터로 존재하지 않아 " +
      "겉모양 역추적은 불가능합니다 — 제품명 후보를 먼저 좁힌 뒤 반환된 ITEM_IMAGE·PRINT_FRONT·" +
      "DRUG_SHAPE 값을 대조하세요.",
  };
}

/**
 * 건강기능식품 품목정보.
 *
 * ★ 이 서비스는 오퍼레이션이 둘이고, **파라미터 표기 규칙이 서로 반대인 칸이 있다**
 *   (2026-08-23 실호출로 전수 확인). 응답 필드명(PRDUCT·ENTRPS)을 그대로 파라미터로 쓰면
 *   에러 없이 전체 건수가 돌아오므로 아래 표대로만 쓸 것.
 *
 *   | 조건 | getHtfsItem01(상세) | getHtfsList01(목록) |
 *   |---|---|---|
 *   | 제품명   | `Prduct`      | `Prduct`      |
 *   | 업체명   | (동작 안 함)   | `Entrps`      |
 *   | 신고번호 | `STTEMNT_NO`  | `Sttemnt_no`  |
 *
 *   따라서 **업체명으로 좁히려면 목록조회를 거쳐야 한다.** 목록조회는 4개 필드
 *   (ENTRPS·PRDUCT·STTEMNT_NO·REGIST_DT)만 주므로, 기능성·성상·섭취방법이 필요하면
 *   신고번호로 상세조회를 한 건씩 다시 불러 병합한다.
 */
const HTFS_DETAIL_CAP = 20; // Vercel maxDuration(60초) 안에서 안전한 상세 병합 상한

async function fetchHealthFoodDetail(statementNo, deadline) {
  const r = await callApi({
    base: MFDS_BASE,
    service: "HtfsInfoService03",
    operation: "getHtfsItem01",
    params: { type: "json", pageNo: 1, numOfRows: 1, STTEMNT_NO: statementNo },
    retries: 2,
    deadline,
  });
  return r.ok && r.items.length ? r.items[0] : null;
}

export async function searchHealthFood({
  productName,
  entpName,
  companyName,
  statementNo,
  limit = 10,
  detail = true,
} = {}) {
  // ★ 명칭 통일(2026-08-26). 업체명 부분검색 파라미터는 형제 도구들과 같은 `entpName`이다.
  //
  // `companyName`도 계속 받는다. 다만 건강기능식품 원 API(getHtfsList01)에는 사업자등록번호
  // 파라미터가 아예 없어서, 의약품 3개 도구처럼 법인 단위로 정확히 좁히는 것이 **불가능**하다.
  // 그래서 같은 의도("이 회사로 좁혀줘")로 받되 할 수 있는 최선인 업체명 부분검색으로
  // 처리하고, 그 사실을 resolution에 명시한다 — 같은 파라미터가 도구마다 조용히 다르게
  // 동작하는 상황을 만들지 않기 위해서다.
  const company = entpName || companyName;
  const resolution = company
    ? {
        입력회사명: company,
        resolvedVia: "업체명 부분검색(사업자등록번호 미지원)",
        bizNo: null,
        note:
          "건강기능식품 원 API에는 사업자등록번호 파라미터가 없어 법인 단위 정확검색이 " +
          "불가능합니다. 의약품 3개 도구(search_pill_identification 등)의 companyName과 달리 " +
          "여기서는 업체명 부분검색으로만 좁혀지므로 계열사·동명 업체가 섞일 수 있습니다 — " +
          "결과의 ENTRPS를 확인하세요.",
      }
    : null;

  // 업체명이 없으면 상세조회 한 번으로 끝난다(전 필드가 바로 온다).
  if (!company) {
    const r = await callPaged({
      base: MFDS_BASE,
      service: "HtfsInfoService03",
      operation: "getHtfsItem01",
      params: { type: "json", Prduct: productName, STTEMNT_NO: statementNo },
      want: limit,
      perPage: Math.min(100, Math.max(limit, 10)),
      maxPages: 3,
    });
    return {
      ...r,
      searchedVia: "getHtfsItem01",
      ...(resolution ? { resolution } : {}),
      note:
        "제품명(Prduct)·신고번호(STTEMNT_NO)로 상세조회했습니다. MAIN_FNCTN이 기능성 내용, " +
        "SUNGSANG이 성상, INTAKE_HINT1이 섭취 시 주의사항, BASE_STANDARD가 기준규격입니다.",
    };
  }

  // 업체명이 있으면 목록조회로 좁힌 뒤, 필요하면 신고번호로 상세를 병합한다. 목록·상세가 시간 한도 하나를 나눠 쓴다.
  const deadline = Date.now() + DEADLINE_BUDGET_MS;
  const list = await callPaged({
    base: MFDS_BASE,
    service: "HtfsInfoService03",
    operation: "getHtfsList01",
    params: { type: "json", Entrps: company, Prduct: productName, Sttemnt_no: statementNo },
    want: limit,
    perPage: Math.min(100, Math.max(limit, 10)),
    maxPages: 3,
    deadline,
  });
  if (!list.ok || !list.items.length || detail === false) {
    return {
      ...list,
      searchedVia: "getHtfsList01",
      ...(resolution ? { resolution } : {}),
      note:
        "업체명 검색이 가능한 목록조회로 조회했습니다. 목록조회는 업체명·제품명·신고번호·" +
        "등록일 4개 필드만 제공하므로, 기능성·성상·섭취방법이 필요하면 detail=true로 다시 " +
        "호출하거나 반환된 STTEMNT_NO로 이 도구를 statementNo 인자와 함께 호출하세요.",
    };
  }

  const targets = list.items.slice(0, Math.min(limit, HTFS_DETAIL_CAP));
  const merged = [];
  let failed = 0;
  // 상세는 건당 1회 호출이라 5건씩 나눠 병렬 처리한다(전체 직렬이면 상한 시간을 넘긴다).
  for (let i = 0; i < targets.length; i += 5) {
    const chunk = targets.slice(i, i + 5);
    const details = await Promise.all(
      chunk.map((it) => fetchHealthFoodDetail(it.STTEMNT_NO, deadline).catch(() => null))
    );
    details.forEach((d, idx) => {
      if (d) merged.push({ ...chunk[idx], ...d });
      else {
        failed += 1;
        merged.push(chunk[idx]);
      }
    });
  }
  const truncated = list.items.length > targets.length;
  return {
    ...list,
    items: merged,
    searchedVia: "getHtfsList01 + getHtfsItem01",
    ...(resolution ? { resolution } : {}),
    detailMerged: merged.length - failed,
    detailFailed: failed,
    note:
      `업체명 검색은 목록조회(getHtfsList01)에서만 동작하므로 목록으로 좁힌 뒤 신고번호로 상세를 병합했습니다. ` +
      (truncated
        ? `상세 병합은 ${HTFS_DETAIL_CAP}건까지만 수행합니다(조건에 맞는 건수는 totalCount 참조). `
        : "") +
      (failed ? `${failed}건은 상세 조회에 실패해 목록 필드만 담겨 있습니다. ` : "") +
      "MAIN_FNCTN이 기능성 내용, SUNGSANG이 성상, INTAKE_HINT1이 섭취 시 주의사항, BASE_STANDARD가 기준규격입니다.",
  };
}
