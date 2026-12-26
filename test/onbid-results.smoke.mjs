// 온비드 입찰결과: 다른 유형으로 분류된 회차 합치기, 원천 낙찰 결손 알림(2026-12-27)
// 실행: DATA_GO_KR_KEY=x node test/onbid-results.smoke.mjs
const item = (no, nm, usg, stat, dt, win) => ({ cltrMngNo: no, onbidCltrNm: nm, cltrUsgLclsCtgrNm: usg, cltrOpbdDt: dt, pbctStatNm: stat, apslEvlAmt: 100, lowstBidPrcIndctCont: 70, scfbAmt: win });
const row = (n, p, dt) => ({ pbancMngNo: n, pbctNo: p, pbctNsq: String(p), cltrOpbdDt: dt, onbidPbancNm: "공고 " + n, exctStatNm: "개찰완료" });
const LIST = { "0001": [row("A", 1, "202610221100")], "0002": [], "0003": [row("B", 1, "202610221100"), row("C", 1, "202610221100")] };
const DTL = {
  A: [{ pbctNo: 1, cltrBidRsltClgList: [item("a1", "아파트", "부동산", "유찰", "202610221100")] }],
  B: [{ pbctNo: 1, cltrBidRsltClgList: [item("b1", "상현동 아파트", "부동산", "낙찰", "202610221100", 72), item("b2", "주식", "권리/증권", "유찰", "202610221100")] }],
  C: [{ pbctNo: 1, cltrBidRsltClgList: [item("c1", "주식", "권리/증권", "낙찰", "202610221100", 90)] }],
  OLD: [{ pbctNo: 1, cltrBidRsltClgList: Array.from({ length: 25 }, (_, i) => item("o" + i, "토지", "부동산", "유찰", "202607091100")) },
        { pbctNo: 2, cltrBidRsltClgList: [item("p1", "토지", "부동산", "낙찰", "202610011100", 80)] }],
};
globalThis.fetch = async (u) => {
  const q = new URL(String(u)).searchParams;
  const rows = String(u).includes("RsltDtl") ? DTL[q.get("pbancMngNo")] || [] : LIST[q.get("cltrTypeCd")] || [];
  return new Response(JSON.stringify({ header: { resultCode: "00", resultMsg: "OK" }, body: { totalCount: rows.length, items: { item: rows } } }), { status: 200, headers: { "content-type": "application/json" } });
};
process.env.DATA_GO_KR_KEY ||= "x"; process.env.DATA_GO_KR_SERVICE_KEY ||= "x";
const { searchOnbidBidResults: S, searchOnbidNotices: N, missingWins } = await import("../lib/onbid_notice_client.js");
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? "  OK  " : "  NG  ") + m); };
const d = await S({ opbdFrom: "20261022", opbdTo: "20261022", prptDivCd: "0007" });
const get = (n) => (d.공고 || []).find((g) => g.공고관리번호 === n) || {};
ok(d.ok && d.공고.length === 3 && get("B").회차[0].원천유형분류 === "동산", "동산으로 분류된 회차를 합침");
ok(get("B").물건결과?.length === 1 && get("B").물건결과[0].낙찰가 === 72, "그 회차의 부동산 낙찰만 남김");
ok(get("C").물건결과?.length === 0 && d.낙찰가조회.집계_대상공고분.낙찰건수 === 1, "부동산 없는 회차는 집계에 안 들어감");
const e = await S({ opbdFrom: "20261022", opbdTo: "20261022", prptDivCd: "0010" });
ok(e.공고.length === 1 && !e.다른유형으로분류된회차, "압류재산이 아니면 합치지 않음");
const o = await S({ pbancMngNo: "OLD" });
ok(o.원천결손의심?.개찰일 === "2026-07-09" && o.원천결손의심.유찰행 === 25, "낙찰 없는 앞쪽 개찰일을 알림");
ok(missingWins(Array.from({ length: 5 }, () => ({ 개찰일시: "2026-12-24 11:00", 상태: "유찰" }))) === null, "행이 적으면 알리지 않음");
const n = await N({ opbdFrom: "20261022", opbdTo: "20261022", prptDivCd: "0007" });
ok(n.공고.length === 3 && n.공고.filter((g) => g.회차[0].원천유형분류 === "동산").length === 2 && n.upstream호출수 === 3, "공고 목록도 동산으로 분류된 회차를 합침");
console.log(`통과 ${pass} / 실패 ${fail}`); process.exit(fail ? 1 : 0);
