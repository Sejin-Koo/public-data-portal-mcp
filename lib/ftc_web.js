// public-data-portal-mcp / lib/ftc_web.js
//
// 공정위 가맹사업거래 누리집(franchise.ftc.go.kr) '정보공개서 열람' 화면을 서버에서 읽는다.
//
// ★ 왜 필요한가(2026-12-19 확인): 오픈API의 정보공개서 공개본 목록(search.do?type=list)은
//   누리집에 공개된 정보공개서를 다 싣지 않는다. 연도별 전체 건수가 2023 28 · 2024 64 ·
//   2025 864 · 2026 0건이었고(코드 주석의 2025년 예전 실측은 2,728건), 메가엠지씨커피는
//   2025·2026 목록에 모두 없었다. 같은 날 누리집 열람 화면에는 (주)엠지씨글로벌
//   메가엠지씨커피 정보공개서(최종등록 2026.11.06, 공개)가 재무·가맹점 수·평균매출까지 있었다.
//   그래서 API에서 못 찾으면 이 경로로 누리집을 읽는다.
//
// 화면 구조(2026-12-19 실측):
//   목록  /mnu/00013/program/userRqst/list.do?column=brd|tNm|ceoNm|firRegNo|brno|crno&searchKeyword=…
//         행: 번호 | 상호 | 영업표지 | 대표자 | 등록번호 | 최초등록일 | 업종
//         상세 이동: onclick="fn_moveUrl('/mnu/00013/program/userRqst/view.do?encFirMstSn=', 'ENC')"
//   상세  /mnu/00013/program/userRqst/view.do?encFirMstSn=ENC
//         ENC는 세션(쿠키)마다 달라 목록을 받은 같은 쿠키로 열어야 한다(쿠키 없이 열면 빈 화면).
//         select#selFirHistory = 최근 3년 정보공개서 이력(등록일, '(공개)' 표시)
//         h4(일반 현황·가맹사업 현황·법 위반·가맹점사업자 부담·영업활동 조건) 아래 h6 + table.
//   정보공개서 전문 보기(noOpen)는 누리집에서도 막혀 있어 화면의 요약표가 공개 범위다.

import { parse } from "node-html-parser";

const BASE = "https://franchise.ftc.go.kr";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

const COLUMNS = { brand: "brd", corp: "tNm", ceo: "ceoNm", regNo: "firRegNo", bizNo: "brno", corpRegNo: "crno" };

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

class Jar {
  constructor() {
    this.c = new Map();
  }
  take(res) {
    const raw = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
    for (const line of raw) {
      const kv = line.split(";")[0];
      const i = kv.indexOf("=");
      if (i > 0) this.c.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
    }
  }
  header() {
    return [...this.c].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

async function get(path, jar, timeoutMs = 25000, retries = 2) {
  let last;
  for (let a = 0; a <= retries; a++) {
    if (a) await sleep(1200 * a);
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetch(BASE + path, {
        headers: {
          "User-Agent": UA,
          Accept: "text/html,application/xhtml+xml,*/*",
          "Accept-Language": "ko-KR,ko;q=0.9",
          ...(jar.c.size ? { Cookie: jar.header() } : {}),
          Referer: BASE + "/mnu/00013/page.do",
        },
        redirect: "follow",
        signal: ctl.signal,
      });
      jar.take(res);
      const text = await res.text();
      return { status: res.status, text };
    } catch (e) {
      last = e.name === "AbortError" ? new Error(`timeout after ${timeoutMs}ms`) : e;
    } finally {
      clearTimeout(t);
    }
  }
  throw new Error(`공정위 누리집 접속 실패: ${last?.message || last}`);
}

const clean = (s) =>
  String(s ?? "")
    .replace(/&middot;/g, "·")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export function parseList(html) {
  const root = parse(html);
  const rows = [];
  for (const tr of root.querySelectorAll("table tbody tr")) {
    const tds = tr.querySelectorAll("td");
    if (tds.length < 7) continue;
    const a = tr.querySelector("a[onclick]");
    const m = a && /encFirMstSn=',\s*'([^']+)'/.exec(a.getAttribute("onclick") || "");
    rows.push({
      상호: clean(tds[1].text),
      영업표지: clean(tds[2].text),
      대표자: clean(tds[3].text),
      등록번호: clean(tds[4].text),
      최초등록일: clean(tds[5].text),
      업종: clean(tds[6].text),
      _enc: m ? m[1] : null,
    });
  }
  const totalM = /총\s*<[^>]*>?\s*([\d,]+)\s*<?[^>]*>?\s*건/.exec(html) || /총\s*([\d,]+)\s*건/.exec(html);
  return { rows, total: totalM ? Number(totalM[1].replace(/,/g, "")) : null };
}

/** 누리집 열람 목록 검색. by: brand|corp|ceo|regNo|bizNo|corpRegNo */
export async function webSearchDisclosure({ keyword, by = "brand", limit = 30, jar = new Jar() } = {}) {
  const column = COLUMNS[by] || "brd";
  const kw = by === "bizNo" || by === "corpRegNo" ? String(keyword).replace(/[^0-9]/g, "") : String(keyword);
  const path =
    `/mnu/00013/program/userRqst/list.do?column=${column}&searchKeyword=${encodeURIComponent(kw)}` +
    `&pageUnit=${Math.min(Math.max(limit, 10), 300)}&pageIndex=1`;
  const { status, text } = await get(path, jar);
  if (status !== 200) return { ok: false, reason: `누리집 목록 HTTP ${status}`, jar };
  const { rows, total } = parseList(text);
  return { ok: true, by, keyword: kw, total: total ?? rows.length, rows, jar, listUrl: BASE + path };
}

function tableToLines(table) {
  const out = [];
  for (const tr of table.querySelectorAll("tr")) {
    const cells = tr
      .querySelectorAll("th,td")
      .filter((c) => !/display\s*:\s*none/i.test(c.getAttribute("style") || ""))
      .map((c) => clean(c.text))
      .filter((c) => c !== "");
    if (cells.length) out.push(cells.join(" | "));
  }
  return out;
}

// 닫히지 않은 <caption>(평균매출 표, 실측)을 닫아 준다 — 안 닫으면 파서가 </table>을 놓쳐
// 뒤의 h6·표가 모두 이 표 안으로 들어가 버린다.
function fixCaptions(html) {
  return html.replace(/<caption([^>]*)>([^<]*)(?=<(?:colgroup|thead|tbody|tr)\b)/gi, "<caption$1>$2</caption>");
}

export function parseView(html) {
  const root = parse(fixCaptions(html), { comment: false });
  const history = root
    .querySelectorAll("#selFirHistory option")
    .map((o) => clean(o.text))
    .filter((t) => t && !/^최근 3년/.test(t));
  const sections = [];
  let cur = null;
  // 본문 영역: h4(대분류) → h6(표 제목) → table 순으로 나온다. 문서 순서대로 훑는다.
  const nodes = root.querySelectorAll("h4, h6, table");
  let lastH6 = "";
  for (const n of nodes) {
    const tag = n.rawTagName.toLowerCase();
    if (tag === "h4") {
      const t = clean(n.text);
      if (!t) continue;
      cur = { 구분: t, 표: [] };
      sections.push(cur);
      lastH6 = "";
    } else if (tag === "h6") {
      lastH6 = clean(n.text);
    } else if (tag === "table" && cur) {
      // ★ 평균매출 표는 <caption>이 닫히지 않아(실측) 표 전체가 caption 안에 들어간다 — caption을
      //   지우면 표가 통째로 사라지므로 지우지 않고 tr의 th/td만 읽는다(캡션 글은 tr 밖이라 안 섞임).
      const lines = tableToLines(n);
      if (!lines.length) continue;
      cur.표.push({ 제목: lastH6 || "(제목 없음)", 행: lines });
    }
  }
  return { history, sections };
}

/**
 * 누리집 정보공개서 열람 상세. 목록을 받은 같은 세션으로 상세를 연다.
 * pick: 목록 행 번호(1부터) 또는 등록번호. 생략하면 검색어와 이름이 같은 행(없으면 첫 행 + 선택주의).
 */
// 이름 비교: 띄어쓰기·대소문자·(주)를 빼고, '비비큐(BBQ)'처럼 괄호가 있으면 앞·괄호 안·전체를 모두 이름으로 본다
export function pickRow(rows, keyword, by) {
  const n = (x) => String(x || "").replace(/\(주\)|㈜|주식회사/g, "").replace(/\s+/g, "").toLowerCase();
  const field = by === "corp" ? "상호" : by === "brand" ? "영업표지" : null;
  if (!field || rows.length < 2) return { row: rows[0], exact: rows.length === 1 || !field };
  const names = (v) => { const t = n(v); return [t, t.replace(/\(.*\)/g, ""), ...[...t.matchAll(/\(([^()]*)\)/g)].map((m) => m[1])].filter(Boolean); };
  const hit = rows.filter((r) => names(r[field]).includes(n(keyword)));
  return { row: hit[0] || rows[0], exact: hit.length === 1 };
}
export async function webGetDisclosure({ keyword, by = "brand", pick } = {}) {
  const jar = new Jar();
  const list = await webSearchDisclosure({ keyword, by, limit: 50, jar });
  if (!list.ok) return list;
  const rows = list.rows;
  if (!rows.length) {
    return {
      ok: true,
      found: false,
      검색: { by, keyword: list.keyword, url: list.listUrl },
      note: "공정위 누리집 정보공개서 열람에서도 0건입니다. 영업표지(brand)·상호(corp)·사업자등록번호(bizNo)로 바꿔 다시 찾고, 가맹본부 등록 여부는 search_franchise_headquarters로 확인하세요.",
    };
  }
  const auto = pickRow(rows, list.keyword || keyword, by);
  let row = auto.row;
  let 선택주의 = auto.exact ? undefined : `'${keyword}'에 걸린 ${rows.length}건 중 하나를 자동으로 골랐습니다. 상호·영업표지가 찾던 곳인지 확인하고, 아니면 후보의 등록번호를 pick에 넣어 다시 부르세요.`;
  if (pick != null && pick !== "") {
    const p = String(pick).trim();
    row = rows.find((r) => r.등록번호 === p) || (/^\d{1,3}$/.test(p) ? rows[Number(p) - 1] : undefined);
    if (!row) return { ok: false, reason: `pick '${p}'에 맞는 행이 없습니다. 후보의 등록번호나 순번을 넣으세요.`, 후보: rows.slice(0, 20).map(stripEnc) };
    선택주의 = undefined;
  }
  if (!row._enc) return { ok: false, reason: "누리집 목록에서 상세 이동 값을 찾지 못했습니다(화면 구조 변경 가능)", 후보: rows.map(stripEnc) };
  const { status, text } = await get(`/mnu/00013/program/userRqst/view.do?encFirMstSn=${encodeURIComponent(row._enc)}`, jar, 40000);
  if (status !== 200) return { ok: false, reason: `누리집 상세 HTTP ${status}` };
  const v = parseView(text);
  if (!v.sections.length) {
    return { ok: false, reason: "누리집 상세 화면에 본문 표가 없습니다(세션 만료나 화면 구조 변경 가능)", 선택: stripEnc(row) };
  }
  return {
    ok: true,
    found: true,
    출처: "공정거래위원회 가맹사업거래 누리집 '정보공개서 열람'(화면 요약표)",
    검색: { by, keyword: list.keyword, 결과수: list.total, url: list.listUrl },
    선택: stripEnc(row),
    선택주의,
    후보: rows.length > 1 ? rows.slice(0, 20).map(stripEnc) : undefined,
    정보공개서이력: v.history,
    본문: v.sections,
    note:
      "누리집 열람 화면의 요약표입니다(재무 3개년·임직원·가맹점/직영점 수·가맹점 변동·가맹점 평균매출·광고판촉비·법 위반·가맹점사업자 부담금·인테리어·계약기간). " +
      "정보공개서 전문(임원 명단·영업지역 조항 등)은 누리집에서도 공개 열람이 막혀 있습니다. 표의 금액 단위(천원 등)는 각 표 제목에 있습니다. " +
      "답변에는 이력의 최신 등록일과 표의 연도를 함께 밝히세요.",
  };
}

function stripEnc(r) {
  const { _enc, ...rest } = r;
  return rest;
}

export { Jar };
